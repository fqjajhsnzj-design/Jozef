import crypto from 'node:crypto';
import { db } from './db.ts';
import {
  type AuthUser,
  creditUserWalletWithDebtSettlement,
  getSettingsMap,
  isSafeImageOrDataUrl,
  sanitizeUser,
  syncPaymentMethodToDepositMethod,
} from './helpers.ts';
import {
  PUBLIC_DEPOSIT_NOT_FOUND_AR,
  PUBLIC_DEPOSIT_VERIFIED_AR,
  type SamTransaction,
  calculateDepositCommission,
  fetchSamIncomingTransactions,
  formatUsdAmountText,
  inspectSamTransactionMatch,
  normalizeSamTransactionRef,
  parseDecimal,
  recordSamVerifyDiagnostic,
  resolveSamCredentials,
  roundDecimal,
  toSamDiagnosticError,
} from './samApi.ts';

export const AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY = 'auto_deposit_sandbox_json';

export interface AutoDepositSandboxConfig {
  enabled: boolean;
  updated_at: string;
}

export interface AutoDepositAuditSnapshot {
  balanceBefore: number;
  balanceAfter: number;
  realBalanceBefore: number;
  realBalanceAfter: number;
  grossAmountUsd: number;
  localAmount: number;
  currency: string;
  rateUsed: number;
  feePercent: number;
  feeAmountUsd: number;
  netAmountUsd: number;
  discountAppliedUsd: number;
  totalCreditUsd: number;
}

export interface AutoDepositVerifyResult {
  ok: boolean;
  status: number;
  verified?: boolean;
  code: string;
  message: string;
  reasonText?: string;
  isTest: boolean;
  deposit?: Record<string, unknown> | null;
  transaction?: Record<string, unknown> | null;
  user?: ReturnType<typeof sanitizeUser> | null;
  audit: AutoDepositAuditSnapshot;
  inspection?: {
    reasonCode: string;
    reasonText: string;
    txCount: number;
  };
}

export interface SandboxSuiteStepResult {
  id: string;
  name_ar: string;
  name_en: string;
  passed: boolean;
  duration_ms: number;
  inputs: Record<string, unknown>;
  audit: AutoDepositAuditSnapshot;
  reason: string;
  assertions: Array<{ label: string; passed: boolean; expected?: string; actual?: string }>;
}

export interface SandboxSuiteReport {
  run_id: number;
  provider: string;
  method_id: number | null;
  method_name: string;
  target_user_id: number;
  target_username: string;
  overall_status: 'passed' | 'failed';
  passed_count: number;
  failed_count: number;
  duration_ms: number;
  created_at: string;
  steps: SandboxSuiteStepResult[];
}

export type IncomingTxFetcher = (params: {
  token: string;
  provider: string;
  identifier: string;
  direction?: 'in' | 'out' | 'all';
}) => Promise<SamTransaction[]>;

export function isSimulationLockedInEnv(): boolean {
  const raw = String(process.env.AUTO_DEPOSIT_SIMULATION_LOCKED || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export function isEnvForceSimulationEnabled(): boolean {
  const raw = String(process.env.AUTO_DEPOSIT_SIMULATION_MODE || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export function getAutoDepositSandboxConfig(): AutoDepositSandboxConfig & {
  env_forced: boolean;
  env_locked: boolean;
  is_production: boolean;
} {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY) as { value: string } | undefined;

  let storedEnabled = false;
  let updatedAt = '';
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value) as Partial<AutoDepositSandboxConfig>;
      storedEnabled = Boolean(parsed.enabled);
      updatedAt = String(parsed.updated_at || '');
    } catch {
      storedEnabled = false;
    }
  }

  const envForced = isEnvForceSimulationEnabled();
  const envLocked = isSimulationLockedInEnv();
  const isProd = process.env.NODE_ENV === 'production';

  return {
    enabled: envForced || (!envLocked && storedEnabled),
    updated_at: updatedAt,
    env_forced: envForced,
    env_locked: envLocked,
    is_production: isProd,
  };
}

export function saveAutoDepositSandboxConfig(enabled: boolean) {
  if (enabled && isSimulationLockedInEnv()) {
    throw new Error('وضع المحاكاة مقفل عبر متغير البيئة AUTO_DEPOSIT_SIMULATION_LOCKED');
  }
  const next: AutoDepositSandboxConfig = {
    enabled: Boolean(enabled),
    updated_at: new Date().toISOString(),
  };
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(AUTO_DEPOSIT_SANDBOX_SETTINGS_KEY, JSON.stringify(next));
  return getAutoDepositSandboxConfig();
}

export function resolveCurrencyRateForDeposit(code: string): number {
  const upper = String(code || 'USD').trim().toUpperCase();
  if (!upper || upper === 'USD') return 1;
  const row = db
    .prepare('SELECT rate_per_usd FROM currencies WHERE upper(code) = ? LIMIT 1')
    .get(upper) as { rate_per_usd?: number } | undefined;
  if (row && Number(row.rate_per_usd) > 0) return Number(row.rate_per_usd);
  const settings = getSettingsMap();
  const rates = (settings.exchange_rates as Record<string, number>) || {};
  const fallback = Number(rates[upper] || 0);
  return fallback > 0 ? fallback : 1;
}

export function isSqliteUniqueConstraintErr(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || '').toLowerCase();
  const code = String((err as { code?: string })?.code || '').toUpperCase();
  if (msg.includes('foreign key') || code.includes('FOREIGNKEY')) return false;
  return (
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    msg.includes('unique constraint')
  );
}

/**
 * Checks whether a transaction reference or external Sam TX ID has already been verified and credited.
 * Isolates real transactions (is_test = 0) from sandbox test transactions (is_test = 1) while enforcing
 * identical uniqueness & idempotency rules inside each lane.
 */
export function findExistingVerifiedDeposit(params: {
  referenceCode?: string;
  samTxId?: string;
  methodId?: number;
  isTest?: boolean;
}): boolean {
  const ref = normalizeSamTransactionRef(params.referenceCode);
  const txId = normalizeSamTransactionRef(params.samTxId);
  const methodId = Number(params.methodId || 0);
  const testFlag = params.isTest ? 1 : 0;

  if (txId) {
    const lockedByTx = db
      .prepare(
        "SELECT id FROM verified_deposit_transactions WHERE (sam_tx_id = ? OR transaction_ref = ?) AND status = 'verified' AND COALESCE(is_test, 0) = ? LIMIT 1"
      )
      .get(txId, txId, testFlag) as { id: number } | undefined;
    if (lockedByTx) return true;

    const legacyTx = db
      .prepare(
        "SELECT id FROM deposits WHERE sam_tx_id = ? AND status = 'approved' AND COALESCE(is_test, 0) = ? LIMIT 1"
      )
      .get(txId, testFlag) as { id: number } | undefined;
    if (legacyTx) return true;
  }

  if (ref) {
    const lockedByRef =
      methodId > 0
        ? (db
            .prepare(
              `SELECT id FROM verified_deposit_transactions
               WHERE ((transaction_ref = ? AND (deposit_method_id = ? OR deposit_method_id = 0)) OR sam_tx_id = ?)
                 AND status = 'verified'
                 AND COALESCE(is_test, 0) = ?
               LIMIT 1`
            )
            .get(ref, methodId, ref, testFlag) as { id: number } | undefined)
        : (db
            .prepare(
              "SELECT id FROM verified_deposit_transactions WHERE (transaction_ref = ? OR sam_tx_id = ?) AND status = 'verified' AND COALESCE(is_test, 0) = ? LIMIT 1"
            )
            .get(ref, ref, testFlag) as { id: number } | undefined);
    if (lockedByRef) return true;

    const legacyRef =
      methodId > 0
        ? (db
            .prepare(
              "SELECT id FROM deposits WHERE (sam_tx_id = ? OR (reference_code = ? AND deposit_method_id = ?)) AND status = 'approved' AND COALESCE(is_test, 0) = ? LIMIT 1"
            )
            .get(ref, ref, methodId, testFlag) as { id: number } | undefined)
        : (db
            .prepare(
              "SELECT id FROM deposits WHERE (sam_tx_id = ? OR reference_code = ?) AND status = 'approved' AND COALESCE(is_test, 0) = ? LIMIT 1"
            )
            .get(ref, ref, testFlag) as { id: number } | undefined);
    if (legacyRef) return true;
  }

  return false;
}

function readUserBalances(userId: number): { balanceUsd: number; sandboxBalanceUsd: number } {
  const row = db
    .prepare('SELECT balance_usd, COALESCE(sandbox_balance_usd, 0) as sandbox_balance_usd FROM users WHERE id = ?')
    .get(userId) as { balance_usd?: number; sandbox_balance_usd?: number } | undefined;
  return {
    balanceUsd: roundDecimal(Number(row?.balance_usd || 0), 4),
    sandboxBalanceUsd: roundDecimal(Number(row?.sandbox_balance_usd || 0), 4),
  };
}

/**
 * Authoritative shared verification & crediting pipeline used by BOTH:
 * 1) Real automatic deposits (`POST /api/deposits`, `POST /api/deposits/verify`)
 * 2) Dry-run / Sandbox simulations & automated test scenarios (`dryRun: true`)
 *
 * In `dryRun` mode:
 * - No real HTTP transfer or Sam API call is sent; incoming transactions are read from `sandboxTransactions`
 *   (or custom fetcher), while every validation, matching, commission, idempotency lock, and ledger write runs
 *   through the exact same code paths.
 * - Credits go ONLY to `users.sandbox_balance_usd` and rows are tagged `is_test = 1`, leaving real
 *   `users.balance_usd` and live profit totals 100% isolated.
 */
export async function processAutoDepositTransactionVerification(params: {
  userId: number;
  methodRow: Record<string, unknown> | null;
  referenceCodeRaw: unknown;
  localAmountInput?: unknown;
  usdAmountInput?: unknown;
  currencyCodeInput?: unknown;
  customFields?: Record<string, unknown>;
  note?: string;
  proofUrl?: string;
  routeTag?: string;
  dryRun?: boolean;
  sandboxTransactions?: SamTransaction[];
  incomingTransactionsFetcher?: IncomingTxFetcher;
}): Promise<AutoDepositVerifyResult> {
  const dryRun = Boolean(params.dryRun);
  const routeTag = params.routeTag || (dryRun ? 'SANDBOX /auto-deposit' : 'POST /api/deposits/verify');
  const methodRow = params.methodRow;
  const methodId = Number(methodRow?.id || 0);
  const initialBalances = readUserBalances(params.userId);

  const emptyAudit = (partial?: Partial<AutoDepositAuditSnapshot>): AutoDepositAuditSnapshot => ({
    balanceBefore: dryRun ? initialBalances.sandboxBalanceUsd : initialBalances.balanceUsd,
    balanceAfter: dryRun ? initialBalances.sandboxBalanceUsd : initialBalances.balanceUsd,
    realBalanceBefore: initialBalances.balanceUsd,
    realBalanceAfter: initialBalances.balanceUsd,
    grossAmountUsd: 0,
    localAmount: 0,
    currency: String(methodRow?.currency_code || params.currencyCodeInput || 'USD').trim().toUpperCase() || 'USD',
    rateUsed: 1,
    feePercent: roundDecimal(parseDecimal(methodRow?.fee_percent ?? 0), 4),
    feeAmountUsd: 0,
    netAmountUsd: 0,
    discountAppliedUsd: 0,
    totalCreditUsd: 0,
    ...partial,
  });

  if (methodRow && Number(methodRow.is_active ?? 1) !== 1) {
    return {
      ok: false,
      status: 400,
      code: 'METHOD_INACTIVE',
      message: 'وسيلة الإيداع غير متاحة حالياً',
      reasonText: 'وسيلة الإيداع معطّلة (is_active = 0)',
      isTest: dryRun,
      audit: emptyAudit(),
    };
  }

  if (methodRow && String(methodRow.sam_verify_mode || 'both').trim().toLowerCase() === 'invoice') {
    return {
      ok: false,
      status: 400,
      code: 'INVOICE_ONLY_METHOD',
      message: 'هذه الوسيلة مخصصة للدفع عبر رابط الفاتورة فقط',
      reasonText: 'sam_verify_mode = invoice لا يقبل التحقق برقم العملية',
      isTest: dryRun,
      audit: emptyAudit(),
    };
  }

  const referenceCode = normalizeSamTransactionRef(params.referenceCodeRaw).slice(0, 120);
  if (!referenceCode) {
    return {
      ok: false,
      status: 400,
      code: 'MISSING_REFERENCE',
      message: 'يرجى إدخال رقم العملية / المرجع للتحقق',
      reasonText: 'رقم العملية / المرجع فارغ',
      isTest: dryRun,
      audit: emptyAudit(),
    };
  }

  const depositCurrency =
    String(methodRow?.currency_code || params.currencyCodeInput || 'USD')
      .trim()
      .toUpperCase() || 'USD';
  const rateUsed = resolveCurrencyRateForDeposit(depositCurrency);

  const rawLocal = params.localAmountInput !== undefined ? parseDecimal(params.localAmountInput) : 0;
  const rawUsd = params.usdAmountInput !== undefined ? parseDecimal(params.usdAmountInput) : 0;

  let localAmount = 0;
  let grossAmountUsd = 0;
  if (Number.isFinite(rawLocal) && rawLocal > 0) {
    localAmount = roundDecimal(rawLocal, 4);
    grossAmountUsd = roundDecimal(localAmount / rateUsed, 4);
  } else if (Number.isFinite(rawUsd) && rawUsd > 0) {
    grossAmountUsd = roundDecimal(rawUsd, 4);
    localAmount = roundDecimal(grossAmountUsd * rateUsed, 4);
  }

  if (!Number.isFinite(localAmount) || localAmount <= 0 || !Number.isFinite(grossAmountUsd) || grossAmountUsd <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_AMOUNT',
      message: 'يرجى إدخال المبلغ المحوّل بشكل صحيح',
      reasonText: 'المبلغ المحوّل يجب أن يكون أكبر من صفر',
      isTest: dryRun,
      audit: emptyAudit({ currency: depositCurrency, rateUsed }),
    };
  }

  // Min / Max boundary validation
  const minAmt = methodRow ? Number(methodRow.min_amount_usd || 0.01) : 0.01;
  const maxAmt = methodRow ? Math.max(minAmt, Number(methodRow.max_amount_usd || 50000)) : 50000;
  if (grossAmountUsd < minAmt || grossAmountUsd > maxAmt) {
    return {
      ok: false,
      status: 400,
      code: 'AMOUNT_OUT_OF_RANGE',
      message: `المبلغ المقابل بالدولار يجب أن يكون بين $${minAmt} و $${maxAmt}`,
      reasonText: `المبلغ المكافئ ($${grossAmountUsd}) خارج النطاق المسموح ($${minAmt} – $${maxAmt})`,
      isTest: dryRun,
      audit: emptyAudit({ currency: depositCurrency, rateUsed, localAmount, grossAmountUsd }),
    };
  }

  // Validate required custom fields (e.g. sender phone / sender account)
  const customFieldsRaw =
    params.customFields && typeof params.customFields === 'object' ? params.customFields : {};
  const cleanedCustomFields: Record<string, string> = {};

  if (methodRow) {
    let reqFields: Array<{ key?: string; label?: string; type?: string; required?: boolean }> = [];
    try {
      const parsed = JSON.parse(String(methodRow.required_fields_json || '[]'));
      if (Array.isArray(parsed)) reqFields = parsed;
    } catch {
      reqFields = [];
    }
    for (const f of reqFields) {
      const fKey = String(f.key || f.label || '').trim();
      const fLabel = String(f.label || f.key || '').trim();
      if (!fKey && !fLabel) continue;
      const rawVal =
        customFieldsRaw[fLabel] !== undefined
          ? customFieldsRaw[fLabel]
          : customFieldsRaw[fKey] !== undefined
            ? customFieldsRaw[fKey]
            : '';
      const valStr = String(rawVal ?? '').trim().slice(0, 600);
      if (f.required !== false && !valStr) {
        return {
          ok: false,
          status: 400,
          code: 'MISSING_REQUIRED_FIELD',
          message: `يرجى تعبئة الحقل المطلوب: ${fLabel || fKey}`,
          reasonText: `الحقل المطلوب مفقود: ${fLabel || fKey}`,
          isTest: dryRun,
          audit: emptyAudit({ currency: depositCurrency, rateUsed, localAmount, grossAmountUsd }),
        };
      }
      if (valStr && String(f.type || '').toLowerCase() === 'image' && !isSafeImageOrDataUrl(valStr)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_FIELD_IMAGE',
          message: `رابط الصورة للحقل (${fLabel || fKey}) غير صالح`,
          reasonText: `صيغة صورة الحقل (${fLabel || fKey}) غير صالحة`,
          isTest: dryRun,
          audit: emptyAudit({ currency: depositCurrency, rateUsed, localAmount, grossAmountUsd }),
        };
      }
      if (valStr) {
        cleanedCustomFields[fLabel || fKey] = valStr;
      }
    }
  }
  for (const [k, v] of Object.entries(customFieldsRaw)) {
    const cleanKey = String(k || '').trim().slice(0, 120);
    const cleanVal = String(v ?? '').trim().slice(0, 600);
    if (cleanKey && cleanVal && !Object.prototype.hasOwnProperty.call(cleanedCustomFields, cleanKey)) {
      cleanedCustomFields[cleanKey] = cleanVal;
    }
  }

  // Commission & discount computation using the exact production function
  const commission = calculateDepositCommission({
    grossAmountUsd,
    feePercent: parseDecimal(methodRow?.fee_percent ?? 0),
    discountEnabled: Number(methodRow?.discount_enabled ?? 0),
    discountPercent: parseDecimal(methodRow?.discount_percent ?? 0),
  });

  const baseAudit = emptyAudit({
    currency: depositCurrency,
    rateUsed,
    localAmount,
    grossAmountUsd: commission.grossAmountUsd,
    feePercent: commission.feePercent,
    feeAmountUsd: commission.feeAmountUsd,
    netAmountUsd: commission.netAmountUsd,
    discountAppliedUsd: commission.discountAppliedUsd,
    totalCreditUsd: commission.totalCreditUsd,
  });

  if (commission.netAmountUsd <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'NET_AMOUNT_NON_POSITIVE',
      message: 'صافي المبلغ بعد احتساب العمولة يجب أن يكون أكبر من صفر',
      reasonText: 'صافي المبلغ بعد خصم العمولة يساوي صفراً أو أقل',
      isTest: dryRun,
      audit: baseAudit,
    };
  }

  const creds = resolveSamCredentials({
    methodRow,
    settings: getSettingsMap(),
    env: process.env as Record<string, string | undefined>,
  });
  const effectiveToken = creds.token || (dryRun ? 'SANDBOX_DRY_RUN_TOKEN' : '');
  const effectiveWalletId = creds.walletId || (dryRun ? `sandbox-${creds.provider}-wallet` : '');

  // Pre-check idempotency (prevents duplicate crediting of an already verified ref)
  if (findExistingVerifiedDeposit({ referenceCode, methodId, isTest: dryRun })) {
    recordSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: effectiveWalletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'duplicate',
      reasonCode: 'ALREADY_VERIFIED',
      reasonText: `رقم العملية ${referenceCode} مستخدم ومقفل مسبقاً في verified_deposit_transactions${dryRun ? ' [SANDBOX]' : ''}`,
    });
    return {
      ok: false,
      status: 409,
      code: 'ALREADY_VERIFIED',
      message: 'تم التحقق من رقم العملية هذا واستخدامه مسبقاً',
      reasonText: `منع التكرار (Idempotency): رقم العملية ${referenceCode} مقفل ومُعتمد مسبقاً`,
      isTest: dryRun,
      audit: baseAudit,
    };
  }

  if (!dryRun && (!effectiveToken || !effectiveWalletId)) {
    recordSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: creds.walletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'error',
      reasonCode: 'MISSING_CREDENTIALS',
      reasonText: !creds.token
        ? 'رمز Sam API Token غير مهيأ لهذه الوسيلة أو في الإعدادات'
        : 'معرف محفظة Sam API غير مهيأ لهذه الوسيلة',
    });
    return {
      ok: false,
      status: 400,
      code: 'MISSING_CREDENTIALS',
      message: PUBLIC_DEPOSIT_NOT_FOUND_AR,
      reasonText: 'بيانات ربط Sam API مفقودة في الوسيلة',
      isTest: false,
      audit: baseAudit,
    };
  }

  // Fetch incoming transactions:
  // - Live mode: real fetchSamIncomingTransactions
  // - Dry-run mode: simulated incoming transactions (zero outbound money transfer!)
  const fetcher: IncomingTxFetcher =
    params.incomingTransactionsFetcher ||
    (dryRun
      ? async () => (Array.isArray(params.sandboxTransactions) ? params.sandboxTransactions : [])
      : fetchSamIncomingTransactions);

  try {
    const txs = await fetcher({
      token: effectiveToken,
      provider: creds.provider,
      identifier: effectiveWalletId,
      direction: 'in',
    });

    const inspection = inspectSamTransactionMatch(txs, referenceCode, localAmount, depositCurrency);
    if (!inspection.matched) {
      recordSamVerifyDiagnostic({
        route: routeTag,
        provider: creds.provider,
        identifier: effectiveWalletId,
        methodId,
        transactionRef: referenceCode,
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'failed',
        reasonCode: inspection.reasonCode,
        reasonText: `${inspection.reasonText}${dryRun ? ' [SANDBOX]' : ''}`,
        txCount: inspection.txCount,
      });
      return {
        ok: false,
        status: 400,
        code: inspection.reasonCode,
        message: PUBLIC_DEPOSIT_NOT_FOUND_AR,
        reasonText: inspection.reasonText,
        isTest: dryRun,
        audit: baseAudit,
        inspection: {
          reasonCode: inspection.reasonCode,
          reasonText: inspection.reasonText,
          txCount: inspection.txCount,
        },
      };
    }

    const matched = inspection.matched;
    const finalTxId =
      normalizeSamTransactionRef(matched.id || matched.transactionRef || referenceCode) || referenceCode;

    if (findExistingVerifiedDeposit({ referenceCode, samTxId: finalTxId, methodId, isTest: dryRun })) {
      recordSamVerifyDiagnostic({
        route: routeTag,
        provider: creds.provider,
        identifier: effectiveWalletId,
        methodId,
        transactionRef: referenceCode,
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'duplicate',
        reasonCode: 'ALREADY_VERIFIED',
        reasonText: `الحوالة ${finalTxId} مستخدمة ومقفلة مسبقاً${dryRun ? ' [SANDBOX]' : ''}`,
        txCount: inspection.txCount,
      });
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_VERIFIED',
        message: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً',
        reasonText: `الحوالة ${finalTxId} مقفلة ومعتمدة مسبقاً`,
        isTest: dryRun,
        audit: baseAudit,
      };
    }

    const paymentMethodName = String(
      methodRow?.name_ar || methodRow?.name_en || (creds.provider === 'syriatel' ? 'سيرياتيل كاش' : 'شام كاش')
    )
      .trim()
      .slice(0, 120);
    const customFieldsJson = JSON.stringify(cleanedCustomFields);
    const proofUrl = String(params.proofUrl || '').trim();
    const noteText =
      String(params.note || '').trim().slice(0, 300) ||
      (dryRun ? 'محاكاة إيداع تلقائي تجريبي (Sandbox)' : 'تحقق تلقائي فوري من الحوالة');
    const totalCreditUsd = commission.totalCreditUsd;
    const dbMethodIdOrNull = methodId > 0 ? methodId : null;
    if (methodId > 0) {
      syncPaymentMethodToDepositMethod(methodId);
    }
    const samStatusValue = dryRun ? 'sandbox_paid' : 'paid';
    const isTestInt = dryRun ? 1 : 0;

    db.exec('BEGIN IMMEDIATE');
    if (findExistingVerifiedDeposit({ referenceCode, samTxId: finalTxId, methodId, isTest: dryRun })) {
      db.exec('ROLLBACK');
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_VERIFIED',
        message: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً',
        reasonText: 'الحوالة مستخدمة مسبقاً (قفل ذري)',
        isTest: dryRun,
        audit: baseAudit,
      };
    }

    const beforeInsideTx = readUserBalances(params.userId);

    const depRes = db
      .prepare(
        `INSERT INTO deposits (
          user_id, deposit_method_id, payment_method, amount_usd, fee_percent, fee_amount_usd,
          gross_amount_usd, deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status,
          reference_code, note, proof_url, custom_fields_json, discount_applied_usd, status, is_test, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, datetime('now'))`
      )
      .run(
        params.userId,
        dbMethodIdOrNull,
        paymentMethodName,
        commission.netAmountUsd,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.grossAmountUsd,
        depositCurrency,
        localAmount,
        rateUsed,
        finalTxId,
        samStatusValue,
        referenceCode,
        noteText,
        proofUrl,
        customFieldsJson,
        commission.discountAppliedUsd,
        isTestInt
      );
    const depositId = Number(depRes.lastInsertRowid);

    const txRes = db
      .prepare(
        `INSERT INTO wallet_transactions (
          user_id, type, amount_usd, fee_percent, fee_amount_usd, gross_amount_usd,
          deposit_currency, local_amount, exchange_rate_used, sam_tx_id, sam_status,
          payment_method, reference_code, status, note, deposit_id, proof_url,
          custom_fields_json, discount_applied_usd, is_test
        ) VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.userId,
        commission.netAmountUsd,
        commission.feePercent,
        commission.feeAmountUsd,
        commission.grossAmountUsd,
        depositCurrency,
        localAmount,
        rateUsed,
        finalTxId,
        samStatusValue,
        paymentMethodName,
        referenceCode,
        noteText,
        depositId,
        proofUrl,
        customFieldsJson,
        commission.discountAppliedUsd,
        isTestInt
      );
    const txId = Number(txRes.lastInsertRowid);
    db.prepare('UPDATE deposits SET wallet_tx_id = ? WHERE id = ?').run(txId, depositId);

    if (dryRun) {
      // Isolated sandbox balance update: real users.balance_usd is NEVER touched during dry-run tests!
      db.prepare(
        'UPDATE users SET sandbox_balance_usd = ROUND(COALESCE(sandbox_balance_usd, 0) + ?, 4) WHERE id = ?'
      ).run(totalCreditUsd, params.userId);
    } else {
      creditUserWalletWithDebtSettlement(params.userId, totalCreditUsd);
    }

    db.prepare(
      `INSERT INTO verified_deposit_transactions (
        transaction_ref, sam_tx_id, deposit_method_id, user_id, deposit_id,
        original_amount, currency, fee_percent, fee_amount_usd, net_amount_usd, status, is_test
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?)`
    ).run(
      referenceCode,
      finalTxId,
      methodId,
      params.userId,
      depositId,
      localAmount,
      depositCurrency,
      commission.feePercent,
      commission.feeAmountUsd,
      commission.netAmountUsd,
      isTestInt
    );

    db.prepare('INSERT INTO notifications (user_id, title, message, is_read, is_test) VALUES (?, ?, ?, 0, ?)').run(
      params.userId,
      dryRun ? '[محاكاة] تمت إضافة الرصيد التجريبي ✅' : 'تمت إضافة الرصيد بنجاح ✅',
      `${dryRun ? '[SANDBOX] ' : ''}تم تأكيد الحوالة (${referenceCode}) عبر ${paymentMethodName} وإضافة $${formatUsdAmountText(totalCreditUsd)} إلى ${dryRun ? 'الرصيد التجريبي المعزول' : 'رصيدك'} بنجاح${commission.feePercent > 0 ? ` (بعد خصم عمولة ${commission.feePercent}%)` : ''}.`,
      isTestInt
    );

    db.exec('COMMIT');

    const afterBalances = readUserBalances(params.userId);
    const finalAudit: AutoDepositAuditSnapshot = {
      balanceBefore: dryRun ? beforeInsideTx.sandboxBalanceUsd : beforeInsideTx.balanceUsd,
      balanceAfter: dryRun ? afterBalances.sandboxBalanceUsd : afterBalances.balanceUsd,
      realBalanceBefore: beforeInsideTx.balanceUsd,
      realBalanceAfter: afterBalances.balanceUsd,
      grossAmountUsd: commission.grossAmountUsd,
      localAmount,
      currency: depositCurrency,
      rateUsed,
      feePercent: commission.feePercent,
      feeAmountUsd: commission.feeAmountUsd,
      netAmountUsd: commission.netAmountUsd,
      discountAppliedUsd: commission.discountAppliedUsd,
      totalCreditUsd,
    };

    recordSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: effectiveWalletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'matched',
      reasonCode: dryRun ? 'SANDBOX_MATCHED' : 'MATCHED',
      reasonText: `${inspection.reasonText}${dryRun ? ' [SANDBOX]' : ''}`,
      txCount: inspection.txCount,
      netAmountUsd: totalCreditUsd,
    });

    const tx = db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(txId) as Record<string, unknown>;
    const deposit = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId) as Record<string, unknown>;
    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get(params.userId) as unknown as AuthUser;

    return {
      ok: true,
      status: 201,
      verified: true,
      code: dryRun ? 'SANDBOX_MATCHED' : 'MATCHED',
      message: PUBLIC_DEPOSIT_VERIFIED_AR,
      reasonText: inspection.reasonText,
      isTest: dryRun,
      deposit,
      transaction: tx,
      user: sanitizeUser(updatedUser),
      audit: finalAudit,
      inspection: {
        reasonCode: inspection.reasonCode,
        reasonText: inspection.reasonText,
        txCount: inspection.txCount,
      },
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    if (isSqliteUniqueConstraintErr(err)) {
      recordSamVerifyDiagnostic({
        route: routeTag,
        provider: creds.provider,
        identifier: effectiveWalletId,
        methodId,
        transactionRef: referenceCode,
        expectedAmount: localAmount,
        expectedCurrency: depositCurrency,
        outcome: 'duplicate',
        reasonCode: 'UNIQUE_CONSTRAINT',
        reasonText: `محاولة إعادة استخدام حوالة مقفلة مسبقاً (SQLite unique constraint)${dryRun ? ' [SANDBOX]' : ''}`,
      });
      return {
        ok: false,
        status: 409,
        code: 'UNIQUE_CONSTRAINT',
        message: 'تم التحقق من هذه الحوالة وإيداع قيمتها مسبقاً',
        reasonText: 'منع التكرار عبر قيد UNIQUE في قاعدة البيانات',
        isTest: dryRun,
        audit: baseAudit,
      };
    }
    const diag = toSamDiagnosticError(err);
    recordSamVerifyDiagnostic({
      route: routeTag,
      provider: creds.provider,
      identifier: effectiveWalletId,
      methodId,
      transactionRef: referenceCode,
      expectedAmount: localAmount,
      expectedCurrency: depositCurrency,
      outcome: 'error',
      reasonCode: diag.code,
      reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
      samStatus: diag.status,
      samCode: diag.code,
    });
    return {
      ok: false,
      status: 400,
      code: diag.code,
      message: PUBLIC_DEPOSIT_NOT_FOUND_AR,
      reasonText: diag.upstream_message ? `${diag.message} (${diag.upstream_message})` : diag.message,
      isTest: dryRun,
      audit: baseAudit,
    };
  }
}

export function buildSandboxPresetMethod(presetKey: 'syriatel' | 'shamcash'): Record<string, unknown> {
  if (presetKey === 'syriatel') {
    return {
      id: 0,
      name_ar: 'سيريتل كاش (محاكاة)',
      name_en: 'Syriatel Cash (Sandbox)',
      deposit_type: 'automatic',
      currency_code: 'SYP',
      min_amount_usd: 1,
      max_amount_usd: 50000,
      fee_percent: 2,
      discount_enabled: 0,
      discount_percent: 0,
      sam_provider: 'syriatel',
      sam_wallet_id: '0999000000',
      sam_verify_mode: 'transaction',
      required_fields_json: JSON.stringify([
        { key: 'sender_phone', label: 'رقم المرسل (سيريتل)', type: 'text', required: true },
      ]),
      is_active: 1,
    };
  }
  return {
    id: 0,
    name_ar: 'شام كاش (محاكاة)',
    name_en: 'Sham Cash (Sandbox)',
    deposit_type: 'automatic',
    currency_code: 'USD',
    min_amount_usd: 1,
    max_amount_usd: 50000,
    fee_percent: 1.5,
    discount_enabled: 0,
    discount_percent: 0,
    sam_provider: 'shamcash',
    sam_wallet_id: 'sham_sandbox_wallet_01',
    sam_verify_mode: 'transaction',
    required_fields_json: JSON.stringify([
      { key: 'sender_account', label: 'حساب/اسم المرسل (شام كاش)', type: 'text', required: true },
    ]),
    is_active: 1,
  };
}

export function resolveSandboxTargetMethod(params: {
  methodId?: number;
  providerPreset?: string;
}): Record<string, unknown> {
  const idNum = Number(params.methodId || 0);
  if (idNum > 0) {
    const row = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(idNum) as
      | Record<string, unknown>
      | undefined;
    if (row) return row;
  }
  const preset = String(params.providerPreset || '').trim().toLowerCase();
  if (preset === 'syriatel') return buildSandboxPresetMethod('syriatel');
  if (preset === 'shamcash') return buildSandboxPresetMethod('shamcash');

  // If neither specified, prefer an existing automatic method in DB, else Sham Cash sandbox preset
  const autoRow = db
    .prepare("SELECT * FROM payment_methods WHERE deposit_type = 'automatic' AND is_active = 1 ORDER BY id ASC LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  if (autoRow) return autoRow;

  return buildSandboxPresetMethod('shamcash');
}

function makeSandboxIncomingTx(params: {
  referenceCode: string;
  amount: number;
  currency: string;
  sender?: string;
  direction?: string;
  status?: string;
}): SamTransaction {
  const nowIso = new Date().toISOString();
  return {
    id: params.referenceCode,
    transactionRef: params.referenceCode,
    amount: params.amount,
    currency: params.currency,
    direction: params.direction ?? 'in',
    type: 'credit',
    counterparty: params.sender || 'sandbox-sender',
    description: 'Simulated incoming transfer (Dry-Run)',
    status: params.status ?? 'completed',
    createdAt: nowIso,
    occurredAt: nowIso,
    raw: {
      id: params.referenceCode,
      transactionRef: params.referenceCode,
      amount: params.amount,
      currency: params.currency,
      simulated: true,
    },
  };
}

function buildDefaultRequiredInputs(methodRow: Record<string, unknown>, senderOverride?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const defaultSender =
    senderOverride ||
    (String(methodRow.sam_provider || '').toLowerCase() === 'syriatel' ? '0933123456' : 'sham_sender_demo');
  try {
    const parsed = JSON.parse(String(methodRow.required_fields_json || '[]'));
    if (Array.isArray(parsed)) {
      for (const f of parsed) {
        const label = String(f.label || f.key || '').trim();
        if (label) {
          out[label] = defaultSender;
        }
      }
    }
  } catch {
    // ignore
  }
  if (Object.keys(out).length === 0) {
    out['حساب المرسل'] = defaultSender;
  }
  return out;
}

export async function simulateSingleAutoDeposit(params: {
  userId: number;
  methodId?: number;
  providerPreset?: string;
  referenceCode: string;
  localAmount?: number;
  usdAmount?: number;
  sender?: string;
  customFields?: Record<string, unknown>;
  outcomeMode?: 'match' | 'missing_ref' | 'amount_mismatch' | 'currency_mismatch' | 'outgoing_dir' | 'duplicate_only';
}): Promise<AutoDepositVerifyResult> {
  const methodRow = resolveSandboxTargetMethod({
    methodId: params.methodId,
    providerPreset: params.providerPreset,
  });
  // Ensure test works cleanly even if chosen method was configured as invoice-only or manual
  const effectiveMethod: Record<string, unknown> = {
    ...methodRow,
    sam_verify_mode: String(methodRow.sam_verify_mode || 'both') === 'invoice' ? 'both' : (methodRow.sam_verify_mode || 'both'),
  };

  const depCurrency = String(effectiveMethod.currency_code || 'USD').trim().toUpperCase() || 'USD';
  const rate = resolveCurrencyRateForDeposit(depCurrency);
  const localAmt =
    params.localAmount && params.localAmount > 0
      ? roundDecimal(params.localAmount, 4)
      : params.usdAmount && params.usdAmount > 0
        ? roundDecimal(params.usdAmount * rate, 4)
        : roundDecimal(10 * rate, 4);

  const outcomeMode = params.outcomeMode || 'match';
  let sandboxTxs: SamTransaction[] = [];
  if (outcomeMode === 'match' || outcomeMode === 'duplicate_only') {
    sandboxTxs = [
      makeSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: localAmt,
        currency: depCurrency,
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'amount_mismatch') {
    sandboxTxs = [
      makeSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: roundDecimal(localAmt * 0.5, 4),
        currency: depCurrency,
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'currency_mismatch') {
    const wrongCurr = depCurrency === 'EUR' ? 'GBP' : 'EUR';
    sandboxTxs = [
      makeSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: localAmt,
        currency: wrongCurr,
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'outgoing_dir') {
    sandboxTxs = [
      makeSandboxIncomingTx({
        referenceCode: params.referenceCode,
        amount: localAmt,
        currency: depCurrency,
        direction: 'out',
        sender: params.sender,
      }),
    ];
  } else if (outcomeMode === 'missing_ref') {
    sandboxTxs = [
      makeSandboxIncomingTx({
        referenceCode: `${params.referenceCode}-OTHER`,
        amount: localAmt,
        currency: depCurrency,
        sender: params.sender,
      }),
    ];
  }

  const mergedCustom =
    params.customFields && Object.keys(params.customFields).length > 0
      ? params.customFields
      : buildDefaultRequiredInputs(effectiveMethod, params.sender);

  return processAutoDepositTransactionVerification({
    userId: params.userId,
    methodRow: effectiveMethod,
    referenceCodeRaw: params.referenceCode,
    localAmountInput: localAmt,
    currencyCodeInput: depCurrency,
    customFields: mergedCustom,
    note: `محاكاة يدوية (${outcomeMode})`,
    routeTag: 'POST /api/admin/auto-deposit-sandbox/simulate',
    dryRun: true,
    sandboxTransactions: sandboxTxs,
  });
}

/**
 * Automated 4-Scenario Verification Suite:
 * 1. New Valid Deposit (credit + commission + is_test tagging + real balance isolation)
 * 2. Idempotency / Duplicate Reference Check (must reject 409 & zero balance delta)
 * 3. Commission Calculation Precision (integers, decimals, explicit fee %, min/max boundaries)
 * 4. Missing / Invalid / Currency-Mismatched / Outgoing Transfer Rejection (zero balance delta)
 */
export async function runAutoDepositTestSuite(params: {
  triggeredByUserId: number;
  targetUserId: number;
  methodId?: number;
  providerPreset?: string;
}): Promise<SandboxSuiteReport> {
  const startedAt = Date.now();
  const baseMethod = resolveSandboxTargetMethod({
    methodId: params.methodId,
    providerPreset: params.providerPreset,
  });
  const effectiveMethod: Record<string, unknown> = {
    ...baseMethod,
    is_active: 1,
    sam_verify_mode:
      String(baseMethod.sam_verify_mode || 'both').toLowerCase() === 'invoice'
        ? 'both'
        : baseMethod.sam_verify_mode || 'both',
  };

  const targetUser = db.prepare('SELECT id, username FROM users WHERE id = ?').get(params.targetUserId) as
    | { id: number; username: string }
    | undefined;
  if (!targetUser) {
    throw new Error('المستخدم المستهدف للاختبار غير موجود');
  }

  const depCurrency = String(effectiveMethod.currency_code || 'USD').trim().toUpperCase() || 'USD';
  const rate = resolveCurrencyRateForDeposit(depCurrency);
  const samProvider = String(effectiveMethod.sam_provider || params.providerPreset || 'shamcash').toLowerCase();
  const provTag = samProvider === 'syriatel' ? 'SYR' : 'SHAM';
  const runSeed = `${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const senderDefault = samProvider === 'syriatel' ? '0933887766' : 'sham_acc_demo_99';
  const requiredInputs = buildDefaultRequiredInputs(effectiveMethod, senderDefault);

  const steps: SandboxSuiteStepResult[] = [];

  // -------------------- SCENARIO 1: Successful New Deposit --------------------
  const s1Start = Date.now();
  const s1Ref = `SIM-${provTag}-OK-${runSeed}`;
  const minAllowedUsd = Math.max(1, Number(effectiveMethod.min_amount_usd || 1));
  const s1TargetUsd = Math.max(minAllowedUsd, 25);
  const s1LocalAmount = roundDecimal(s1TargetUsd * rate, 4);
  const s1ExpectedCommission = calculateDepositCommission({
    grossAmountUsd: roundDecimal(s1LocalAmount / rate, 4),
    feePercent: parseDecimal(effectiveMethod.fee_percent ?? 0),
    discountEnabled: Number(effectiveMethod.discount_enabled ?? 0),
    discountPercent: parseDecimal(effectiveMethod.discount_percent ?? 0),
  });

  const s1Res = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s1Ref,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #1: إيداع جديد ناجح',
    routeTag: 'SANDBOX-SUITE #1',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({
        referenceCode: s1Ref,
        amount: s1LocalAmount,
        currency: depCurrency,
        sender: senderDefault,
      }),
    ],
  });

  const s1DepositId = Number((s1Res.deposit as { id?: number } | null)?.id || 0);
  const s1DbTagged =
    s1DepositId > 0
      ? Boolean(
          db
            .prepare('SELECT id FROM deposits WHERE id = ? AND is_test = 1')
            .get(s1DepositId)
        )
      : false;
  const s1ExpectedDelta = s1ExpectedCommission.totalCreditUsd;
  const s1ActualDelta = roundDecimal(s1Res.audit.balanceAfter - s1Res.audit.balanceBefore, 4);
  const s1Assertions = [
    {
      label: 'قبول العملية وتأكيدها عبر خط الإيداع الفعلي',
      passed: s1Res.ok === true && s1Res.verified === true,
      expected: 'ok=true, verified=true',
      actual: `ok=${s1Res.ok}, code=${s1Res.code}`,
    },
    {
      label: 'إضافة الصافي الصحيح إلى الرصيد التجريبي المعزول',
      passed: Math.abs(s1ActualDelta - s1ExpectedDelta) <= 0.0005,
      expected: `+$${s1ExpectedDelta}`,
      actual: `+$${s1ActualDelta}`,
    },
    {
      label: 'بقاء الرصيد الحقيقي للمستخدم دون أي تغيير',
      passed: s1Res.audit.realBalanceAfter === s1Res.audit.realBalanceBefore,
      expected: `$${s1Res.audit.realBalanceBefore}`,
      actual: `$${s1Res.audit.realBalanceAfter}`,
    },
    {
      label: 'تسجيل العملية بوسم الاختبار (is_test = 1)',
      passed: s1DbTagged,
      expected: 'is_test=1',
      actual: s1DbTagged ? 'is_test=1' : 'missing/0',
    },
  ];
  steps.push({
    id: 'scenario_1_new_deposit',
    name_ar: '1. إيداع تلقائي ناجح جديد',
    name_en: '1. Successful New Auto-Deposit',
    passed: s1Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s1Start,
    inputs: {
      method: effectiveMethod.name_ar,
      provider: samProvider,
      reference_code: s1Ref,
      local_amount: s1LocalAmount,
      currency: depCurrency,
      sender: senderDefault,
    },
    audit: s1Res.audit,
    reason: s1Assertions.every((a) => a.passed)
      ? 'تمت مطابقة العملية وحساب العمولة وتحديث الرصيد المعزول وتسجيلها كعملية اختبار بنجاح.'
      : s1Res.reasonText || s1Res.message,
    assertions: s1Assertions,
  });

  // -------------------- SCENARIO 2: Duplicate / Idempotency Check --------------------
  const s2Start = Date.now();
  const s2Res = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s1Ref, // exact same reference from Scenario 1!
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #2: تكرار نفس المرجع',
    routeTag: 'SANDBOX-SUITE #2',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({
        referenceCode: s1Ref,
        amount: s1LocalAmount,
        currency: depCurrency,
        sender: senderDefault,
      }),
    ],
  });

  const s2Assertions = [
    {
      label: 'رفض المرجع المكرر بحالة 409 (Idempotency)',
      passed: s2Res.ok === false && s2Res.status === 409 && s2Res.code === 'ALREADY_VERIFIED',
      expected: 'status=409, code=ALREADY_VERIFIED',
      actual: `status=${s2Res.status}, code=${s2Res.code}`,
    },
    {
      label: 'عدم إضافة أي رصيد مكرر عند إعادة الإرسال',
      passed: s2Res.audit.balanceAfter === s2Res.audit.balanceBefore,
      expected: `delta=$0`,
      actual: `delta=$${roundDecimal(s2Res.audit.balanceAfter - s2Res.audit.balanceBefore, 4)}`,
    },
  ];
  steps.push({
    id: 'scenario_2_duplicate_idempotency',
    name_ar: '2. منع تكرار الإيداع (Idempotency)',
    name_en: '2. Duplicate Prevention (Idempotency)',
    passed: s2Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s2Start,
    inputs: {
      method: effectiveMethod.name_ar,
      reference_code: s1Ref,
      local_amount: s1LocalAmount,
      currency: depCurrency,
      replayed: true,
    },
    audit: s2Res.audit,
    reason: s2Assertions.every((a) => a.passed)
      ? `تم رفض تكرار المرجع (${s1Ref}) فوراً ومنع أي إضافة مزدوجة للرصيد.`
      : `فشل التحقق من منع التكرار: ${s2Res.message}`,
    assertions: s2Assertions,
  });

  // -------------------- SCENARIO 3: Commission & Boundary Precision --------------------
  const s3Start = Date.now();
  const s3IntUsd = Math.max(minAllowedUsd, 50);
  const s3DecUsd = Math.max(minAllowedUsd, 17.35);
  const s3IntLocal = roundDecimal(s3IntUsd * rate, 4);
  const s3DecLocal = roundDecimal(s3DecUsd * rate, 4);

  const s3RefInt = `SIM-${provTag}-INT-${runSeed}`;
  const s3ResInt = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s3RefInt,
    localAmountInput: s3IntLocal,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #3A: مبلغ صحيح',
    routeTag: 'SANDBOX-SUITE #3A',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({ referenceCode: s3RefInt, amount: s3IntLocal, currency: depCurrency }),
    ],
  });

  const s3RefDec = `SIM-${provTag}-DEC-${runSeed}`;
  const s3ResDec = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s3RefDec,
    localAmountInput: s3DecLocal,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #3B: مبلغ عشري',
    routeTag: 'SANDBOX-SUITE #3B',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({ referenceCode: s3RefDec, amount: s3DecLocal, currency: depCurrency }),
    ],
  });

  // Explicit non-zero fee precision check (3.5%) even if chosen DB method has 0% fee
  const methodFeePct = parseDecimal(effectiveMethod.fee_percent ?? 0);
  const explicitFeeMethod: Record<string, unknown> = {
    ...effectiveMethod,
    fee_percent: methodFeePct > 0 ? methodFeePct : 3.5,
  };
  const s3RefFee = `SIM-${provTag}-FEE-${runSeed}`;
  const s3FeeTestUsd = Math.max(minAllowedUsd, 40.5);
  const s3FeeTestLocal = roundDecimal(s3FeeTestUsd * rate, 4);
  const s3ResFee = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: explicitFeeMethod,
    referenceCodeRaw: s3RefFee,
    localAmountInput: s3FeeTestLocal,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    note: 'اختبار آلي #3C: خصم العمولة الفعلي',
    routeTag: 'SANDBOX-SUITE #3C',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({ referenceCode: s3RefFee, amount: s3FeeTestLocal, currency: depCurrency }),
    ],
  });
  const expectedFeeMath = calculateDepositCommission({
    grossAmountUsd: roundDecimal(s3FeeTestLocal / rate, 4),
    feePercent: Number(explicitFeeMethod.fee_percent),
    discountEnabled: Number(explicitFeeMethod.discount_enabled ?? 0),
    discountPercent: parseDecimal(explicitFeeMethod.discount_percent ?? 0),
  });

  // Below-min boundary test
  const belowMinUsd = Math.max(0.01, roundDecimal(minAllowedUsd * 0.5, 4));
  const belowMinLocal = roundDecimal(belowMinUsd * rate, 4);
  const s3BelowMinRes =
    minAllowedUsd > 0.02
      ? await processAutoDepositTransactionVerification({
          userId: targetUser.id,
          methodRow: effectiveMethod,
          referenceCodeRaw: `SIM-${provTag}-LOW-${runSeed}`,
          localAmountInput: belowMinLocal,
          currencyCodeInput: depCurrency,
          customFields: requiredInputs,
          note: 'اختبار آلي #3D: أقل من الحد الأدنى',
          routeTag: 'SANDBOX-SUITE #3D',
          dryRun: true,
          sandboxTransactions: [
            makeSandboxIncomingTx({
              referenceCode: `SIM-${provTag}-LOW-${runSeed}`,
              amount: belowMinLocal,
              currency: depCurrency,
            }),
          ],
        })
      : { ok: false, status: 400, code: 'AMOUNT_OUT_OF_RANGE', audit: s3ResFee.audit };

  const intExpected = calculateDepositCommission({
    grossAmountUsd: roundDecimal(s3IntLocal / rate, 4),
    feePercent: methodFeePct,
    discountEnabled: Number(effectiveMethod.discount_enabled ?? 0),
    discountPercent: parseDecimal(effectiveMethod.discount_percent ?? 0),
  });
  const decExpected = calculateDepositCommission({
    grossAmountUsd: roundDecimal(s3DecLocal / rate, 4),
    feePercent: methodFeePct,
    discountEnabled: Number(effectiveMethod.discount_enabled ?? 0),
    discountPercent: parseDecimal(effectiveMethod.discount_percent ?? 0),
  });

  const s3Assertions = [
    {
      label: `مبلغ صحيح ($${s3IntUsd}): دقة الصافي المضاف`,
      passed:
        s3ResInt.ok &&
        Math.abs((s3ResInt.audit.balanceAfter - s3ResInt.audit.balanceBefore) - intExpected.totalCreditUsd) <= 0.0005,
      expected: `+$${intExpected.totalCreditUsd}`,
      actual: `+$${roundDecimal(s3ResInt.audit.balanceAfter - s3ResInt.audit.balanceBefore, 4)}`,
    },
    {
      label: `مبلغ عشري ($${s3DecUsd}): دقة التحويل والعمولة`,
      passed:
        s3ResDec.ok &&
        Math.abs((s3ResDec.audit.balanceAfter - s3ResDec.audit.balanceBefore) - decExpected.totalCreditUsd) <= 0.0005,
      expected: `+$${decExpected.totalCreditUsd}`,
      actual: `+$${roundDecimal(s3ResDec.audit.balanceAfter - s3ResDec.audit.balanceBefore, 4)}`,
    },
    {
      label: `اختبار نسبة العمولة (${explicitFeeMethod.fee_percent}%): دقة الخصم والصافي`,
      passed:
        s3ResFee.ok &&
        Math.abs(s3ResFee.audit.feeAmountUsd - expectedFeeMath.feeAmountUsd) <= 0.0005 &&
        Math.abs((s3ResFee.audit.balanceAfter - s3ResFee.audit.balanceBefore) - expectedFeeMath.totalCreditUsd) <= 0.0005,
      expected: `fee=-$${expectedFeeMath.feeAmountUsd}, net=+$${expectedFeeMath.totalCreditUsd}`,
      actual: `fee=-$${s3ResFee.audit.feeAmountUsd}, net=+$${roundDecimal(s3ResFee.audit.balanceAfter - s3ResFee.audit.balanceBefore, 4)}`,
    },
    {
      label: `رفض المبلغ الأقل من الحد الأدنى ($${minAllowedUsd}) دون تعديل الرصيد`,
      passed:
        !s3BelowMinRes.ok &&
        s3BelowMinRes.code === 'AMOUNT_OUT_OF_RANGE' &&
        s3BelowMinRes.audit.balanceAfter === s3BelowMinRes.audit.balanceBefore,
      expected: 'code=AMOUNT_OUT_OF_RANGE, delta=$0',
      actual: `code=${s3BelowMinRes.code}, delta=$${roundDecimal(s3BelowMinRes.audit.balanceAfter - s3BelowMinRes.audit.balanceBefore, 4)}`,
    },
  ];
  const s3TotalAdded = roundDecimal(
    (s3ResInt.audit.balanceAfter - s3ResInt.audit.balanceBefore) +
      (s3ResDec.audit.balanceAfter - s3ResDec.audit.balanceBefore) +
      (s3ResFee.audit.balanceAfter - s3ResFee.audit.balanceBefore),
    4
  );
  const s3TotalFee = roundDecimal(
    s3ResInt.audit.feeAmountUsd + s3ResDec.audit.feeAmountUsd + s3ResFee.audit.feeAmountUsd,
    4
  );
  const s3TotalGross = roundDecimal(
    s3ResInt.audit.grossAmountUsd + s3ResDec.audit.grossAmountUsd + s3ResFee.audit.grossAmountUsd,
    4
  );
  steps.push({
    id: 'scenario_3_commission_precision',
    name_ar: '3. دقة حساب العمولة والحدود المالية',
    name_en: '3. Commission & Boundary Precision',
    passed: s3Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s3Start,
    inputs: {
      integer_usd: s3IntUsd,
      decimal_usd: s3DecUsd,
      fee_test_usd: s3FeeTestUsd,
      tested_fee_percent: Number(explicitFeeMethod.fee_percent),
      min_amount_usd: minAllowedUsd,
      currency: depCurrency,
    },
    audit: {
      balanceBefore: s3ResInt.audit.balanceBefore,
      balanceAfter: s3ResFee.audit.balanceAfter,
      realBalanceBefore: s3ResInt.audit.realBalanceBefore,
      realBalanceAfter: s3ResFee.audit.realBalanceAfter,
      grossAmountUsd: s3TotalGross,
      localAmount: roundDecimal(s3IntLocal + s3DecLocal + s3FeeTestLocal, 4),
      currency: depCurrency,
      rateUsed: rate,
      feePercent: Number(explicitFeeMethod.fee_percent),
      feeAmountUsd: s3TotalFee,
      netAmountUsd: s3TotalAdded,
      discountAppliedUsd: roundDecimal(
        s3ResInt.audit.discountAppliedUsd + s3ResDec.audit.discountAppliedUsd + s3ResFee.audit.discountAppliedUsd,
        4
      ),
      totalCreditUsd: s3TotalAdded,
    },
    reason: s3Assertions.every((a) => a.passed)
      ? 'تطابقت جميع حسابات العمولة والمبالغ العشرية والحدود الدنيا بدقة كاملة.'
      : 'وجد عدم تطابق في أحد اختبارات العمولة أو الحدود.',
    assertions: s3Assertions,
  });

  // -------------------- SCENARIO 4: Invalid / Missing / Mismatched Payload --------------------
  const s4Start = Date.now();
  const s4MissingRef = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: '',
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4A',
    dryRun: true,
    sandboxTransactions: [],
  });

  const s4NotFoundRef = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: `SIM-MISSING-${runSeed}`,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4B',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({
        referenceCode: `SIM-DIFFERENT-${runSeed}`,
        amount: s1LocalAmount,
        currency: depCurrency,
      }),
    ],
  });

  const wrongCurr = depCurrency === 'EUR' ? 'GBP' : 'EUR';
  const s4WrongCurrencyRef = `SIM-${provTag}-CURR-${runSeed}`;
  const s4WrongCurr = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s4WrongCurrencyRef,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4C',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({
        referenceCode: s4WrongCurrencyRef,
        amount: s1LocalAmount,
        currency: wrongCurr,
      }),
    ],
  });

  const s4OutgoingRef = `SIM-${provTag}-OUT-${runSeed}`;
  const s4Outgoing = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: effectiveMethod,
    referenceCodeRaw: s4OutgoingRef,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: requiredInputs,
    routeTag: 'SANDBOX-SUITE #4D',
    dryRun: true,
    sandboxTransactions: [
      makeSandboxIncomingTx({
        referenceCode: s4OutgoingRef,
        amount: s1LocalAmount,
        currency: depCurrency,
        direction: 'out',
      }),
    ],
  });

  const s4MissingFieldMethod: Record<string, unknown> = {
    ...effectiveMethod,
    required_fields_json: JSON.stringify([{ key: 'sender_phone', label: 'رقم المرسل', required: true }]),
  };
  const s4MissingField = await processAutoDepositTransactionVerification({
    userId: targetUser.id,
    methodRow: s4MissingFieldMethod,
    referenceCodeRaw: `SIM-${provTag}-NOFLD-${runSeed}`,
    localAmountInput: s1LocalAmount,
    currencyCodeInput: depCurrency,
    customFields: {}, // intentionally blank required field
    routeTag: 'SANDBOX-SUITE #4E',
    dryRun: true,
    sandboxTransactions: [],
  });

  const s4Assertions = [
    {
      label: 'رفض المرجع الفارغ بأمان',
      passed: !s4MissingRef.ok && s4MissingRef.code === 'MISSING_REFERENCE',
      expected: 'MISSING_REFERENCE',
      actual: s4MissingRef.code,
    },
    {
      label: 'رفض المرجع غير المطابق (TX_REF_NOT_FOUND)',
      passed: !s4NotFoundRef.ok && s4NotFoundRef.code === 'TX_REF_NOT_FOUND',
      expected: 'TX_REF_NOT_FOUND',
      actual: s4NotFoundRef.code,
    },
    {
      label: `رفض العملة المخالفة (${wrongCurr} بدلاً من ${depCurrency})`,
      passed: !s4WrongCurr.ok && s4WrongCurr.code === 'CURRENCY_MISMATCH',
      expected: 'CURRENCY_MISMATCH',
      actual: s4WrongCurr.code,
    },
    {
      label: 'رفض الحوالات الصادرة (direction=out)',
      passed: !s4Outgoing.ok && s4Outgoing.code === 'DIRECTION_NOT_INCOMING',
      expected: 'DIRECTION_NOT_INCOMING',
      actual: s4Outgoing.code,
    },
    {
      label: 'رفض نقص الحقول المطلوبة (رقم/حساب المرسل)',
      passed: !s4MissingField.ok && s4MissingField.code === 'MISSING_REQUIRED_FIELD',
      expected: 'MISSING_REQUIRED_FIELD',
      actual: s4MissingField.code,
    },
    {
      label: 'عدم تعديل أي رصيد خلال جميع حالات الرفض',
      passed:
        s4MissingRef.audit.balanceAfter === s4MissingRef.audit.balanceBefore &&
        s4NotFoundRef.audit.balanceAfter === s4NotFoundRef.audit.balanceBefore &&
        s4WrongCurr.audit.balanceAfter === s4WrongCurr.audit.balanceBefore &&
        s4Outgoing.audit.balanceAfter === s4Outgoing.audit.balanceBefore &&
        s4MissingField.audit.balanceAfter === s4MissingField.audit.balanceBefore,
      expected: 'delta=$0 across all 5 cases',
      actual: `final=$${s4MissingField.audit.balanceAfter}`,
    },
  ];

  steps.push({
    id: 'scenario_4_invalid_and_mismatch',
    name_ar: '4. رفض البيانات الناقصة والعملات/المراجع غير المطابقة',
    name_en: '4. Invalid Payload & Currency/Ref Mismatch Rejection',
    passed: s4Assertions.every((a) => a.passed),
    duration_ms: Date.now() - s4Start,
    inputs: {
      missing_ref: '(empty)',
      mismatched_ref: `SIM-MISSING-${runSeed}`,
      wrong_currency: wrongCurr,
      direction: 'out',
      missing_required_field: 'رقم المرسل',
    },
    audit: s4MissingField.audit,
    reason: s4Assertions.every((a) => a.passed)
      ? 'تم رفض جميع الحالات غير الصالحة والمخالفة بأمان تام دون المساس بأي رصيد.'
      : 'فشل أحد اختبارات الرفض الآمن.',
    assertions: s4Assertions,
  });

  const passedCount = steps.filter((s) => s.passed).length;
  const failedCount = steps.length - passedCount;
  const overallStatus = failedCount === 0 ? 'passed' : 'failed';
  const durationMs = Date.now() - startedAt;
  const createdAt = new Date().toISOString();

  const reportBase = {
    provider: samProvider,
    method_id: Number(effectiveMethod.id || 0) || null,
    method_name: String(effectiveMethod.name_ar || effectiveMethod.name_en || samProvider),
    target_user_id: targetUser.id,
    target_username: targetUser.username,
    overall_status: overallStatus as 'passed' | 'failed',
    passed_count: passedCount,
    failed_count: failedCount,
    duration_ms: durationMs,
    created_at: createdAt,
    steps,
  };

  const ins = db
    .prepare(
      `INSERT INTO auto_deposit_test_runs (
        triggered_by_user_id, method_id, method_name, provider, mode,
        overall_status, passed_count, failed_count, duration_ms, report_json
      ) VALUES (?, ?, ?, ?, 'suite', ?, ?, ?, ?, ?)`
    )
    .run(
      params.triggeredByUserId || null,
      reportBase.method_id,
      reportBase.method_name,
      reportBase.provider,
      reportBase.overall_status,
      reportBase.passed_count,
      reportBase.failed_count,
      reportBase.duration_ms,
      JSON.stringify(reportBase)
    );

  return {
    run_id: Number(ins.lastInsertRowid),
    ...reportBase,
  };
}

export function getAutoDepositSandboxStats() {
  const depositsCount = (
    db.prepare('SELECT COUNT(*) as c FROM deposits WHERE COALESCE(is_test, 0) = 1').get() as { c: number }
  ).c;
  const txCount = (
    db.prepare('SELECT COUNT(*) as c FROM wallet_transactions WHERE COALESCE(is_test, 0) = 1').get() as { c: number }
  ).c;
  const locksCount = (
    db.prepare('SELECT COUNT(*) as c FROM verified_deposit_transactions WHERE COALESCE(is_test, 0) = 1').get() as {
      c: number;
    }
  ).c;
  const totalSandboxBalance = (
    db.prepare('SELECT COALESCE(SUM(COALESCE(sandbox_balance_usd, 0)), 0) as total FROM users').get() as {
      total: number;
    }
  ).total;
  const runsCount = (
    db.prepare('SELECT COUNT(*) as c FROM auto_deposit_test_runs').get() as { c: number }
  ).c;

  return {
    test_deposits_count: depositsCount,
    test_wallet_tx_count: txCount,
    test_locks_count: locksCount,
    total_sandbox_balance_usd: roundDecimal(Number(totalSandboxBalance || 0), 4),
    test_runs_count: runsCount,
  };
}

export function listAutoDepositTestRuns(limit = 10): SandboxSuiteReport[] {
  const rows = db
    .prepare('SELECT id, report_json, created_at FROM auto_deposit_test_runs ORDER BY id DESC LIMIT ?')
    .all(Math.max(1, Math.min(50, limit))) as Array<{ id: number; report_json: string; created_at: string }>;

  return rows
    .map((r) => {
      try {
        const parsed = JSON.parse(r.report_json) as Omit<SandboxSuiteReport, 'run_id'>;
        return {
          run_id: r.id,
          ...parsed,
          created_at: parsed.created_at || r.created_at,
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is SandboxSuiteReport => Boolean(x));
}

export function cleanupAutoDepositSandboxData(options?: { clearRuns?: boolean }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const delLocks = db.prepare('DELETE FROM verified_deposit_transactions WHERE COALESCE(is_test, 0) = 1').run();
    const delWalletTx = db.prepare('DELETE FROM wallet_transactions WHERE COALESCE(is_test, 0) = 1').run();
    const delDeposits = db.prepare('DELETE FROM deposits WHERE COALESCE(is_test, 0) = 1').run();
    const delNotifications = db.prepare('DELETE FROM notifications WHERE COALESCE(is_test, 0) = 1').run();
    const resetUsers = db
      .prepare('UPDATE users SET sandbox_balance_usd = 0 WHERE COALESCE(sandbox_balance_usd, 0) != 0')
      .run();
    let delRunsChanges = 0;
    if (options?.clearRuns) {
      const delRuns = db.prepare('DELETE FROM auto_deposit_test_runs').run();
      delRunsChanges = Number(delRuns.changes || 0);
    }
    db.exec('COMMIT');
    return {
      ok: true,
      deleted_locks: Number(delLocks.changes || 0),
      deleted_wallet_transactions: Number(delWalletTx.changes || 0),
      deleted_deposits: Number(delDeposits.changes || 0),
      deleted_notifications: Number(delNotifications.changes || 0),
      reset_users_count: Number(resetUsers.changes || 0),
      deleted_test_runs: delRunsChanges,
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}
