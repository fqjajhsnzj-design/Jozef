export const SAM_API_BASE = 'https://www.sam-api.pro/api';

export const PUBLIC_DEPOSIT_NOT_FOUND_AR = 'لم نعثر على العملية، يرجى التأكد من رقم العملية والمبلغ المحوّل';
export const PUBLIC_DEPOSIT_VERIFIED_AR = 'تم التحقق من العملية وإضافة الرصيد إلى محفظتك بنجاح';

export function parseDecimal(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  let str = String(value ?? '')
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\s\u00A0\u200F\u200E]/g, '')
    .replace(/[،٫]/g, ',');
  if (!str) return 0;
  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      str = str.replace(/\./g, '').replace(/,/g, '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    str = str.replace(/,/g, '.');
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(str)) {
    return 0;
  }
  const parsed = Number.parseFloat(str);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function roundDecimal(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** Math.max(0, Math.min(8, Math.trunc(decimals)));
  const eps = Math.max(Number.EPSILON, Math.abs(value) * Number.EPSILON * 16);
  return Math.round((value + (value >= 0 ? eps : -eps)) * factor) / factor;
}

export function formatUsdAmountText(value: number): string {
  const rounded = roundDecimal(parseDecimal(value), 4);
  if (rounded <= 0) return '0.00';
  const fixed = rounded.toFixed(4).replace(/0+$/, '');
  const [intPart, decPart = ''] = fixed.split('.');
  return `${intPart}.${decPart.padEnd(2, '0')}`;
}

export class SamApiError extends Error {
  status: number;
  code: string;
  upstreamMessage: string;
  endpoint: string;

  constructor(params: { message: string; status: number; code?: string; upstreamMessage?: string; endpoint?: string }) {
    super(params.message);
    this.name = 'SamApiError';
    this.status = Number(params.status || 400);
    this.code = String(params.code || '').trim().toUpperCase() || `HTTP_${this.status}`;
    this.upstreamMessage = String(params.upstreamMessage || '').trim();
    this.endpoint = String(params.endpoint || '').trim();
  }

  toDiagnostic() {
    return {
      status: this.status,
      code: this.code,
      message: this.message,
      upstream_message: this.upstreamMessage,
      endpoint: this.endpoint,
    };
  }
}

export interface SamBalanceEntry {
  currency: string;
  amount: number;
  label: string | null;
}

export interface SamWallet {
  id: string;
  label: string;
  provider: 'shamcash' | 'syriatel' | string;
  providerDisplayName: string;
  identifier: string;
  walletAddress: string;
  accountNumber: string;
  phone: string;
  cashCode: string;
  currency: string;
}

export interface SamTransaction {
  id: string;
  transactionRef: string;
  amount: number;
  currency: string;
  direction: string;
  type: string;
  counterparty: string;
  description: string;
  status: string;
  createdAt: string;
  occurredAt: string;
  raw: Record<string, unknown>;
}

export function extractMethodAddressIdentifier(methodRow: Record<string, unknown> | null | undefined): string {
  if (!methodRow) return '';
  let addresses: Array<{ label?: string; value?: string }> = [];
  try {
    const parsed = JSON.parse(String(methodRow.addresses_json || '[]'));
    if (Array.isArray(parsed)) addresses = parsed;
  } catch {
    addresses = [];
  }
  return String(addresses[0]?.value || '').trim();
}

export function resolveSamCredentials(params: {
  methodRow?: Record<string, unknown> | null;
  settings?: Record<string, unknown> | null;
  env?: Record<string, string | undefined>;
}): { token: string; walletId: string; provider: 'shamcash' | 'syriatel' } {
  const m = params.methodRow || null;
  const s = params.settings || {};
  const e = params.env || (typeof process !== 'undefined' ? (process.env as Record<string, string | undefined>) : {});

  const token =
    String(m?.sam_api_token || '').trim() ||
    String(s.sam_api_key ?? s.sam_api_token ?? '').trim() ||
    String(e.SAM_API_KEY || '').trim();

  const explicitMethodId = String(m?.sam_wallet_id || '').trim();
  const firstAddr = extractMethodAddressIdentifier(m);
  const walletId =
    explicitMethodId ||
    firstAddr ||
    String(s.sam_wallet_id || '').trim() ||
    String(e.SAM_WALLET_ID || '').trim();

  const provider = resolveSamProvider(m ? { ...m, sam_wallet_id: walletId } : { sam_wallet_id: walletId });
  return { token, walletId, provider };
}

function buildSamHeaders(token?: string, withJson = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (withJson) {
    headers['Content-Type'] = 'application/json';
  }
  const cleanToken = String(token || '').trim();
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
    headers['X-Api-Key'] = cleanToken;
  }
  return headers;
}

export function resolveSamProvider(methodRow: Record<string, unknown> | null | undefined): 'shamcash' | 'syriatel' {
  const explicit = String(methodRow?.sam_provider || '').trim().toLowerCase();
  if (explicit === 'syriatel' || explicit === 'syriatel_cash' || explicit === 'syriatel-cash') {
    return 'syriatel';
  }
  if (explicit === 'shamcash' || explicit === 'sham_cash' || explicit === 'sham-cash') {
    return 'shamcash';
  }
  const combined = `${String(methodRow?.name_ar || '')} ${String(methodRow?.name_en || '')} ${String(
    methodRow?.currency_code || ''
  )} ${String(methodRow?.sam_wallet_id || '')}`.toLowerCase();
  if (combined.includes('syriatel') || combined.includes('سيرياتيل') || combined.includes('سيريتل')) {
    return 'syriatel';
  }
  if (combined.includes('sham') || combined.includes('شام')) {
    return 'shamcash';
  }
  const curr = String(methodRow?.currency_code || '').trim().toUpperCase();
  if (curr === 'SYP') {
    const walletId = String(methodRow?.sam_wallet_id || '').trim();
    if (/^0?9\d{7,9}$/.test(walletId) || /^\d{4,8}$/.test(walletId)) {
      return 'syriatel';
    }
  }
  return 'shamcash';
}

export function resolveShamCashCurrencyId(currencyOrId?: number | string): number {
  if (typeof currencyOrId === 'number' && Number.isFinite(currencyOrId)) {
    const n = Math.trunc(currencyOrId);
    if (n === 1 || n === 2 || n === 3) return n;
  }
  const raw = String(currencyOrId ?? '').trim().toUpperCase();
  if (raw === '1' || raw === 'USD') return 1;
  if (raw === '2' || raw === 'SYP') return 2;
  if (raw === '3' || raw === 'EUR') return 3;
  return 2;
}

export function calculateDepositCommission(params: {
  grossAmountUsd: number | string;
  feePercent?: number | string;
  discountEnabled?: boolean | number;
  discountPercent?: number | string;
}): {
  grossAmountUsd: number;
  feePercent: number;
  feeAmountUsd: number;
  netAmountUsd: number;
  discountAppliedUsd: number;
  totalCreditUsd: number;
} {
  const gross = Math.max(0, roundDecimal(parseDecimal(params.grossAmountUsd), 4));
  const rawFeePct = parseDecimal(params.feePercent ?? 0);
  const feePercent = Number.isFinite(rawFeePct) ? Math.max(0, Math.min(50, roundDecimal(rawFeePct, 4))) : 0;
  const feeAmountUsd = roundDecimal((gross * feePercent) / 100, 4);
  const netAmountUsd = Math.max(0, roundDecimal(gross - feeAmountUsd, 4));
  const discPct = params.discountEnabled
    ? Math.max(0, Math.min(50, roundDecimal(parseDecimal(params.discountPercent ?? 0), 4)))
    : 0;
  const discountAppliedUsd = discPct > 0 ? roundDecimal((netAmountUsd * discPct) / 100, 4) : 0;
  const totalCreditUsd = roundDecimal(netAmountUsd + discountAppliedUsd, 4);
  return {
    grossAmountUsd: gross,
    feePercent,
    feeAmountUsd,
    netAmountUsd,
    discountAppliedUsd,
    totalCreditUsd,
  };
}

export function sanitizeDepositMethodForClient(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: _secret, ...rest } = row;
  return {
    ...rest,
    fee_percent: Math.max(0, Math.min(50, roundDecimal(parseDecimal(row.fee_percent ?? 0), 4))),
    has_sam_token: Boolean(String(_secret || '').trim()),
  };
}

export function sanitizeDepositMethodForAdmin(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: rawToken, ...rest } = row;
  return {
    ...rest,
    fee_percent: Math.max(0, Math.min(50, roundDecimal(parseDecimal(row.fee_percent ?? 0), 4))),
    sam_api_token: '',
    has_sam_token: Boolean(String(rawToken || '').trim()),
  };
}

export function resolveSamErrorCode(code: unknown, status: number): string {
  const c = String(code || '').trim().toUpperCase();
  if (c) return c;
  if (status === 401) return 'INVALID_API_KEY';
  if (status === 400) return 'VALIDATION_ERROR';
  if (status === 404) return 'NOT_FOUND';
  if (status === 410) return 'EXPIRED';
  if (status === 502) return 'WALLET_UPSTREAM_ERROR';
  return `HTTP_${status || 500}`;
}

export function mapSamApiError(code: unknown, status: number, fallback = ''): string {
  const c = resolveSamErrorCode(code, status);
  const extra = String(fallback || '').trim();
  if (c === 'WALLET_SESSION_EXPIRED') {
    return 'انتهت جلسة المحفظة، أعد ربطها';
  }
  if (c === 'MISSING_API_KEY' || c === 'INVALID_API_KEY' || status === 401) {
    return 'المفتاح مفقود أو غير صالح';
  }
  if (c === 'INVALID_IDENTIFIER') {
    return 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد';
  }
  if (c === 'VALIDATION_ERROR' || status === 400) {
    return extra ? `بيانات الطلب غير صحيحة (${extra})` : 'بيانات الطلب غير صحيحة';
  }
  if (c === 'NOT_FOUND' || status === 404) {
    return 'المحفظة أو الفاتورة غير موجودة';
  }
  if (c === 'EXPIRED' || status === 410) {
    return 'انتهت صلاحية الفاتورة';
  }
  if (c === 'PROVIDER_ERROR') {
    return extra ? `رفض المزوّد العملية: ${extra}` : 'رفض المزوّد العملية';
  }
  if (c === 'WALLET_UPSTREAM_ERROR' || status === 502 || status >= 500) {
    return 'تعذّر الاتصال بمزوّد المحفظة';
  }
  return extra || `خطأ من Sam API (${status} ${c})`;
}

export function buildSamApiError(
  payload: Record<string, unknown> | unknown[] | null | undefined,
  status: number,
  endpoint = ''
): SamApiError {
  const obj = payload && !Array.isArray(payload) ? payload : {};
  const rawCode = obj.code ?? obj.errorCode ?? obj.error_code;
  const resolvedCode = resolveSamErrorCode(rawCode, status);
  const upstreamMessage = String(obj.message ?? obj.error ?? obj.detail ?? '').trim();
  return new SamApiError({
    message: mapSamApiError(resolvedCode, status, upstreamMessage),
    status,
    code: resolvedCode,
    upstreamMessage,
    endpoint,
  });
}

export function toSamDiagnosticError(err: unknown): {
  status: number;
  code: string;
  message: string;
  upstream_message: string;
  endpoint: string;
} {
  if (err instanceof SamApiError) {
    return err.toDiagnostic();
  }
  const e = err as { status?: number; code?: string; upstreamMessage?: string; endpoint?: string; message?: string };
  const status = Number(e?.status || 502);
  const code = String(e?.code || '').trim().toUpperCase() || resolveSamErrorCode('', status);
  return {
    status,
    code,
    message: String(e?.message || 'تعذر الاتصال بخدمة التحقق').trim(),
    upstream_message: String(e?.upstreamMessage || '').trim(),
    endpoint: String(e?.endpoint || '').trim(),
  };
}

export function extractSamWalletIdentifier(w: Record<string, unknown>): string {
  const provider = String(w.provider || w.method || '').trim().toLowerCase();
  if (provider === 'shamcash') {
    return String(w.walletAddress || w.accountNumber || w.identifier || w.address || w.id || '').trim();
  }
  if (provider === 'syriatel') {
    return String(w.phone || w.cashCode || w.identifier || w.number || w.id || '').trim();
  }
  return String(
    w.walletAddress || w.accountNumber || w.phone || w.cashCode || w.identifier || w.id || ''
  ).trim();
}

export async function fetchSamWallets(apiToken: string): Promise<SamWallet[]> {
  const token = String(apiToken || '').trim();
  if (!token) {
    throw new SamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint: '/v1/wallets',
    });
  }
  const endpoint = '/v1/wallets';
  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildSamHeaders(token, false),
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok) {
    throw buildSamApiError(payload, res.status, endpoint);
  }

  let list: unknown[] = [];
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.wallets)) list = payload.wallets;
    else if (Array.isArray(payload.data)) list = payload.data;
    else if (Array.isArray(payload.items)) list = payload.items;
  }

  return list
    .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
    .map((w) => {
      const provider = String(w.provider || w.method || '').trim().toLowerCase();
      const identifier = extractSamWalletIdentifier(w);
      return {
        id: String(w.id ?? identifier ?? '').trim(),
        label: String(w.label || w.name || w.providerDisplayName || identifier || 'Wallet').trim(),
        provider,
        providerDisplayName: String(
          w.providerDisplayName ||
            (provider === 'shamcash' ? 'شام كاش (ShamCash)' : provider === 'syriatel' ? 'سيرياتيل كاش (Syriatel)' : provider)
        ).trim(),
        identifier,
        walletAddress: String(w.walletAddress || '').trim(),
        accountNumber: String(w.accountNumber || '').trim(),
        phone: String(w.phone || '').trim(),
        cashCode: String(w.cashCode || '').trim(),
        currency: String(w.currency || (provider === 'syriatel' ? 'SYP' : 'USD')).trim().toUpperCase(),
      };
    })
    .filter((w) => w.id || w.identifier);
}

export function parseSamBalancePayload(
  payload: unknown,
  provider: string,
  preferredCurrency = ''
): { balance: number; currency: string; balances: SamBalanceEntry[] } {
  const provNorm = String(provider || '').trim().toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
  const defaultCurrency = provNorm === 'syriatel' ? 'SYP' : 'USD';
  const pref = String(preferredCurrency || '').trim().toUpperCase();

  let rawEntries: unknown[] = [];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.balances)) rawEntries = obj.balances;
    else if (Array.isArray(obj.data)) rawEntries = obj.data;
    else if (Array.isArray(obj.items)) rawEntries = obj.items;
    else if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      const inner = obj.data as Record<string, unknown>;
      if (Array.isArray(inner.balances)) rawEntries = inner.balances;
      else rawEntries = [inner];
    } else {
      rawEntries = [obj];
    }
  }

  const balances: SamBalanceEntry[] = rawEntries
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      currency: String(item.currency ?? defaultCurrency).trim().toUpperCase() || defaultCurrency,
      amount: roundDecimal(parseDecimal(item.amount ?? item.balance ?? item.availableBalance ?? 0), 4),
      label: item.label !== undefined && item.label !== null && String(item.label).trim() !== '' ? String(item.label).trim() : null,
    }));

  const selected =
    (pref ? balances.find((b) => b.currency === pref) : undefined) ||
    balances.find((b) => b.currency === defaultCurrency) ||
    balances.find((b) => b.amount > 0) ||
    balances[0] || {
      currency: pref || defaultCurrency,
      amount: 0,
      label: null,
    };

  return {
    balance: selected.amount,
    currency: selected.currency,
    balances,
  };
}

export async function fetchSamWalletBalance(params: {
  token: string;
  provider: string;
  identifier: string;
  preferredCurrency?: string;
}): Promise<{
  provider: 'syriatel' | 'shamcash';
  identifier: string;
  endpoint: string;
  balance: number;
  currency: string;
  balances: SamBalanceEntry[];
  raw: unknown;
}> {
  const token = String(params.token || '').trim();
  const provNorm = params.provider.trim().toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
  const identifier = String(params.identifier || '').trim();
  const endpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/balance`;
  if (!token) {
    throw new SamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint,
    });
  }
  if (!identifier) {
    throw new SamApiError({
      message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
      status: 400,
      code: 'INVALID_IDENTIFIER',
      endpoint,
    });
  }

  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildSamHeaders(token, false),
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok || payload === null) {
    throw buildSamApiError(payload, res.status || 502, endpoint);
  }
  const parsed = parseSamBalancePayload(payload, provNorm, params.preferredCurrency);
  return {
    provider: provNorm,
    identifier,
    endpoint,
    balance: parsed.balance,
    currency: parsed.currency,
    balances: parsed.balances,
    raw: payload,
  };
}

export async function transferSamWallet(params: {
  token: string;
  provider: 'syriatel' | 'shamcash';
  identifier: string;
  recipient: string;
  amount: number;
  pinCode?: string;
  currencyId?: number | string;
  currency?: string;
  note?: string;
}): Promise<{ ok: boolean; transactionRef: string; status: string; message: string; raw: Record<string, unknown> }> {
  const provNorm = params.provider === 'syriatel' ? 'syriatel' : 'shamcash';
  const endpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(params.identifier)}/transfer`;
  const bodyPayload =
    provNorm === 'syriatel'
      ? {
          toGsmOrCode: params.recipient,
          amount: params.amount,
          ...(params.pinCode ? { pinCode: params.pinCode } : {}),
        }
      : {
          recipientAddress: params.recipient,
          currencyId: resolveShamCashCurrencyId(params.currencyId ?? params.currency ?? 2),
          amount: params.amount,
          ...(params.note ? { note: params.note } : {}),
        };

  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: buildSamHeaders(params.token, true),
    body: JSON.stringify(bodyPayload),
    signal: AbortSignal.timeout(15000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  return {
    ok: payload.success !== false,
    transactionRef: String(node.transactionRef ?? node.txId ?? node.id ?? '').trim(),
    status: String(node.status ?? 'completed').trim().toLowerCase(),
    message: String(node.message ?? payload.message ?? '').trim(),
    raw: node,
  };
}

export async function createSamInvoice(params: {
  token: string;
  method: string;
  identifier: string;
  amount: number | string;
  currency: string;
  webhookUrl: string;
}): Promise<{ invoiceId: string; payUrl: string; paymentUrl: string; expiresAt: string; status: string; raw: Record<string, unknown> }> {
  const endpoint = '/v1/invoices';
  const amountNum = roundDecimal(parseDecimal(params.amount), 4);
  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: buildSamHeaders(params.token, true),
    body: JSON.stringify({
      method: params.method === 'syriatel' ? 'syriatel' : 'shamcash',
      identifier: params.identifier,
      amount: String(amountNum > 0 ? amountNum : params.amount),
      currency: String(params.currency || 'USD').trim().toUpperCase(),
      webhookUrl: params.webhookUrl,
    }),
    signal: AbortSignal.timeout(10000),
  });

  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const invoiceId = String(node.invoiceId ?? node.id ?? payload.invoiceId ?? '').trim();
  const paymentUrl = String(
    node.paymentUrl ?? node.payUrl ?? node.pay_url ?? node.url ?? payload.paymentUrl ?? payload.payUrl ?? ''
  ).trim();
  const expiresAt = String(node.expiresAt ?? payload.expiresAt ?? '').trim();
  const status = String(node.status ?? payload.status ?? 'pending').trim().toLowerCase();
  if (!invoiceId && !paymentUrl) {
    throw new SamApiError({
      message: 'استجابة Sam API لم تتضمن معرف الفاتورة أو رابط الدفع',
      status: 502,
      code: 'WALLET_UPSTREAM_ERROR',
      endpoint,
    });
  }
  return { invoiceId, payUrl: paymentUrl, paymentUrl, expiresAt, status, raw: node };
}

export async function getSamInvoiceStatus(params: {
  token?: string;
  invoiceId: string;
}): Promise<{ paid: boolean; expired: boolean; status: string; amount: number; currency: string; transactionRef: string; raw: Record<string, unknown> }> {
  const endpoint = `/pay/${encodeURIComponent(params.invoiceId)}`;
  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildSamHeaders(params.token, false),
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const status = String(node.status ?? payload.status ?? '').trim().toLowerCase();
  const paid =
    node.paid === true ||
    payload.paid === true ||
    Boolean(node.paidAt) ||
    status === 'paid' ||
    status === 'completed' ||
    status === 'success' ||
    status === 'approved';
  const expired = status === 'expired' || status === 'cancelled' || status === 'canceled';
  return {
    paid,
    expired,
    status: status || (paid ? 'paid' : 'pending'),
    amount: parseDecimal(node.paidAmount ?? node.amount ?? payload.amount ?? 0),
    currency: String(node.currency ?? payload.currency ?? '').trim().toUpperCase(),
    transactionRef: String(node.transactionRef ?? node.txId ?? '').trim(),
    raw: node,
  };
}

export async function verifySamInvoice(params: {
  token?: string;
  invoiceId: string;
  transactionRef: string;
}): Promise<{ paid: boolean; status: string; amount: number; currency: string; transactionRef: string; message: string; raw: Record<string, unknown> }> {
  const endpoint = `/pay/${encodeURIComponent(params.invoiceId)}/verify`;
  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: buildSamHeaders(params.token, true),
    body: JSON.stringify({ transactionRef: params.transactionRef }),
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw buildSamApiError(payload, res.status || 502, endpoint);
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const status = String(node.status ?? payload.status ?? '').trim().toLowerCase();
  const paid =
    node.paid === true ||
    payload.paid === true ||
    payload.verified === true ||
    status === 'paid' ||
    status === 'completed' ||
    status === 'success' ||
    status === 'approved';
  return {
    paid,
    status: status || (paid ? 'paid' : 'pending'),
    amount: parseDecimal(node.paidAmount ?? node.amount ?? payload.amount ?? 0),
    currency: String(node.currency ?? payload.currency ?? '').trim().toUpperCase(),
    transactionRef: String(node.transactionRef ?? node.txId ?? params.transactionRef).trim(),
    message: String(node.message ?? payload.message ?? '').trim(),
    raw: node,
  };
}

export async function fetchSamIncomingTransactions(params: {
  token: string;
  provider: string;
  identifier: string;
  direction?: 'in' | 'out' | 'all';
}): Promise<SamTransaction[]> {
  const token = String(params.token || '').trim();
  const provNorm = params.provider.trim().toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
  const identifier = String(params.identifier || '').trim();
  const direction = params.direction || 'in';
  const endpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/transactions?direction=${direction}`;
  if (!token) {
    throw new SamApiError({
      message: 'المفتاح مفقود أو غير صالح',
      status: 401,
      code: 'MISSING_API_KEY',
      endpoint,
    });
  }
  if (!identifier) {
    throw new SamApiError({
      message: 'تنسيق معرّف المحفظة غير مطابق للمزوّد المحدد',
      status: 400,
      code: 'INVALID_IDENTIFIER',
      endpoint,
    });
  }

  const res = await fetch(`${SAM_API_BASE}${endpoint}`, {
    method: 'GET',
    headers: buildSamHeaders(token, false),
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok || payload === null) {
    throw buildSamApiError(payload, res.status || 502, endpoint);
  }

  let list: unknown[] = [];
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.transactions)) list = payload.transactions;
    else if (Array.isArray(payload.data)) list = payload.data;
    else if (Array.isArray(payload.items)) list = payload.items;
  }

  return list
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t) => {
      const occurredAt = String(t.occurredAt ?? t.createdAt ?? t.created_at ?? t.date ?? '').trim();
      const txType = String(t.type ?? t.direction ?? 'credit').trim().toLowerCase();
      return {
        id: String(t.id ?? t.txId ?? t.transactionId ?? '').trim(),
        transactionRef: String(
          t.transactionRef ?? t.reference ?? t.ref ?? t.txRef ?? t.id ?? t.txId ?? ''
        ).trim(),
        amount: parseDecimal(t.amount ?? t.paidAmount ?? t.value ?? 0),
        currency: String(t.currency ?? '').trim().toUpperCase(),
        direction: String(t.direction ?? t.type ?? 'in').trim().toLowerCase(),
        type: txType,
        counterparty: String(t.counterparty ?? t.sender ?? t.from ?? '').trim(),
        description: String(t.description ?? t.note ?? '').trim(),
        status: t.status !== null && t.status !== undefined && String(t.status).trim() !== ''
          ? String(t.status).trim().toLowerCase()
          : 'completed',
        createdAt: occurredAt,
        occurredAt,
        raw: t,
      };
    });
}

export function normalizeSamTransactionRef(value: unknown): string {
  return String(value ?? '')
    .replace(/[\s\u00A0\u200E\u200F]+/g, '')
    .trim();
}

export interface SamTransactionMatchInspection {
  matched: SamTransaction | null;
  reasonCode:
    | 'MATCHED'
    | 'INVALID_INPUT'
    | 'NO_INCOMING_TRANSACTIONS'
    | 'TX_REF_NOT_FOUND'
    | 'DIRECTION_NOT_INCOMING'
    | 'STATUS_REJECTED'
    | 'CURRENCY_MISMATCH'
    | 'AMOUNT_MISMATCH';
  reasonText: string;
  txCount: number;
  matchedCandidate?: {
    id: string;
    amount: number;
    currency: string;
    direction: string;
    status: string;
    occurredAt: string;
  };
}

export function inspectSamTransactionMatch(
  txs: SamTransaction[],
  referenceCode: string,
  expectedAmount: number | string,
  expectedCurrency: string
): SamTransactionMatchInspection {
  const cleanRef = normalizeSamTransactionRef(referenceCode);
  const expAmt = parseDecimal(expectedAmount);
  const expCurr = String(expectedCurrency || '').trim().toUpperCase();
  const txCount = Array.isArray(txs) ? txs.length : 0;

  if (!cleanRef || !Number.isFinite(expAmt) || expAmt <= 0) {
    return {
      matched: null,
      reasonCode: 'INVALID_INPUT',
      reasonText: 'رقم العملية أو المبلغ المتوقع غير صالح للمطابقة',
      txCount,
    };
  }

  if (txCount === 0) {
    return {
      matched: null,
      reasonCode: 'NO_INCOMING_TRANSACTIONS',
      reasonText: `سجل الحركات الواردة (direction=in) فارغ (0 حركات) ولم يتم العثور على العملية ${cleanRef}`,
      txCount: 0,
    };
  }

  let refCandidate: SamTransaction | null = null;
  let failureReason: SamTransactionMatchInspection['reasonCode'] | null = null;
  let failureText = '';

  for (const tx of txs) {
    const candidates = [
      normalizeSamTransactionRef(tx.id),
      normalizeSamTransactionRef(tx.transactionRef),
      normalizeSamTransactionRef(tx.raw?.txId),
      normalizeSamTransactionRef(tx.raw?.transactionId),
      normalizeSamTransactionRef(tx.raw?.reference),
      normalizeSamTransactionRef(tx.raw?.ref),
      normalizeSamTransactionRef(tx.raw?.reference_code),
    ].filter(Boolean);

    if (!candidates.includes(cleanRef)) continue;
    refCandidate = tx;

    if (tx.direction && tx.direction !== 'in' && tx.direction !== 'incoming' && tx.direction !== 'credit') {
      failureReason = 'DIRECTION_NOT_INCOMING';
      failureText = `تم العثور على العملية ${cleanRef} لكن اتجاهها (${tx.direction}) ليس وارداً (in/credit)`;
      continue;
    }
    if (['failed', 'rejected', 'cancelled', 'canceled', 'expired'].includes(tx.status)) {
      failureReason = 'STATUS_REJECTED';
      failureText = `تم العثور على العملية ${cleanRef} لكن حالتها مرفوضة/ملغاة (${tx.status})`;
      continue;
    }
    if (expCurr && tx.currency && tx.currency !== expCurr) {
      failureReason = 'CURRENCY_MISMATCH';
      failureText = `تم العثور على العملية ${cleanRef} بمبلغ ${tx.amount} لكن عملتها (${tx.currency}) لا تطابق عملة الوسيلة (${expCurr})`;
      continue;
    }
    const txAmt = parseDecimal(tx.amount);
    if (!Number.isFinite(txAmt) || txAmt <= 0 || Math.abs(txAmt - expAmt) > 0.0001) {
      failureReason = 'AMOUNT_MISMATCH';
      failureText = `تم العثور على العملية ${cleanRef} ضمن الحركات الواردة لكن مبلغها (${txAmt} ${tx.currency || expCurr}) يختلف عن المبلغ المطلوب (${expAmt} ${expCurr})`;
      continue;
    }

    return {
      matched: tx,
      reasonCode: 'MATCHED',
      reasonText: `تمت مطابقة العملية ${cleanRef} بمبلغ ${txAmt} ${tx.currency || expCurr} بنجاح`,
      txCount,
      matchedCandidate: {
        id: tx.id || cleanRef,
        amount: txAmt,
        currency: tx.currency || expCurr,
        direction: tx.direction,
        status: tx.status,
        occurredAt: tx.occurredAt || tx.createdAt || '',
      },
    };
  }

  if (refCandidate && failureReason) {
    return {
      matched: null,
      reasonCode: failureReason,
      reasonText: failureText,
      txCount,
      matchedCandidate: {
        id: refCandidate.id || cleanRef,
        amount: parseDecimal(refCandidate.amount),
        currency: refCandidate.currency || '',
        direction: refCandidate.direction,
        status: refCandidate.status,
        occurredAt: refCandidate.occurredAt || refCandidate.createdAt || '',
      },
    };
  }

  return {
    matched: null,
    reasonCode: 'TX_REF_NOT_FOUND',
    reasonText: `لم يتم العثور على العملية رقم ${cleanRef} ضمن آخر ${txCount} حركة واردة (direction=in)`,
    txCount,
  };
}

export interface SamVerifyDiagnosticLogEntry {
  at: string;
  route: string;
  provider: string;
  identifier: string;
  methodId: number;
  transactionRef: string;
  expectedAmount: number;
  expectedCurrency: string;
  outcome: 'matched' | 'failed' | 'duplicate' | 'error';
  reasonCode: string;
  reasonText: string;
  samStatus?: number;
  samCode?: string;
  txCount?: number;
  netAmountUsd?: number;
}

const recentSamVerifyLogs: SamVerifyDiagnosticLogEntry[] = [];

export function recordSamVerifyDiagnostic(entry: Omit<SamVerifyDiagnosticLogEntry, 'at'>) {
  const full: SamVerifyDiagnosticLogEntry = {
    at: new Date().toISOString(),
    ...entry,
  };
  recentSamVerifyLogs.unshift(full);
  if (recentSamVerifyLogs.length > 25) {
    recentSamVerifyLogs.length = 25;
  }
  const tag = `[SAM-VERIFY:${full.outcome.toUpperCase()}]`;
  const payload = {
    route: full.route,
    provider: full.provider,
    identifier: full.identifier ? `${full.identifier.slice(0, 4)}***${full.identifier.slice(-3)}` : '',
    methodId: full.methodId,
    transactionRef: full.transactionRef,
    expectedAmount: full.expectedAmount,
    expectedCurrency: full.expectedCurrency,
    reasonCode: full.reasonCode,
    reasonText: full.reasonText,
    samStatus: full.samStatus,
    samCode: full.samCode,
    txCount: full.txCount,
    netAmountUsd: full.netAmountUsd,
  };
  if (full.outcome === 'matched') {
    console.info(tag, JSON.stringify(payload));
  } else {
    console.warn(tag, JSON.stringify(payload));
  }
  return full;
}

export function getRecentSamVerifyDiagnostics(limit = 10): SamVerifyDiagnosticLogEntry[] {
  return recentSamVerifyLogs.slice(0, Math.max(1, Math.min(25, limit)));
}

export async function testSamWalletConnection(params: {
  token: string;
  provider: string;
  identifier: string;
  preferredCurrency?: string;
  transactionRef?: string;
  expectedAmount?: number | string;
  feePercent?: number | string;
}) {
  const provNorm = params.provider.trim().toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
  const identifier = String(params.identifier || '').trim();
  const balanceEndpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/balance`;
  const txEndpoint = `/v1/wallets/${provNorm}/${encodeURIComponent(identifier)}/transactions?direction=in`;

  let balanceResult: {
    ok: boolean;
    balance?: number;
    currency?: string;
    balances?: SamBalanceEntry[];
    error?: ReturnType<typeof toSamDiagnosticError>;
  } = { ok: false };

  let transactionsResult: {
    ok: boolean;
    count?: number;
    transactions?: Array<{
      id: string;
      type: string;
      amount: number;
      currency: string;
      counterparty: string;
      status: string;
      occurredAt: string;
    }>;
    error?: ReturnType<typeof toSamDiagnosticError>;
  } = { ok: false };

  let fetchedTxs: SamTransaction[] = [];

  try {
    const bal = await fetchSamWalletBalance({
      token: params.token,
      provider: provNorm,
      identifier,
      preferredCurrency: params.preferredCurrency,
    });
    balanceResult = {
      ok: true,
      balance: bal.balance,
      currency: bal.currency,
      balances: bal.balances,
    };
  } catch (err) {
    balanceResult = {
      ok: false,
      error: toSamDiagnosticError(err),
    };
  }

  try {
    fetchedTxs = await fetchSamIncomingTransactions({
      token: params.token,
      provider: provNorm,
      identifier,
      direction: 'in',
    });
    transactionsResult = {
      ok: true,
      count: fetchedTxs.length,
      transactions: fetchedTxs.slice(0, 10).map((t) => ({
        id: t.id,
        type: t.type,
        amount: t.amount,
        currency: t.currency,
        counterparty: t.counterparty,
        status: t.status,
        occurredAt: t.occurredAt,
      })),
    };
  } catch (err) {
    transactionsResult = {
      ok: false,
      error: toSamDiagnosticError(err),
    };
  }

  const probeRef = normalizeSamTransactionRef(params.transactionRef);
  const probeAmount = parseDecimal(params.expectedAmount ?? 0);
  const targetCurrency =
    String(params.preferredCurrency || balanceResult.currency || (provNorm === 'syriatel' ? 'SYP' : 'USD'))
      .trim()
      .toUpperCase();

  let verificationProbe: {
    tested: boolean;
    transactionRef: string;
    expectedAmount: number;
    currency: string;
    matched: boolean;
    reasonCode: string;
    reasonText: string;
    txCount: number;
    foundCandidate?: SamTransactionMatchInspection['matchedCandidate'];
    commissionPreview?: ReturnType<typeof calculateDepositCommission>;
  } | null = null;

  if (probeRef || probeAmount > 0) {
    if (!transactionsResult.ok) {
      verificationProbe = {
        tested: true,
        transactionRef: probeRef,
        expectedAmount: probeAmount,
        currency: targetCurrency,
        matched: false,
        reasonCode: transactionsResult.error?.code || 'SAM_API_ERROR',
        reasonText: transactionsResult.error?.message || 'تعذر جلب الحركات الواردة من المزود',
        txCount: 0,
      };
    } else {
      const inspection = inspectSamTransactionMatch(fetchedTxs, probeRef, probeAmount, targetCurrency);
      verificationProbe = {
        tested: true,
        transactionRef: probeRef,
        expectedAmount: probeAmount,
        currency: targetCurrency,
        matched: Boolean(inspection.matched),
        reasonCode: inspection.reasonCode,
        reasonText: inspection.reasonText,
        txCount: inspection.txCount,
        foundCandidate: inspection.matchedCandidate,
        commissionPreview: inspection.matched
          ? calculateDepositCommission({
              grossAmountUsd: probeAmount,
              feePercent: params.feePercent ?? 0,
            })
          : undefined,
      };
    }
  }

  const firstError = balanceResult.error || transactionsResult.error || null;
  return {
    ok: balanceResult.ok && transactionsResult.ok,
    provider: provNorm,
    identifier,
    endpoints: {
      balance: balanceEndpoint,
      transactions: txEndpoint,
    },
    balance_check: balanceResult,
    transactions_check: transactionsResult,
    balance: balanceResult.balance ?? 0,
    currency: targetCurrency,
    balances: balanceResult.balances || [],
    transactions: transactionsResult.transactions || [],
    verification_probe: verificationProbe,
    recent_verify_logs: getRecentSamVerifyDiagnostics(8),
    diagnostic_error: firstError,
  };
}

export function findMatchingSamTransaction(
  txs: SamTransaction[],
  referenceCode: string,
  expectedAmount: number | string,
  expectedCurrency: string
): SamTransaction | null {
  return inspectSamTransactionMatch(txs, referenceCode, expectedAmount, expectedCurrency).matched;
}
