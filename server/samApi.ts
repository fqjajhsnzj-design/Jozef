export const SAM_API_BASE = 'https://www.sam-api.pro/api';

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
  status: string;
  createdAt: string;
  raw: Record<string, unknown>;
}

export function sanitizeDepositMethodForClient(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: _secret, ...rest } = row;
  return {
    ...rest,
    has_sam_token: Boolean(String(_secret || '').trim()),
  };
}

export function sanitizeDepositMethodForAdmin(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { sam_api_token: rawToken, ...rest } = row;
  return {
    ...rest,
    sam_api_token: '',
    has_sam_token: Boolean(String(rawToken || '').trim()),
  };
}

export function mapSamApiError(code: unknown, status: number, fallback = ''): string {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'INVALID_API_KEY' || status === 401) {
    return 'رمز Sam API Token غير صالح أو منتهي الصلاحية';
  }
  if (c === 'WALLET_SESSION_EXPIRED') {
    return 'انتهت جلسة المحفظة في Sam API، يرجى إعادة ربط المحفظة داخل لوحة Sam API';
  }
  if (c === 'INVALID_IDENTIFIER') {
    return 'معرف المحفظة أو رقم الهاتف/الكود غير صالح لدى Sam API';
  }
  if (c === 'VALIDATION_ERROR' || status === 400) {
    return fallback || 'بيانات الطلب إلى Sam API غير صالحة';
  }
  if (c === 'NOT_FOUND' || status === 404) {
    return 'الفاتورة أو المحفظة غير موجودة في Sam API';
  }
  if (c === 'EXPIRED' || status === 410) {
    return 'انتهت صلاحية فاتورة الدفع لدى Sam API';
  }
  if (c === 'WALLET_UPSTREAM_ERROR' || c === 'PROVIDER_ERROR' || status === 502 || status >= 500) {
    return 'تعذر الاتصال بمزود المحفظة (Sam API) مؤقتاً، يرجى المحاولة بعد قليل';
  }
  return fallback || `خطأ من Sam API (HTTP ${status})`;
}

export function extractSamWalletIdentifier(w: Record<string, unknown>): string {
  const provider = String(w.provider || w.method || '').trim().toLowerCase();
  if (provider === 'shamcash') {
    return String(w.walletAddress || w.accountNumber || w.identifier || w.address || '').trim();
  }
  if (provider === 'syriatel') {
    return String(w.phone || w.cashCode || w.identifier || w.number || '').trim();
  }
  return String(
    w.walletAddress || w.accountNumber || w.phone || w.cashCode || w.identifier || w.id || ''
  ).trim();
}

export async function fetchSamWallets(apiToken: string): Promise<SamWallet[]> {
  const token = String(apiToken || '').trim();
  if (!token) {
    throw new Error('يرجى إدخال رمز Sam API Token أولاً');
  }
  const res = await fetch(`${SAM_API_BASE}/v1/wallets`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok) {
    const obj = payload && !Array.isArray(payload) ? payload : {};
    throw new Error(mapSamApiError(obj.code ?? obj.errorCode, res.status, String(obj.message || obj.error || '')));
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
          w.providerDisplayName || (provider === 'shamcash' ? 'شام كاش (ShamCash)' : provider === 'syriatel' ? 'سيرياتيل كاش (Syriatel)' : provider)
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

export async function createSamInvoice(params: {
  token: string;
  method: string;
  identifier: string;
  amount: number;
  currency: string;
  webhookUrl: string;
}): Promise<{ invoiceId: string; payUrl: string; status: string; raw: Record<string, unknown> }> {
  const res = await fetch(`${SAM_API_BASE}/v1/invoices`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      method: params.method,
      identifier: params.identifier,
      amount: params.amount,
      currency: params.currency,
      webhookUrl: params.webhookUrl,
    }),
    signal: AbortSignal.timeout(10000),
  });

  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw new Error(
      mapSamApiError(payload?.code ?? payload?.errorCode, res.status, String(payload?.message || payload?.error || ''))
    );
  }
  const node = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const invoiceId = String(node.invoiceId ?? node.id ?? payload.invoiceId ?? '').trim();
  const payUrl = String(node.payUrl ?? node.pay_url ?? node.url ?? payload.payUrl ?? '').trim();
  const status = String(node.status ?? payload.status ?? 'pending').trim().toLowerCase();
  if (!invoiceId && !payUrl) {
    throw new Error('استجابة Sam API لم تتضمن معرف الفاتورة أو رابط الدفع');
  }
  return { invoiceId, payUrl, status, raw: node };
}

export async function verifySamInvoice(params: {
  token?: string;
  invoiceId: string;
  transactionRef: string;
}): Promise<{ paid: boolean; status: string; amount: number; currency: string; transactionRef: string; raw: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (params.token) {
    headers.Authorization = `Bearer ${params.token}`;
  }
  const res = await fetch(`${SAM_API_BASE}/pay/${encodeURIComponent(params.invoiceId)}/verify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ transactionRef: params.transactionRef }),
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !payload) {
    throw new Error(
      mapSamApiError(payload?.code ?? payload?.errorCode, res.status, String(payload?.message || payload?.error || ''))
    );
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
    amount: Number(node.paidAmount ?? node.amount ?? payload.amount ?? 0) || 0,
    currency: String(node.currency ?? payload.currency ?? '').trim().toUpperCase(),
    transactionRef: String(node.transactionRef ?? node.txId ?? params.transactionRef).trim(),
    raw: node,
  };
}

export async function fetchSamIncomingTransactions(params: {
  token: string;
  provider: string;
  identifier: string;
}): Promise<SamTransaction[]> {
  const provNorm = params.provider.trim().toLowerCase() === 'syriatel' ? 'syriatel' : 'shamcash';
  const url = `${SAM_API_BASE}/v1/wallets/${provNorm}/${encodeURIComponent(params.identifier)}/transactions?direction=in`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${params.token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
  if (!res.ok) {
    const obj = payload && !Array.isArray(payload) ? payload : {};
    throw new Error(mapSamApiError(obj.code ?? obj.errorCode, res.status, String(obj.message || obj.error || '')));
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
    .map((t) => ({
      id: String(t.id ?? t.txId ?? t.transactionId ?? '').trim(),
      transactionRef: String(
        t.transactionRef ?? t.reference ?? t.ref ?? t.txRef ?? t.id ?? t.txId ?? ''
      ).trim(),
      amount: Number(t.amount ?? t.paidAmount ?? t.value ?? 0) || 0,
      currency: String(t.currency ?? '').trim().toUpperCase(),
      direction: String(t.direction ?? t.type ?? 'in').trim().toLowerCase(),
      status: String(t.status ?? 'completed').trim().toLowerCase(),
      createdAt: String(t.createdAt ?? t.created_at ?? t.date ?? '').trim(),
      raw: t,
    }));
}

export function findMatchingSamTransaction(
  txs: SamTransaction[],
  referenceCode: string,
  expectedAmount: number,
  expectedCurrency: string
): SamTransaction | null {
  const targetRef = String(referenceCode || '').trim().toLowerCase();
  if (!targetRef) return null;
  const expCurr = String(expectedCurrency || '').trim().toUpperCase();

  for (const tx of txs) {
    const candidates = [
      tx.id,
      tx.transactionRef,
      String(tx.raw.txId || ''),
      String(tx.raw.reference_code || ''),
      String(tx.raw.ref || ''),
    ]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    if (!candidates.includes(targetRef)) continue;
    if (tx.direction && tx.direction !== 'in' && tx.direction !== 'incoming' && tx.direction !== 'credit') {
      continue;
    }
    if (['failed', 'rejected', 'cancelled', 'canceled', 'expired'].includes(tx.status)) {
      continue;
    }
    if (expCurr && tx.currency && tx.currency !== expCurr) {
      continue;
    }
    if (expectedAmount > 0 && tx.amount + 0.01 < expectedAmount) {
      continue;
    }
    return tx;
  }
  return null;
}
