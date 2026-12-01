export const DEFAULT_JOSEF_BASE_URL = 'https://jozef.jozefcarde.workers.dev';
export type JosefApiPrefix = '/api/client/api' | '/client/api';

export interface JosefClientConfig {
  apiToken: string;
  baseUrl?: string;
  prefix?: JosefApiPrefix;
  useBearerAuth?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
}

export interface JosefApiResult<T> {
  ok: boolean;
  status_code: number;
  data: T | null;
  error_message: string | null;
  raw_response: unknown;
}

export interface JosefUserProfile {
  id: number | null;
  username: string;
  full_name: string;
  email: string;
  vip_tier_id: number | null;
  vip_tier_name: string;
  preferred_currency: string;
}

export interface JosefProfileData {
  status: string;
  balance: number;
  balance_usd: number;
  debit_balance: number;
  debit_enabled: boolean;
  debit_limit: number;
  currency: string;
  email: string;
  user: JosefUserProfile;
}

export interface JosefProduct {
  id: number;
  category_id: number;
  category_name: string;
  name: string;
  name_ar: string;
  name_en: string;
  price: number;
  price_usd: number;
  currency: string;
  type: string;
  product_type: string;
  min_qty: number;
  max_qty: number;
  qty_values?: unknown;
  in_stock: boolean;
  available: boolean;
  params: string[];
}

export interface JosefOrderCheckItem {
  order_id: number;
  order_code: string;
  order_uuid: string;
  status: string;
  provider_status: string;
  price: number;
  qty: number;
  replay_api: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface GetProductsOptions {
  productsId?: string | number;
  baseOnly?: boolean;
}

export interface CheckOrdersOptions {
  useUuid?: boolean;
}

type JsonRecord = Record<string, unknown>;

function isPlainObject(val: unknown): val is JsonRecord {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Strips whitespace, accidental quotes, or trailing endpoint fragments from the base URL.
 */
export function sanitizeBaseUrl(rawUrl?: string): { ok: true; url: string } | { ok: false; error: string } {
  const input = String(rawUrl ?? DEFAULT_JOSEF_BASE_URL).trim();
  if (!input) {
    return {
      ok: false,
      error: 'الرابط الأساسي للخادم فارغ (Base URL is empty)',
    };
  }

  const normalized = input
    .replace(/\/+$/, '')
    .replace(/\/(?:api\/client\/api|client\/api|api\/me)(?:\/.*)?$/i, '');

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return {
      ok: false,
      error: `الرابط الأساسي غير صالح (Invalid Base URL): ${input}`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `بروتوكول الرابط غير مدعوم (${parsed.protocol}) — يجب استخدام http أو https`,
    };
  }

  return { ok: true, url: parsed.toString().replace(/\/+$/, '') };
}

/**
 * Cleans the API token by trimming whitespace, quotes, or accidental "Bearer " prefix.
 */
export function sanitizeToken(rawToken?: string): string {
  let token = String(rawToken ?? '').trim();
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1).trim();
  }
  if (/^bearer\s+/i.test(token)) {
    token = token.replace(/^bearer\s+/i, '').trim();
  }
  return token;
}

export function sanitizePrefix(prefix?: string): JosefApiPrefix {
  const cleaned = `/${String(prefix || '/api/client/api').trim().replace(/^\/+|\/+$/g, '')}`;
  return cleaned === '/client/api' ? '/client/api' : '/api/client/api';
}

/**
 * Converts numbers or numeric strings into exact finite floats without rounding or truncating decimals.
 * Returns null for empty strings, null, undefined, booleans, objects, or NaN/Infinity.
 */
export function parseExactFloat(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'object') {
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

/**
 * Extracts wallet balance in priority order:
 * 1) payload.balance
 * 2) payload.balance_usd
 * 3) payload.data?.balance
 * 4) payload.data?.balance_usd
 */
export function extractBalance(payload: unknown): number | null {
  if (!isPlainObject(payload)) return null;
  const dataObj = isPlainObject(payload.data) ? payload.data : null;

  const candidates: unknown[] = [
    payload.balance,
    payload.balance_usd,
    dataObj?.balance,
    dataObj?.balance_usd,
  ];

  for (const candidate of candidates) {
    const parsed = parseExactFloat(candidate);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

/**
 * Extracts USD balance using balance_usd priority, preserving exact precision.
 */
export function extractBalanceUsd(payload: unknown, fallbackBalance: number): number {
  if (!isPlainObject(payload)) return fallbackBalance;
  const dataObj = isPlainObject(payload.data) ? payload.data : null;

  const candidates: unknown[] = [
    payload.balance_usd,
    payload.balance,
    dataObj?.balance_usd,
    dataObj?.balance,
  ];

  for (const candidate of candidates) {
    const parsed = parseExactFloat(candidate);
    if (parsed !== null) {
      return parsed;
    }
  }
  return fallbackBalance;
}

/**
 * Extracts account email in priority order:
 * 1) payload.user?.email
 * 2) payload.email
 * 3) payload.data?.email
 * 4) payload.data?.user?.email
 */
export function extractEmail(payload: unknown): string {
  if (!isPlainObject(payload)) return '';
  const userObj = isPlainObject(payload.user) ? payload.user : null;
  const dataObj = isPlainObject(payload.data) ? payload.data : null;
  const dataUserObj = dataObj && isPlainObject(dataObj.user) ? dataObj.user : null;

  const candidates: unknown[] = [
    userObj?.email,
    payload.email,
    dataObj?.email,
    dataUserObj?.email,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
}

function extractServerErrorDetail(payload: unknown): string {
  if (isPlainObject(payload)) {
    const err = payload.error ?? payload.message ?? payload.detail;
    if (typeof err === 'string' && err.trim()) return err.trim();
  }
  if (typeof payload === 'string' && payload.trim()) {
    return payload.trim().slice(0, 240);
  }
  return '';
}

export function buildErrorMessage(
  statusCode: number,
  payload: unknown,
  fallbackDetail = ''
): string {
  const detail = extractServerErrorDetail(payload) || fallbackDetail.trim();

  if (statusCode === 401) {
    return detail
      ? `فشل المصادقة (HTTP 401): التوكن مفقود أو غير صالح — ${detail}`
      : 'فشل المصادقة (HTTP 401): التوكن مفقود أو غير صالح (Missing or invalid api-token header)';
  }

  if (statusCode === 403) {
    return detail
      ? `الوصول مرفوض (HTTP 403): ${detail}`
      : 'الوصول مرفوض (HTTP 403): الحساب غير مفعل أو لا يملك صلاحية API (Forbidden)';
  }

  if (statusCode === 404) {
    return detail
      ? `المسار غير موجود (HTTP 404): ${detail}`
      : 'المسار غير موجود (HTTP 404): Endpoint not found';
  }

  if (statusCode === 429) {
    const reasonText =
      isPlainObject(payload) && typeof payload.reason === 'string' && payload.reason.trim()
        ? payload.reason.trim()
        : '';
    const retryAfter =
      isPlainObject(payload) && Number.isFinite(Number(payload.retry_after_seconds))
        ? Number(payload.retry_after_seconds)
        : null;
    const retryNote = retryAfter !== null ? ` (إعادة المحاولة بعد ${retryAfter} ثانية)` : '';
    const baseMsg = detail || 'تم تجاوز حد الطلبات المسموح (HTTP 429 Too Many Requests)';
    return `${baseMsg}${reasonText ? ` — ${reasonText}` : ''}${retryNote}`;
  }

  if (statusCode >= 500) {
    return detail
      ? `خطأ في الخادم (HTTP ${statusCode}): ${detail}`
      : `خطأ مؤقت في الخادم (HTTP ${statusCode}) (Server Error)`;
  }

  if (statusCode > 0) {
    return detail
      ? `فشل الطلب (HTTP ${statusCode}): ${detail}`
      : `فشل الطلب برمز الحالة (HTTP ${statusCode}) (Request failed)`;
  }

  return detail || 'تعذر الاتصال بالخادم (Network or connection error)';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class JosefCardClient {
  private baseUrl: string;
  private baseUrlError: string | null = null;
  private apiToken: string;
  private prefix: JosefApiPrefix;
  private useBearerAuth: boolean;
  private timeoutMs: number;
  private maxRetries: number;
  private retryDelayMs: number;
  private fetchImpl: typeof fetch;

  constructor(config: JosefClientConfig) {
    const baseCheck = sanitizeBaseUrl(config?.baseUrl);
    if (baseCheck.ok) {
      this.baseUrl = baseCheck.url;
      this.baseUrlError = null;
    } else {
      this.baseUrl = '';
      this.baseUrlError = baseCheck.error;
    }

    this.apiToken = sanitizeToken(config?.apiToken);
    this.prefix = sanitizePrefix(config?.prefix);
    this.useBearerAuth = Boolean(config?.useBearerAuth);

    const rawTimeout = Number(config?.timeoutMs ?? 10000);
    this.timeoutMs = Number.isFinite(rawTimeout) ? Math.max(500, Math.min(60000, rawTimeout)) : 10000;

    const rawRetries = Number(config?.maxRetries ?? 2);
    this.maxRetries = Number.isFinite(rawRetries) ? Math.max(0, Math.min(5, Math.floor(rawRetries))) : 2;

    const rawDelay = Number(config?.retryDelayMs ?? 350);
    this.retryDelayMs = Number.isFinite(rawDelay) ? Math.max(50, Math.min(5000, rawDelay)) : 350;

    const boundFetch = config?.fetchImpl ?? globalThis.fetch;
    if (typeof boundFetch !== 'function') {
      throw new Error('Fetch implementation is unavailable in the current runtime.');
    }
    this.fetchImpl = boundFetch;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getPrefix(): JosefApiPrefix {
    return this.prefix;
  }

  public setPrefix(prefix: JosefApiPrefix): void {
    this.prefix = sanitizePrefix(prefix);
  }

  private validateCredentials(): string | null {
    if (this.baseUrlError) return this.baseUrlError;
    if (!this.apiToken) {
      return 'رمز API Token مفقود أو فارغ بعد التنظيف (Missing or empty api-token)';
    }
    return null;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'api-token': this.apiToken,
    };
    if (this.useBearerAuth) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    }
    return headers;
  }

  private async requestJson(
    endpointPath: string,
    queryParams?: URLSearchParams
  ): Promise<JosefApiResult<unknown>> {
    const validationErr = this.validateCredentials();
    if (validationErr) {
      return {
        ok: false,
        status_code: 0,
        data: null,
        error_message: validationErr,
        raw_response: null,
      };
    }

    const cleanEndpoint = `/${String(endpointPath || '').replace(/^\/+/, '')}`;
    if (cleanEndpoint.toLowerCase() === '/api/me' || cleanEndpoint.toLowerCase() === '/me') {
      return {
        ok: false,
        status_code: 0,
        data: null,
        error_message:
          'المسار /api/me غير مدعوم في JOZEF CARD Worker؛ استخدم /api/client/api/profile أو /client/api/profile.',
        raw_response: null,
      };
    }

    const url = new URL(`${this.baseUrl}${this.prefix}${cleanEndpoint}`);
    if (queryParams) {
      queryParams.forEach((v, k) => url.searchParams.set(k, v));
    }

    let lastFailure: JosefApiResult<unknown> = {
      ok: false,
      status_code: 0,
      data: null,
      error_message: 'فشل الاتصال بالخادم (Unknown request failure)',
      raw_response: null,
    };

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(url.toString(), {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: controller.signal,
        });
        clearTimeout(timer);

        const rawText = await res.text();
        let parsedBody: unknown = null;
        if (rawText.trim()) {
          try {
            parsedBody = JSON.parse(rawText);
          } catch {
            parsedBody = rawText;
          }
        }

        // Retry ONLY on 5xx server errors
        if (res.status >= 500 && res.status <= 599) {
          lastFailure = {
            ok: false,
            status_code: res.status,
            data: null,
            error_message: buildErrorMessage(res.status, parsedBody),
            raw_response: parsedBody,
          };
          if (attempt < this.maxRetries) {
            await sleep(this.retryDelayMs * Math.pow(2, attempt));
            continue;
          }
          return lastFailure;
        }

        // Never retry 4xx errors (such as 401 Unauthorized or 404 Not Found)
        if (!res.ok) {
          return {
            ok: false,
            status_code: res.status,
            data: null,
            error_message: buildErrorMessage(res.status, parsedBody),
            raw_response: parsedBody,
          };
        }

        if (parsedBody === null || typeof parsedBody === 'string') {
          return {
            ok: false,
            status_code: res.status,
            data: null,
            error_message: `استجابة الخادم ليست JSON صالحاً (HTTP ${res.status}) — Invalid non-JSON response`,
            raw_response: parsedBody ?? rawText,
          };
        }

        if (isPlainObject(parsedBody)) {
          const statusStr = String(parsedBody.status ?? '').trim().toUpperCase();
          if (statusStr && statusStr !== 'OK') {
            return {
              ok: false,
              status_code: res.status,
              data: null,
              error_message: buildErrorMessage(
                res.status,
                parsedBody,
                `حالة الاستجابة غير صالحة (${statusStr}) — API status is not OK`
              ),
              raw_response: parsedBody,
            };
          }
        }

        return {
          ok: true,
          status_code: res.status,
          data: parsedBody,
          error_message: null,
          raw_response: parsedBody,
        };
      } catch (err) {
        clearTimeout(timer);
        const isAbort =
          err instanceof Error &&
          (err.name === 'AbortError' || /aborted|timeout/i.test(err.message));
        const msg = isAbort
          ? `انتهت مهلة الاتصال بعد ${this.timeoutMs}ms (Request timeout)`
          : `خطأ في الشبكة أثناء الاتصال بالخادم: ${err instanceof Error ? err.message : String(err)}`;

        lastFailure = {
          ok: false,
          status_code: 0,
          data: null,
          error_message: msg,
          raw_response: null,
        };

        if (attempt < this.maxRetries) {
          await sleep(this.retryDelayMs * Math.pow(2, attempt));
          continue;
        }
        return lastFailure;
      }
    }

    return lastFailure;
  }

  /**
   * Fetches account profile and exact wallet balance from GET /api/client/api/profile (or /client/api/profile).
   */
  public async getProfile(): Promise<JosefApiResult<JosefProfileData>> {
    const res = await this.requestJson('/profile');
    if (!res.ok) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message: res.error_message,
        raw_response: res.raw_response,
      };
    }

    const payload = res.raw_response;
    if (!isPlainObject(payload)) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message: 'بنية بيانات الملف الشخصي غير صالحة (Expected JSON object)',
        raw_response: payload,
      };
    }

    const extractedBalance = extractBalance(payload);
    if (extractedBalance === null) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message:
          'لم يتم العثور على حقل رصيد صالح في استجابة الخادم (Missing valid balance / balance_usd)',
        raw_response: payload,
      };
    }

    const balanceUsd = extractBalanceUsd(payload, extractedBalance);
    const email = extractEmail(payload);
    const rawUser = isPlainObject(payload.user)
      ? payload.user
      : isPlainObject(payload.data) && isPlainObject(payload.data.user)
        ? payload.data.user
        : {};

    const preferredCurrency =
      String(rawUser.preferred_currency ?? payload.currency ?? 'USD').trim() || 'USD';
    const currency = String(payload.currency ?? preferredCurrency ?? 'USD').trim() || 'USD';

    const userIdParsed = parseExactFloat(rawUser.id);
    const vipIdParsed = parseExactFloat(rawUser.vip_tier_id);

    const profile: JosefProfileData = {
      status: String(payload.status || 'OK').trim() || 'OK',
      balance: extractedBalance,
      balance_usd: balanceUsd,
      debit_balance: parseExactFloat(payload.debit_balance) ?? 0,
      debit_enabled: Boolean(payload.debit_enabled),
      debit_limit: parseExactFloat(payload.debit_limit) ?? 0,
      currency,
      email,
      user: {
        id: userIdParsed,
        username: String(rawUser.username ?? '').trim(),
        full_name: String(rawUser.full_name ?? rawUser.name ?? rawUser.username ?? '').trim(),
        email,
        vip_tier_id: vipIdParsed,
        vip_tier_name: String(rawUser.vip_tier_name ?? '').trim(),
        preferred_currency: preferredCurrency,
      },
    };

    return {
      ok: true,
      status_code: res.status_code,
      data: profile,
      error_message: null,
      raw_response: payload,
    };
  }

  /**
   * Fetches active products catalog from GET /api/client/api/products (or /client/api/products).
   */
  public async getProducts(
    options: GetProductsOptions = {}
  ): Promise<JosefApiResult<JosefProduct[]>> {
    const query = new URLSearchParams();
    if (options.productsId !== undefined && String(options.productsId).trim()) {
      query.set('products_id', String(options.productsId).trim());
    }
    if (options.baseOnly) {
      query.set('base', '1');
    }

    const res = await this.requestJson('/products', query);
    if (!res.ok) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message: res.error_message,
        raw_response: res.raw_response,
      };
    }

    const raw = res.raw_response;
    const rawList: unknown[] | null = Array.isArray(raw)
      ? raw
      : isPlainObject(raw) && Array.isArray(raw.data)
        ? raw.data
        : isPlainObject(raw) && Array.isArray(raw.products)
          ? raw.products
          : null;

    if (!rawList) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message: 'تنسيق قائمة المنتجات غير متوقع (Expected products array)',
        raw_response: raw,
      };
    }

    const products: JosefProduct[] = rawList
      .filter((item): item is JsonRecord => isPlainObject(item))
      .map((item) => {
        const price = parseExactFloat(item.price) ?? parseExactFloat(item.price_usd) ?? 0;
        const priceUsd = parseExactFloat(item.price_usd) ?? price;
        const inStock = Boolean(item.in_stock ?? item.available ?? true);
        const available = Boolean(item.available ?? item.in_stock ?? true);

        return {
          id: parseExactFloat(item.id) ?? 0,
          category_id: parseExactFloat(item.category_id) ?? 0,
          category_name: String(item.category_name ?? '').trim(),
          name: String(item.name ?? item.name_ar ?? item.name_en ?? '').trim(),
          name_ar: String(item.name_ar ?? item.name ?? '').trim(),
          name_en: String(item.name_en ?? item.name ?? '').trim(),
          price,
          price_usd: priceUsd,
          currency: String(item.currency ?? 'USD').trim() || 'USD',
          type: String(item.type ?? 'manual').trim() || 'manual',
          product_type: String(item.product_type ?? item.type ?? 'manual').trim() || 'manual',
          min_qty: parseExactFloat(item.min_qty) ?? 1,
          max_qty: parseExactFloat(item.max_qty) ?? 100,
          ...(item.qty_values !== undefined ? { qty_values: item.qty_values } : {}),
          in_stock: inStock,
          available,
          params: Array.isArray(item.params)
            ? item.params.map((p) => String(p ?? '').trim()).filter(Boolean)
            : [],
        };
      });

    return {
      ok: true,
      status_code: res.status_code,
      data: products,
      error_message: null,
      raw_response: raw,
    };
  }

  /**
   * Checks status of one or more orders via GET /api/client/api/check?orders=[...].
   */
  public async checkOrders(
    orders: string | number | Array<string | number>,
    options: CheckOrdersOptions = {}
  ): Promise<JosefApiResult<JosefOrderCheckItem[]>> {
    const rawItems = Array.isArray(orders) ? orders : [orders];
    const normalized = rawItems
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);

    if (normalized.length === 0) {
      return {
        ok: false,
        status_code: 0,
        data: null,
        error_message: 'يرجى تمرير رقم طلب واحد على الأقل أو order_uuid للفحص (Missing orders list)',
        raw_response: null,
      };
    }

    const serializedOrders = JSON.stringify(normalized);
    const query = new URLSearchParams();
    query.set('orders', serializedOrders);
    if (options.useUuid) {
      query.set('uuid', '1');
    }

    const res = await this.requestJson('/check', query);
    if (!res.ok) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message: res.error_message,
        raw_response: res.raw_response,
      };
    }

    const raw = res.raw_response;
    const rawRows: unknown[] | null =
      isPlainObject(raw) && Array.isArray(raw.data)
        ? raw.data
        : Array.isArray(raw)
          ? raw
          : null;

    if (!rawRows) {
      return {
        ok: false,
        status_code: res.status_code,
        data: null,
        error_message: 'تنسيق استجابة فحص الطلبات غير متوقع (Expected data array)',
        raw_response: raw,
      };
    }

    const items: JosefOrderCheckItem[] = rawRows
      .filter((item): item is JsonRecord => isPlainObject(item))
      .map((row) => ({
        order_id: parseExactFloat(row.order_id ?? row.id) ?? 0,
        order_code: String(row.order_code ?? '').trim(),
        order_uuid: String(row.order_uuid ?? '').trim(),
        status: String(row.status ?? '').trim(),
        provider_status: String(row.provider_status ?? row.status ?? '').trim(),
        price: parseExactFloat(row.price) ?? 0,
        qty: parseExactFloat(row.qty) ?? 1,
        replay_api: String(row.replay_api ?? '').trim(),
        data: isPlainObject(row.data) ? row.data : {},
        created_at: String(row.created_at ?? '').trim(),
      }));

    return {
      ok: true,
      status_code: res.status_code,
      data: items,
      error_message: null,
      raw_response: raw,
    };
  }
}

/**
 * Formats a profile result into a clear user-facing bot message (with exact balance & email).
 */
export function formatProfileForBot(result: JosefApiResult<JosefProfileData>): string {
  if (!result.ok || !result.data) {
    return `❌ تعذر جلب بيانات الحساب (رمز ${result.status_code}):\n${result.error_message || 'خطأ غير معروف'}`;
  }

  const p = result.data;
  const displayName = p.user.full_name || p.user.username || 'غير محدد';
  const lines = [
    `✅ تم الاتصال بمنصة JOZEF CARD بنجاح`,
    `👤 الاسم: ${displayName}${p.user.username ? ` (@${p.user.username})` : ''}`,
    `📧 البريد الإلكتروني: ${p.email || 'غير مسجل'}`,
    `💰 الرصيد الحالي: ${p.balance} (${p.currency})`,
    `💵 الرصيد بالدولار: ${p.balance_usd} USD`,
  ];

  if (p.debit_enabled || p.debit_balance > 0) {
    lines.push(`🧾 الرصيد المدين: ${p.debit_balance} / الحد: ${p.debit_limit}`);
  }

  return lines.join('\n');
}

/**
 * Formats order check results into a clear bot status report.
 */
export function formatOrdersForBot(result: JosefApiResult<JosefOrderCheckItem[]>): string {
  if (!result.ok || !result.data) {
    return `❌ تعذر فحص حالة الطلبات (رمز ${result.status_code}):\n${result.error_message || 'خطأ غير معروف'}`;
  }

  if (result.data.length === 0) {
    return 'ℹ️ لم يتم العثور على طلبات مطابقة للأرقام المرسلة.';
  }

  return result.data
    .map((ord) => {
      const ref = ord.order_code || ord.order_uuid || `#${ord.order_id}`;
      const reply = ord.replay_api ? `\n   ↳ الرد: ${ord.replay_api}` : '';
      return `• الطلب ${ref} — الحالة: ${ord.status} (${ord.provider_status}) | السعر: ${ord.price} | الكمية: ${ord.qty}${reply}`;
    })
    .join('\n');
}
