import crypto from 'node:crypto';
import { db } from './db.ts';
import {
  fetchAndAutoConfigureProviderProfile,
  hasProviderAuthCredentials,
  isDummyProvider,
  isSafeExternalApiUrl,
} from './helpers.ts';
import { isProviderRateLimitError } from './providerAdapter.ts';

export const SMART_ALERTS_SETTINGS_KEY = 'smart_alerts_config_json';
const TELEGRAM_API_ORIGIN = 'https://api.telegram.org';
const CHAT_ID_REGEX = /^-?\d{5,20}$/;

export interface SmartAlertsConfig {
  enabled: boolean;
  bot_token: string;
  bot_username: string;
  admin_chat_id: string;
  low_balance_enabled: boolean;
  low_balance_threshold_usd: number;
  provider_outage_enabled: boolean;
  pending_orders_enabled: boolean;
  pending_orders_minutes: number;
  customer_order_notify_enabled: boolean;
  in_app_admin_alerts_enabled: boolean;
  cooldown_minutes: number;
}

export interface AdminSmartAlertsDto {
  enabled: boolean;
  has_bot_token: boolean;
  bot_token_masked: string;
  bot_username: string;
  admin_chat_id: string;
  low_balance_enabled: boolean;
  low_balance_threshold_usd: number;
  provider_outage_enabled: boolean;
  pending_orders_enabled: boolean;
  pending_orders_minutes: number;
  customer_order_notify_enabled: boolean;
  in_app_admin_alerts_enabled: boolean;
  cooldown_minutes: number;
}

export interface SmartAlertLogRow {
  id: number;
  alert_type: string;
  severity: string;
  target_channel: string;
  provider_id: number | null;
  order_id: number | null;
  user_id: number | null;
  title: string;
  message: string;
  status: string;
  error_text: string;
  dedupe_key: string;
  created_at: string;
}

export const DEFAULT_SMART_ALERTS_CONFIG: SmartAlertsConfig = {
  enabled: false,
  bot_token: '',
  bot_username: '',
  admin_chat_id: '',
  low_balance_enabled: true,
  low_balance_threshold_usd: 20,
  provider_outage_enabled: true,
  pending_orders_enabled: true,
  pending_orders_minutes: 5,
  customer_order_notify_enabled: false,
  in_app_admin_alerts_enabled: true,
  cooldown_minutes: 30,
};

type FetchLike = typeof fetch;
let activeFetchImpl: FetchLike | null = null;
let lastPeriodicScanMs = 0;

export function setSmartAlertsFetchImpl(fn: FetchLike | null): void {
  activeFetchImpl = fn;
}

function getFetchImpl(): FetchLike {
  return activeFetchImpl || globalThis.fetch;
}

export function resetSmartAlertsPeriodicThrottle(): void {
  lastPeriodicScanMs = 0;
}

export function isValidTelegramChatId(raw: string): boolean {
  return CHAT_ID_REGEX.test(String(raw || '').trim());
}

export function parseAdminChatIds(raw: string): string[] {
  const parts = String(raw || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    if (CHAT_ID_REGEX.test(p) && !seen.has(p)) {
      seen.add(p);
      valid.push(p);
    }
  }
  return valid;
}

export function sanitizeBotUsername(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 64);
}

export function isLikelyMaskedToken(raw: string): boolean {
  const s = String(raw || '').trim();
  return !s || s.includes('••••') || s.includes('***');
}

export function isValidTelegramBotToken(raw: string): boolean {
  const s = String(raw || '').trim();
  return /^\d{5,16}:[A-Za-z0-9_-]{20,100}$/.test(s);
}

export function maskTelegramBotToken(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const colonIdx = s.indexOf(':');
  if (colonIdx > 0) {
    const botId = s.slice(0, colonIdx);
    const tail = s.slice(-4);
    return `${botId}:••••••••${tail}`;
  }
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 3)}••••••••${s.slice(-3)}`;
}

function clampNum(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function getSmartAlertsConfig(): SmartAlertsConfig {
  try {
    const row = db
      .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .get(SMART_ALERTS_SETTINGS_KEY) as { value: string } | undefined;
    if (!row?.value) return { ...DEFAULT_SMART_ALERTS_CONFIG };
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    return {
      enabled: Boolean(parsed.enabled),
      bot_token: String(parsed.bot_token || '').trim(),
      bot_username: sanitizeBotUsername(parsed.bot_username),
      admin_chat_id: String(parsed.admin_chat_id || '').trim().slice(0, 240),
      low_balance_enabled: parsed.low_balance_enabled !== false,
      low_balance_threshold_usd: clampNum(parsed.low_balance_threshold_usd, 20, 0, 100000),
      provider_outage_enabled: parsed.provider_outage_enabled !== false,
      pending_orders_enabled: parsed.pending_orders_enabled !== false,
      pending_orders_minutes: Math.round(clampNum(parsed.pending_orders_minutes, 5, 1, 1440)),
      customer_order_notify_enabled: Boolean(parsed.customer_order_notify_enabled),
      in_app_admin_alerts_enabled: parsed.in_app_admin_alerts_enabled !== false,
      cooldown_minutes: Math.round(clampNum(parsed.cooldown_minutes, 30, 1, 1440)),
    };
  } catch {
    return { ...DEFAULT_SMART_ALERTS_CONFIG };
  }
}

export function toPublicAdminSmartAlertsDto(cfg: SmartAlertsConfig): AdminSmartAlertsDto {
  return {
    enabled: cfg.enabled,
    has_bot_token: Boolean(cfg.bot_token),
    bot_token_masked: maskTelegramBotToken(cfg.bot_token),
    bot_username: cfg.bot_username,
    admin_chat_id: cfg.admin_chat_id,
    low_balance_enabled: cfg.low_balance_enabled,
    low_balance_threshold_usd: cfg.low_balance_threshold_usd,
    provider_outage_enabled: cfg.provider_outage_enabled,
    pending_orders_enabled: cfg.pending_orders_enabled,
    pending_orders_minutes: cfg.pending_orders_minutes,
    customer_order_notify_enabled: cfg.customer_order_notify_enabled,
    in_app_admin_alerts_enabled: cfg.in_app_admin_alerts_enabled,
    cooldown_minutes: cfg.cooldown_minutes,
  };
}

export function getPublicSmartAlertsFlags(): {
  customer_telegram_notify_enabled: boolean;
  telegram_bot_username: string;
} {
  const cfg = getSmartAlertsConfig();
  return {
    customer_telegram_notify_enabled: Boolean(
      cfg.enabled && cfg.customer_order_notify_enabled && cfg.bot_token
    ),
    telegram_bot_username: cfg.bot_username || '',
  };
}

export async function fetchTelegramBotInfo(
  botToken: string
): Promise<{ ok: boolean; username?: string; first_name?: string; error?: string }> {
  const token = String(botToken || '').trim();
  if (!isValidTelegramBotToken(token)) {
    return { ok: false, error: 'صيغة توكن بوت تيليجرام غير صالحة (مثال: 123456:ABC-DEF...)' };
  }
  try {
    const url = `${TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(token)}/getMe`;
    const res = await getFetchImpl()(url, {
      method: 'GET',
      signal: AbortSignal.timeout(7000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { username?: string; first_name?: string };
    };
    if (!res.ok || !data?.ok || !data?.result) {
      return {
        ok: false,
        error: data?.description || `فشل التحقق من بوت تيليجرام (HTTP ${res.status})`,
      };
    }
    return {
      ok: true,
      username: sanitizeBotUsername(data.result.username || ''),
      first_name: String(data.result.first_name || '').trim(),
    };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || 'تعذر الاتصال بخوادم تيليجرام' };
  }
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string
): Promise<{ ok: boolean; error?: string }> {
  const token = String(botToken || '').trim();
  const cleanChat = String(chatId || '').trim();
  if (!isValidTelegramBotToken(token)) {
    return { ok: false, error: 'توكن البوت غير مهيأ أو غير صالح' };
  }
  if (!isValidTelegramChatId(cleanChat)) {
    return { ok: false, error: 'معرف المحادثة (Chat ID) غير صالح' };
  }
  const cleanText = String(text || '').trim().slice(0, 4000);
  if (!cleanText) {
    return { ok: false, error: 'نص الرسالة فارغ' };
  }

  try {
    const url = `${TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(token)}/sendMessage`;
    const res = await getFetchImpl()(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cleanChat,
        text: cleanText,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.description || `Telegram HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || 'تعذر إرسال رسالة تيليجرام' };
  }
}

export async function saveSmartAlertsConfig(
  input: Record<string, unknown>
): Promise<{
  config: SmartAlertsConfig;
  dto: AdminSmartAlertsDto;
  bot_verified: boolean;
  bot_verify_error?: string;
}> {
  const prev = getSmartAlertsConfig();
  const clearToken = Boolean(input.clear_bot_token);
  const rawTokenInput = typeof input.bot_token === 'string' ? input.bot_token.trim() : '';

  let nextToken = prev.bot_token;
  let tokenChanged = false;
  if (clearToken) {
    nextToken = '';
    tokenChanged = true;
  } else if (rawTokenInput && !isLikelyMaskedToken(rawTokenInput)) {
    if (!isValidTelegramBotToken(rawTokenInput)) {
      throw new Error('صيغة توكن بوت تيليجرام غير صالحة (يجب أن تكون بصيغة 123456:ABC...)');
    }
    nextToken = rawTokenInput;
    tokenChanged = nextToken !== prev.bot_token;
  }

  const rawAdminChat =
    input.admin_chat_id !== undefined ? String(input.admin_chat_id || '').trim() : prev.admin_chat_id;
  if (rawAdminChat) {
    const rawTokens = rawAdminChat
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const invalid = rawTokens.find((t) => !isValidTelegramChatId(t));
    if (invalid) {
      throw new Error(`معرف Chat ID غير صالح (${invalid}) — يجب أن يكون أرقاماً فقط مثل 123456789 أو -100...`);
    }
  }

  let nextUsername =
    input.bot_username !== undefined ? sanitizeBotUsername(input.bot_username) : prev.bot_username;
  if (clearToken) nextUsername = '';

  let botVerified = false;
  let botVerifyError = '';
  if (nextToken && (tokenChanged || !nextUsername)) {
    const info = await fetchTelegramBotInfo(nextToken);
    if (info.ok) {
      botVerified = true;
      if (info.username) nextUsername = info.username;
    } else {
      botVerifyError = info.error || '';
    }
  } else if (nextToken && nextUsername) {
    botVerified = true;
  }

  const nextCfg: SmartAlertsConfig = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : prev.enabled,
    bot_token: nextToken,
    bot_username: nextUsername,
    admin_chat_id: parseAdminChatIds(rawAdminChat).join(', '),
    low_balance_enabled:
      input.low_balance_enabled !== undefined ? Boolean(input.low_balance_enabled) : prev.low_balance_enabled,
    low_balance_threshold_usd: clampNum(
      input.low_balance_threshold_usd,
      prev.low_balance_threshold_usd,
      0,
      100000
    ),
    provider_outage_enabled:
      input.provider_outage_enabled !== undefined
        ? Boolean(input.provider_outage_enabled)
        : prev.provider_outage_enabled,
    pending_orders_enabled:
      input.pending_orders_enabled !== undefined
        ? Boolean(input.pending_orders_enabled)
        : prev.pending_orders_enabled,
    pending_orders_minutes: Math.round(
      clampNum(input.pending_orders_minutes, prev.pending_orders_minutes, 1, 1440)
    ),
    customer_order_notify_enabled:
      input.customer_order_notify_enabled !== undefined
        ? Boolean(input.customer_order_notify_enabled)
        : prev.customer_order_notify_enabled,
    in_app_admin_alerts_enabled:
      input.in_app_admin_alerts_enabled !== undefined
        ? Boolean(input.in_app_admin_alerts_enabled)
        : prev.in_app_admin_alerts_enabled,
    cooldown_minutes: Math.round(clampNum(input.cooldown_minutes, prev.cooldown_minutes, 1, 1440)),
  };

  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(SMART_ALERTS_SETTINGS_KEY, JSON.stringify(nextCfg));

  return {
    config: nextCfg,
    dto: toPublicAdminSmartAlertsDto(nextCfg),
    bot_verified: botVerified,
    ...(botVerifyError ? { bot_verify_error: botVerifyError } : {}),
  };
}

function hasRecentAlertCooldown(dedupeKey: string, cooldownMinutes: number): boolean {
  if (!dedupeKey) return false;
  const mins = Math.max(1, Math.round(cooldownMinutes || 30));
  const row = db
    .prepare(
      `SELECT id FROM smart_alert_logs
       WHERE dedupe_key = ?
         AND status IN ('sent', 'logged_only')
         AND created_at > datetime('now', ?)
       ORDER BY id DESC LIMIT 1`
    )
    .get(dedupeKey, `-${mins} minutes`) as { id: number } | undefined;
  return Boolean(row);
}

function recordSmartAlertLog(entry: {
  alert_type: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  target_channel: string;
  provider_id?: number | null;
  order_id?: number | null;
  user_id?: number | null;
  title: string;
  message: string;
  status: 'sent' | 'logged_only' | 'failed';
  error_text?: string;
  dedupe_key?: string;
}): void {
  try {
    db.prepare(
      `INSERT INTO smart_alert_logs (
         alert_type, severity, target_channel, provider_id, order_id, user_id,
         title, message, status, error_text, dedupe_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      entry.alert_type.slice(0, 60),
      entry.severity,
      entry.target_channel.slice(0, 40),
      entry.provider_id ?? null,
      entry.order_id ?? null,
      entry.user_id ?? null,
      entry.title.slice(0, 240),
      entry.message.slice(0, 4000),
      entry.status,
      String(entry.error_text || '').slice(0, 500),
      String(entry.dedupe_key || '').slice(0, 160)
    );
  } catch {
    // non-fatal logging failure
  }
}

function createInAppAdminNotifications(title: string, message: string): void {
  try {
    const admins = db
      .prepare("SELECT id FROM users WHERE role = 'admin' AND coalesce(is_active, 1) = 1")
      .all() as Array<{ id: number }>;
    if (admins.length === 0) return;
    const ins = db.prepare(
      'INSERT INTO notifications (user_id, title, message, is_read) VALUES (?, ?, ?, 0)'
    );
    for (const a of admins) {
      ins.run(a.id, title.slice(0, 200), message.slice(0, 1200));
    }
  } catch {
    // non-fatal
  }
}

export async function dispatchAdminSmartAlert(params: {
  alertType: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  providerId?: number | null;
  orderId?: number | null;
  dedupeKey?: string;
  skipCooldown?: boolean;
  bypassEnabledCheck?: boolean;
}): Promise<{ dispatched: boolean; skippedCooldown?: boolean; status: 'sent' | 'logged_only' | 'failed' | 'skipped'; error?: string }> {
  const cfg = getSmartAlertsConfig();
  if (!params.bypassEnabledCheck && !cfg.enabled) {
    return { dispatched: false, status: 'skipped' };
  }

  const dedupeKey = String(params.dedupeKey || '').trim();
  if (dedupeKey && !params.skipCooldown && hasRecentAlertCooldown(dedupeKey, cfg.cooldown_minutes)) {
    return { dispatched: false, skippedCooldown: true, status: 'skipped' };
  }

  const chatIds = parseAdminChatIds(cfg.admin_chat_id);
  const fullTelegramText = `${params.title}\n\n${params.message}`;

  let status: 'sent' | 'logged_only' | 'failed' = 'logged_only';
  const errors: string[] = [];

  if (cfg.bot_token && chatIds.length > 0) {
    let anySucceeded = false;
    for (const cid of chatIds) {
      const res = await sendTelegramMessage(cfg.bot_token, cid, fullTelegramText);
      if (res.ok) anySucceeded = true;
      else if (res.error) errors.push(`${cid}: ${res.error}`);
    }
    status = anySucceeded ? 'sent' : 'failed';
  }

  if (cfg.in_app_admin_alerts_enabled) {
    createInAppAdminNotifications(params.title, params.message);
  }

  const errText = errors.join(' | ');
  recordSmartAlertLog({
    alert_type: params.alertType,
    severity: params.severity,
    target_channel: chatIds.length > 0 && cfg.bot_token ? 'telegram_admin' : 'in_app_admin',
    provider_id: params.providerId ?? null,
    order_id: params.orderId ?? null,
    title: params.title,
    message: params.message,
    status,
    error_text: errText,
    dedupe_key: dedupeKey,
  });

  return {
    dispatched: status === 'sent' || status === 'logged_only',
    status,
    ...(errText ? { error: errText } : {}),
  };
}

export async function sendSmartAlertTest(
  overrideChatId?: string
): Promise<{ ok: boolean; delivered_to: string[]; error?: string }> {
  const cfg = getSmartAlertsConfig();
  if (!cfg.bot_token) {
    return { ok: false, delivered_to: [], error: 'يرجى إدخال وحفظ توكن بوت تيليجرام أولاً' };
  }
  const chatIds = overrideChatId
    ? parseAdminChatIds(overrideChatId)
    : parseAdminChatIds(cfg.admin_chat_id);
  if (chatIds.length === 0) {
    return { ok: false, delivered_to: [], error: 'يرجى إدخال معرف محادثة الإدارة (Chat ID) بشكل صحيح' };
  }

  const storeRow = db
    .prepare("SELECT value FROM settings WHERE key = 'store_name' LIMIT 1")
    .get() as { value: string } | undefined;
  const storeName = String(storeRow?.value || 'JOZEF CARD').trim() || 'JOZEF CARD';
  const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const title = `🔔 اختبار التنبيهات الذكية — ${storeName}`;
  const message =
    `✅ تم ربط نظام التنبيهات الذكية بنجاح!\n` +
    `• تنبيه انخفاض رصيد المزودين: ${cfg.low_balance_enabled ? `مفعل (< $${cfg.low_balance_threshold_usd})` : 'معطل'}\n` +
    `• تنبيه توقف أو أخطاء المزودين: ${cfg.provider_outage_enabled ? 'مفعل' : 'معطل'}\n` +
    `• تنبيه الطلبات المعلقة: ${cfg.pending_orders_enabled ? `مفعل (> ${cfg.pending_orders_minutes} دقيقة)` : 'معطل'}\n` +
    `• إشعارات العملاء عبر تيليجرام: ${cfg.customer_order_notify_enabled ? 'مفعل' : 'معطل'}\n` +
    `🕒 ${nowStr} UTC`;

  const delivered: string[] = [];
  const errs: string[] = [];
  for (const cid of chatIds) {
    const r = await sendTelegramMessage(cfg.bot_token, cid, `${title}\n\n${message}`);
    if (r.ok) delivered.push(cid);
    else errs.push(`${cid}: ${r.error || 'send error'}`);
  }

  recordSmartAlertLog({
    alert_type: 'test_alert',
    severity: delivered.length > 0 ? 'success' : 'critical',
    target_channel: 'telegram_admin',
    title,
    message,
    status: delivered.length > 0 ? 'sent' : 'failed',
    error_text: errs.join(' | '),
    dedupe_key: '',
  });

  return {
    ok: delivered.length > 0,
    delivered_to: delivered,
    ...(errs.length > 0 ? { error: errs.join(' | ') } : {}),
  };
}

export async function notifyLowProviderBalance(params: {
  providerId: number;
  providerName: string;
  balance: number;
  currency?: string;
}): Promise<boolean> {
  const cfg = getSmartAlertsConfig();
  if (!cfg.enabled || !cfg.low_balance_enabled) return false;
  if (!Number.isFinite(params.balance) || params.balance >= cfg.low_balance_threshold_usd) {
    return false;
  }

  const curr = String(params.currency || 'USD').trim() || 'USD';
  const severity = params.balance <= Math.max(2, cfg.low_balance_threshold_usd * 0.25) ? 'critical' : 'warning';
  const outcome = await dispatchAdminSmartAlert({
    alertType: 'provider_low_balance',
    severity,
    providerId: params.providerId,
    dedupeKey: `low_bal_prov_${params.providerId}`,
    title: `⚠️ تنبيه انخفاض رصيد المزود (${params.providerName})`,
    message:
      `انخفض رصيد حسابك لدى المزود الخارجي عن الحد المحدد.\n` +
      `• المزود: ${params.providerName} (#${params.providerId})\n` +
      `• الرصيد الحالي: ${params.balance.toFixed(2)} ${curr}\n` +
      `• الحد الأدنى المضبوط: $${cfg.low_balance_threshold_usd.toFixed(2)}\n` +
      `يرجى شحن رصيد المزود لتفادي توقف أو رفض الطلبات التلقائية.`,
  });
  return outcome.dispatched;
}

export async function notifyProviderIssueAlert(params: {
  providerId: number;
  providerName: string;
  issueKind: 'outage' | 'rate_limit' | 'auth' | 'balance' | 'maintenance';
  reason: string;
  errorCode?: string;
  orderCode?: string;
  orderId?: number | null;
}): Promise<boolean> {
  const cfg = getSmartAlertsConfig();
  if (!cfg.enabled || !cfg.provider_outage_enabled) return false;

  const titleByKind: Record<typeof params.issueKind, string> = {
    outage: `🚨 انقطاع أو خطأ اتصال بالمزود (${params.providerName})`,
    rate_limit: `⏳ توقف مؤقت للمزود بسبب حد الطلبات (${params.providerName})`,
    auth: `🔐 فشل مصادقة API للمزود (${params.providerName})`,
    balance: `💸 رفض طلب بسبب نفاد رصيد المزود (${params.providerName})`,
    maintenance: `🛠️ المزود في وضع الصيانة المؤقتة (${params.providerName})`,
  };

  const lines = [
    `• المزود: ${params.providerName} (#${params.providerId})`,
    ...(params.errorCode ? [`• رمز الخطأ: ${params.errorCode}`] : []),
    ...(params.orderCode ? [`• الطلب المرتبط: ${params.orderCode}`] : []),
    `• التفاصيل: ${String(params.reason || 'تعذر الوصول إلى المزود').slice(0, 600)}`,
  ];

  const outcome = await dispatchAdminSmartAlert({
    alertType: `provider_${params.issueKind}`,
    severity: params.issueKind === 'rate_limit' ? 'warning' : 'critical',
    providerId: params.providerId,
    orderId: params.orderId ?? null,
    dedupeKey: `prov_issue_${params.providerId}_${params.issueKind}`,
    title: titleByKind[params.issueKind],
    message: lines.join('\n'),
  });
  return outcome.dispatched;
}

export function classifyProviderErrorIssueKind(
  errorCode: string,
  reasonText: string
): 'outage' | 'rate_limit' | 'auth' | 'balance' | 'maintenance' {
  const code = String(errorCode || '').trim();
  const txt = String(reasonText || '').toLowerCase();
  if (code === '100' || code === '402' || txt.includes('insufficient balance') || txt.includes('رصيد')) {
    return 'balance';
  }
  if (code === '429' || code === '111' || txt.includes('rate limit') || txt.includes('too many') || txt.includes('try again after 1 minute')) {
    return 'rate_limit';
  }
  if (['120', '121', '122', '123', '401', '403'].includes(code) || txt.includes('token') || txt.includes('unauthorized')) {
    return 'auth';
  }
  if (code === '130' || txt.includes('maintenance') || txt.includes('صيانة')) {
    return 'maintenance';
  }
  return 'outage';
}

export async function checkAndNotifyPendingOrders(options?: {
  skipCooldown?: boolean;
}): Promise<{ pendingCount: number; alerted: boolean }> {
  const cfg = getSmartAlertsConfig();
  if (!cfg.enabled || !cfg.pending_orders_enabled) {
    return { pendingCount: 0, alerted: false };
  }

  const mins = Math.max(1, Math.round(cfg.pending_orders_minutes || 5));
  const staleRows = db
    .prepare(
      `SELECT o.id, o.order_code, o.product_name_ar, o.product_name_en, o.status, o.total_price_usd, o.created_at,
              u.username,
              CAST((julianday('now') - julianday(o.created_at)) * 1440 AS INTEGER) as age_minutes
       FROM orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.status IN ('pending', 'processing')
         AND o.created_at <= datetime('now', ?)
       ORDER BY o.id ASC
       LIMIT 25`
    )
    .all(`-${mins} minutes`) as Array<{
    id: number;
    order_code: string;
    product_name_ar: string;
    product_name_en: string;
    status: string;
    total_price_usd: number;
    created_at: string;
    username: string | null;
    age_minutes: number;
  }>;

  if (staleRows.length === 0) {
    return { pendingCount: 0, alerted: false };
  }

  const totalStaleRow = db
    .prepare(
      `SELECT COUNT(*) as cnt FROM orders
       WHERE status IN ('pending', 'processing') AND created_at <= datetime('now', ?)`
    )
    .get(`-${mins} minutes`) as { cnt: number };
  const totalCount = Number(totalStaleRow?.cnt || staleRows.length);

  const previewLines = staleRows.slice(0, 6).map((o) => {
    const pName = o.product_name_ar || o.product_name_en || 'منتج';
    const uName = o.username ? `@${o.username}` : 'عميل';
    return `• #${o.order_code} — ${pName} (${uName}) · منذ ${Math.max(mins, Number(o.age_minutes || mins))} د`;
  });
  if (totalCount > previewLines.length) {
    previewLines.push(`... و${totalCount - previewLines.length} طلبات أخرى معلقة.`);
  }

  const outcome = await dispatchAdminSmartAlert({
    alertType: 'pending_orders',
    severity: totalCount >= 5 ? 'critical' : 'warning',
    orderId: staleRows[0].id,
    dedupeKey: 'pending_orders_queue',
    skipCooldown: Boolean(options?.skipCooldown),
    title: `⏰ تنبيه: يوجد ${totalCount} طلب معلق بانتظار التنفيذ`,
    message:
      `طلبات تجاوزت مهلة الانتظار (${mins} دقيقة) وما زالت قيد الانتظار/المعالجة:\n\n` +
      previewLines.join('\n'),
  });

  return { pendingCount: totalCount, alerted: outcome.dispatched };
}

export async function notifyCustomerOrderTelegram(orderId: number): Promise<boolean> {
  const cfg = getSmartAlertsConfig();
  if (!cfg.enabled || !cfg.customer_order_notify_enabled || !cfg.bot_token) {
    return false;
  }

  const ord = db
    .prepare(
      `SELECT o.id, o.user_id, o.order_code, o.product_name_ar, o.product_name_en,
              o.quantity, o.total_price_usd, o.status, o.redeemed_code,
              o.provider_extracted_reply, o.replay_api, o.admin_note,
              u.telegram_chat_id, u.telegram_notify_enabled, u.full_name
       FROM orders o
       JOIN users u ON u.id = o.user_id
       WHERE o.id = ?`
    )
    .get(orderId) as
    | {
        id: number;
        user_id: number;
        order_code: string;
        product_name_ar: string;
        product_name_en: string;
        quantity: number;
        total_price_usd: number;
        status: string;
        redeemed_code: string;
        provider_extracted_reply: string;
        replay_api: string;
        admin_note: string;
        telegram_chat_id: string;
        telegram_notify_enabled: number;
        full_name: string;
      }
    | undefined;

  if (!ord) return false;
  if (ord.status !== 'completed' && ord.status !== 'rejected') return false;
  if (!ord.telegram_notify_enabled || !isValidTelegramChatId(ord.telegram_chat_id)) {
    return false;
  }

  const dedupeKey = `cust_ord_${ord.id}_${ord.status}`;
  const alreadySent = db
    .prepare("SELECT id FROM smart_alert_logs WHERE dedupe_key = ? AND status = 'sent' LIMIT 1")
    .get(dedupeKey) as { id: number } | undefined;
  if (alreadySent) return false;

  const storeRow = db
    .prepare("SELECT value FROM settings WHERE key = 'store_name' LIMIT 1")
    .get() as { value: string } | undefined;
  const storeName = String(storeRow?.value || 'JOZEF CARD').trim() || 'JOZEF CARD';

  const productTitle = ord.product_name_ar || ord.product_name_en || 'طلب رقمي';
  const replyPayload = String(
    ord.redeemed_code || ord.provider_extracted_reply || ord.replay_api || ord.admin_note || ''
  ).trim();

  const headerLine =
    ord.status === 'completed'
      ? `✅ تم تنفيذ طلبك بنجاح — ${storeName}`
      : `❌ تعذر تنفيذ طلبك — ${storeName}`;

  const lines = [
    headerLine,
    '',
    `• رقم الطلب: #${ord.order_code}`,
    `• المنتج: ${productTitle}`,
    `• الكمية: ${ord.quantity}`,
    `• الإجمالي: $${Number(ord.total_price_usd || 0).toFixed(2)}`,
  ];

  if (ord.status === 'completed' && replyPayload) {
    lines.push('', `🎁 النتيجة / الكود / الرد:`, replyPayload.slice(0, 2600));
  } else if (ord.status === 'rejected') {
    lines.push('', `💰 تم استرجاع المبلغ ($${Number(ord.total_price_usd || 0).toFixed(2)}) تلقائياً إلى محفظتك.`);
    if (replyPayload) {
      lines.push(`📝 السبب / الملاحظة: ${replyPayload.slice(0, 1000)}`);
    }
  }

  const sendRes = await sendTelegramMessage(cfg.bot_token, ord.telegram_chat_id, lines.join('\n'));
  recordSmartAlertLog({
    alert_type: ord.status === 'completed' ? 'customer_order_completed' : 'customer_order_rejected',
    severity: ord.status === 'completed' ? 'success' : 'warning',
    target_channel: 'telegram_customer',
    order_id: ord.id,
    user_id: ord.user_id,
    title: headerLine,
    message: lines.join('\n'),
    status: sendRes.ok ? 'sent' : 'failed',
    error_text: sendRes.error || '',
    dedupe_key: dedupeKey,
  });

  return sendRes.ok;
}

export interface SmartAlertsScanSummary {
  ran: boolean;
  providersScanned: number;
  lowBalanceAlerts: number;
  outageAlerts: number;
  pendingOrdersCount: number;
  pendingAlertTriggered: boolean;
}

export async function runSmartAlertsPeriodicCheck(options?: {
  force?: boolean;
}): Promise<SmartAlertsScanSummary> {
  const cfg = getSmartAlertsConfig();
  const force = Boolean(options?.force);

  if (!cfg.enabled && !force) {
    return {
      ran: false,
      providersScanned: 0,
      lowBalanceAlerts: 0,
      outageAlerts: 0,
      pendingOrdersCount: 0,
      pendingAlertTriggered: false,
    };
  }

  const nowMs = Date.now();
  if (!force && nowMs - lastPeriodicScanMs < 90_000) {
    return {
      ran: false,
      providersScanned: 0,
      lowBalanceAlerts: 0,
      outageAlerts: 0,
      pendingOrdersCount: 0,
      pendingAlertTriggered: false,
    };
  }
  lastPeriodicScanMs = nowMs;

  let providersScanned = 0;
  let lowBalanceAlerts = 0;
  let outageAlerts = 0;

  const providers = db
    .prepare('SELECT * FROM providers WHERE is_active = 1 ORDER BY id ASC')
    .all() as Array<{
    id: number;
    name: string;
    api_url: string;
    api_token: string;
    provider_type?: string;
    auth_type?: string;
    auth_config_json?: string;
    last_profile_json?: string;
    last_profile_at?: string;
  }>;

  for (const prov of providers) {
    if (isDummyProvider(prov) || !isSafeExternalApiUrl(prov.api_url)) continue;
    providersScanned += 1;

    let profile: Record<string, unknown> | null = null;
    try {
      if (prov.last_profile_json) {
        profile = JSON.parse(prov.last_profile_json) as Record<string, unknown>;
      }
    } catch {
      profile = null;
    }

    const lastAtMs = prov.last_profile_at
      ? Date.parse(`${prov.last_profile_at.replace(' ', 'T')}Z`)
      : NaN;
    const staleWindowMs = force ? 60_000 : 10 * 60 * 1000;
    const isStale = !profile || !Number.isFinite(lastAtMs) || nowMs - lastAtMs > staleWindowMs;

    if (isStale && hasProviderAuthCredentials(prov)) {
      const nowTs = new Date().toISOString().replace('T', ' ').slice(0, 19);
      try {
        const res = await fetchAndAutoConfigureProviderProfile(prov, {
          forceAutoDetect: prov.provider_type === 'auto',
        });
        profile = res.profile as unknown as Record<string, unknown>;
        db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
          JSON.stringify(res.profile),
          res.profile.fetched_at || nowTs,
          prov.id
        );
      } catch (err) {
        const msg = (err as Error)?.message || 'تعذر الاتصال بالمزود';
        const kind = isProviderRateLimitError(err)
          ? 'rate_limit'
          : classifyProviderErrorIssueKind('', msg);
        const failedProfile = {
          status: 'ERROR',
          balance: null,
          currency: '',
          user_display: '',
          email: '',
          raw_user: null,
          fetched_at: nowTs,
          ok: false,
          error: msg,
        };
        profile = failedProfile;
        db.prepare('UPDATE providers SET last_profile_json = ?, last_profile_at = ? WHERE id = ?').run(
          JSON.stringify(failedProfile),
          nowTs,
          prov.id
        );
        if (
          await notifyProviderIssueAlert({
            providerId: prov.id,
            providerName: prov.name,
            issueKind: kind,
            reason: msg,
          })
        ) {
          outageAlerts += 1;
        }
        continue;
      }
    }

    if (profile) {
      if (profile.ok === false) {
        const errMsg = String(profile.error || 'حالة المزود غير متصلة');
        const kind = classifyProviderErrorIssueKind('', errMsg);
        if (
          await notifyProviderIssueAlert({
            providerId: prov.id,
            providerName: prov.name,
            issueKind: kind,
            reason: errMsg,
          })
        ) {
          outageAlerts += 1;
        }
      } else if (profile.balance !== null && profile.balance !== undefined) {
        const bal = Number(profile.balance);
        if (Number.isFinite(bal) && bal < cfg.low_balance_threshold_usd) {
          if (
            await notifyLowProviderBalance({
              providerId: prov.id,
              providerName: prov.name,
              balance: bal,
              currency: String(profile.currency || 'USD'),
            })
          ) {
            lowBalanceAlerts += 1;
          }
        }
      }
    }
  }

  const pendingCheck = await checkAndNotifyPendingOrders({ skipCooldown: force });

  return {
    ran: true,
    providersScanned,
    lowBalanceAlerts,
    outageAlerts,
    pendingOrdersCount: pendingCheck.pendingCount,
    pendingAlertTriggered: pendingCheck.alerted,
  };
}

export function getOrCreateUserTelegramLinkToken(userId: number): string {
  const row = db
    .prepare('SELECT telegram_link_token FROM users WHERE id = ?')
    .get(userId) as { telegram_link_token: string } | undefined;
  const existing = String(row?.telegram_link_token || '').trim();
  if (existing && /^[a-f0-9]{16,48}$/i.test(existing)) {
    return existing;
  }
  const fresh = crypto.randomBytes(12).toString('hex');
  db.prepare('UPDATE users SET telegram_link_token = ? WHERE id = ?').run(fresh, userId);
  return fresh;
}

export async function syncUserTelegramLinkFromUpdates(
  userId: number
): Promise<{ linked: boolean; chat_id?: string; username?: string; error?: string }> {
  const cfg = getSmartAlertsConfig();
  if (!cfg.bot_token) {
    return { linked: false, error: 'لم يتم إعداد بوت تيليجرام من قبل الإدارة بعد' };
  }

  const userRow = db
    .prepare('SELECT id, telegram_link_token, telegram_chat_id, telegram_username FROM users WHERE id = ?')
    .get(userId) as
    | {
        id: number;
        telegram_link_token: string;
        telegram_chat_id: string;
        telegram_username: string;
      }
    | undefined;

  if (!userRow) return { linked: false, error: 'الحساب غير موجود' };
  const token = String(userRow.telegram_link_token || '').trim();
  if (!token) {
    return { linked: false, error: 'يرجى توليد رابط الربط وفتحه في تيليجرام أولاً' };
  }

  try {
    const url = `${TELEGRAM_API_ORIGIN}/bot${encodeURIComponent(cfg.bot_token)}/getUpdates?limit=100`;
    const res = await getFetchImpl()(url, {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: Array<{
        message?: {
          text?: string;
          chat?: { id?: number | string };
          from?: { username?: string };
        };
      }>;
    };
    if (!res.ok || !data?.ok || !Array.isArray(data.result)) {
      return {
        linked: false,
        error: data?.description || 'تعذر قراءة تحديثات البوت من تيليجرام',
      };
    }

    const expectedNeedle = `link_${token}`;
    for (let i = data.result.length - 1; i >= 0; i -= 1) {
      const msg = data.result[i]?.message;
      const text = String(msg?.text || '').trim();
      const chatId = msg?.chat?.id !== undefined ? String(msg.chat.id).trim() : '';
      if (text.includes(expectedNeedle) && isValidTelegramChatId(chatId)) {
        const tgUsername = sanitizeBotUsername(msg?.from?.username || '');
        db.prepare(
          `UPDATE users
           SET telegram_chat_id = ?, telegram_username = ?, telegram_link_token = '', telegram_notify_enabled = 1
           WHERE id = ?`
        ).run(chatId, tgUsername, userId);

        await sendTelegramMessage(
          cfg.bot_token,
          chatId,
          '✅ تم ربط حسابك في JOZEF CARD بنجاح! ستصلك إشعارات حالة طلباتك هنا فورياً.'
        );
        return { linked: true, chat_id: chatId, username: tgUsername };
      }
    }

    return {
      linked: false,
      error: 'لم يتم العثور على رسالة الربط بعد. افتح رابط البوت واضغط Start ثم أعد المحاولة.',
    };
  } catch (err) {
    return { linked: false, error: (err as Error)?.message || 'تعذر الاتصال بتيليجرام' };
  }
}

export function getSmartAlertsSummaryStats() {
  const sentToday = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM smart_alert_logs WHERE status = 'sent' AND created_at >= datetime('now', '-24 hours')"
      )
      .get() as { cnt: number }
  ).cnt;
  const failedToday = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM smart_alert_logs WHERE status = 'failed' AND created_at >= datetime('now', '-24 hours')"
      )
      .get() as { cnt: number }
  ).cnt;
  const cfg = getSmartAlertsConfig();
  const mins = Math.max(1, Math.round(cfg.pending_orders_minutes || 5));
  const stalePendingCount = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM orders
         WHERE status IN ('pending', 'processing') AND created_at <= datetime('now', ?)`
      )
      .get(`-${mins} minutes`) as { cnt: number }
  ).cnt;

  return {
    sent_24h: Number(sentToday || 0),
    failed_24h: Number(failedToday || 0),
    stale_pending_orders: Number(stalePendingCount || 0),
  };
}

export function listSmartAlertLogs(limit = 60): SmartAlertLogRow[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  return db
    .prepare('SELECT * FROM smart_alert_logs ORDER BY id DESC LIMIT ?')
    .all(safeLimit) as unknown as SmartAlertLogRow[];
}
