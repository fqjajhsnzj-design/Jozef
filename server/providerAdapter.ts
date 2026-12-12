import crypto from 'node:crypto';

/**
 * Multi-provider execution & response extraction adapter for JOZEF CARD.
 *
 * Supports:
 * 1. Client API stores (`meqdad`, `technorex`, `ahminix` / Zein Store / Alfaore / So4Shop)
 * 2. SMM Panel API v2 (`smm`: POST form-urlencoded / JSON with `action=add` & `action=status`)
 * 3. Custom REST / Game & Voucher APIs (`custom_rest`: customizable URL templates, GET/POST, JSON/form/query, custom credentials)
 */

export type CanonicalProviderType = 'meqdad' | 'technorex' | 'ahminix' | 'smm' | 'custom_rest' | 'auto';
export type ProviderProtocolMode = 'auto' | 'client_api' | 'smm' | 'generic_rest';
export type ProviderRequestFormat = 'auto' | 'query' | 'json' | 'form';
export type CanonicalOrderStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'cancelled'
  | 'refunded'
  | 'failed';
export type LegacyRemoteStatus = 'wait' | 'accept' | 'done' | 'reject' | 'fail';

export const SUPPORTED_PROVIDER_TYPES_ALL = [
  'meqdad',
  'technorex',
  'ahminix',
  'smm',
  'custom_rest',
  'auto',
] as const;

export const SUPPORTED_PROVIDER_AUTH_TYPES_LIST = [
  'api_token',
  'bearer',
  'x_api_key',
  'basic',
  'hmac',
  'query_body',
  'custom_headers',
] as const;

export type ProviderAuthTypeValue = (typeof SUPPORTED_PROVIDER_AUTH_TYPES_LIST)[number];

export interface ProviderRecordLike {
  id?: number;
  name?: string;
  api_url: string;
  api_token?: string;
  provider_type?: string;
  auth_type?: string;
  auth_config_json?: string;
}

export interface ProviderProtocolConfig {
  header_name?: string;
  param_name?: string;
  basic_user?: string;
  basic_pass?: string;
  username?: string;
  password?: string;
  hmac_secret?: string;
  signature_header?: string;
  timestamp_header?: string;
  headers?: Record<string, string>;
  protocol_mode?: ProviderProtocolMode;
  order_url?: string;
  status_url?: string;
  catalog_url?: string;
  categories_url?: string;
  create_method?: 'AUTO' | 'GET' | 'POST';
  status_method?: 'AUTO' | 'GET' | 'POST';
  catalog_method?: 'AUTO' | 'GET' | 'POST';
  request_format?: ProviderRequestFormat;
  status_id_param?: string;
  create_action?: string;
  status_action?: string;
  services_action?: string;
  service_param?: string;
  qty_param?: string;
  page_param?: string;
  limit_param?: string;
  max_pages?: number;
  rate_limit_rpm?: number;
  min_delay_ms?: number;
  max_retries?: number;
  backoff_base_ms?: number;
  webhook_secret?: string;
  api_base_root?: string;
}

const FORBIDDEN_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'cookie',
]);

export function sanitizeHeaderName(name: unknown, fallback: string): string {
  const clean = String(name ?? '').trim().slice(0, 64);
  if (!clean || !/^[A-Za-z0-9-]+$/.test(clean) || FORBIDDEN_AUTH_HEADERS.has(clean.toLowerCase())) {
    return fallback;
  }
  return clean;
}

export function sanitizeParamName(name: unknown, fallback: string): string {
  const clean = String(name ?? '').trim().slice(0, 64);
  if (!clean || !/^[A-Za-z0-9_.-]+$/.test(clean)) {
    return fallback;
  }
  return clean;
}

function sanitizeOptionalHttpUrl(raw: unknown): string {
  const s = String(raw ?? '').trim().slice(0, 600);
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return '';
  return s;
}

export function normalizeCanonicalProviderType(raw: unknown): CanonicalProviderType {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'auto' || s === 'auto_detect' || s === 'auto-detect') return 'auto';
  if (s === 'technorex' || s === 'alfaore_store') return 'technorex';
  if (s === 'ahminix' || s === 'zein_store') return 'ahminix';
  if (s === 'smm' || s === 'smm_v2' || s === 'smm_panel') return 'smm';
  if (s === 'custom_rest' || s === 'generic' || s === 'rest') return 'custom_rest';
  return 'meqdad';
}

export function parseProviderProtocolConfig(raw: unknown): ProviderProtocolConfig {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  const out: ProviderProtocolConfig = {};
  if (obj.header_name !== undefined && String(obj.header_name).trim()) {
    out.header_name = sanitizeHeaderName(obj.header_name, 'X-API-Key');
  }
  if (obj.param_name !== undefined && String(obj.param_name).trim()) {
    out.param_name = sanitizeParamName(obj.param_name, 'token');
  }
  const userVal = obj.username !== undefined ? obj.username : obj.basic_user;
  if (userVal !== undefined && String(userVal).trim()) {
    const cleanUser = String(userVal).trim().slice(0, 200);
    out.username = cleanUser;
    out.basic_user = cleanUser;
  }
  const passVal = obj.password !== undefined ? obj.password : obj.basic_pass;
  if (passVal !== undefined && String(passVal) !== '') {
    const cleanPass = String(passVal).slice(0, 300);
    out.password = cleanPass;
    out.basic_pass = cleanPass;
  }
  if (obj.hmac_secret !== undefined && String(obj.hmac_secret).trim()) {
    out.hmac_secret = String(obj.hmac_secret).slice(0, 300);
  }
  if (obj.signature_header !== undefined && String(obj.signature_header).trim()) {
    out.signature_header = sanitizeHeaderName(obj.signature_header, 'X-Signature');
  }
  if (obj.timestamp_header !== undefined && String(obj.timestamp_header).trim()) {
    out.timestamp_header = sanitizeHeaderName(obj.timestamp_header, 'X-Timestamp');
  }
  if (obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
      const safeKey = sanitizeHeaderName(k, '');
      const safeVal = String(v ?? '').replace(/[\r\n]/g, '').trim().slice(0, 500);
      if (safeKey && safeVal) cleanHeaders[safeKey] = safeVal;
    }
    if (Object.keys(cleanHeaders).length > 0) out.headers = cleanHeaders;
  }

  const pMode = String(obj.protocol_mode ?? '').trim().toLowerCase();
  if (['auto', 'client_api', 'smm', 'generic_rest'].includes(pMode)) {
    out.protocol_mode = pMode as ProviderProtocolMode;
  }

  const orderUrl = sanitizeOptionalHttpUrl(obj.order_url);
  if (orderUrl) out.order_url = orderUrl;
  const statusUrl = sanitizeOptionalHttpUrl(obj.status_url);
  if (statusUrl) out.status_url = statusUrl;
  const catalogUrl = sanitizeOptionalHttpUrl(obj.catalog_url);
  if (catalogUrl) out.catalog_url = catalogUrl;
  const categoriesUrl = sanitizeOptionalHttpUrl(obj.categories_url);
  if (categoriesUrl) out.categories_url = categoriesUrl;

  const createMethod = String(obj.create_method ?? '').trim().toUpperCase();
  if (['AUTO', 'GET', 'POST'].includes(createMethod)) {
    out.create_method = createMethod as 'AUTO' | 'GET' | 'POST';
  }
  const statusMethod = String(obj.status_method ?? '').trim().toUpperCase();
  if (['AUTO', 'GET', 'POST'].includes(statusMethod)) {
    out.status_method = statusMethod as 'AUTO' | 'GET' | 'POST';
  }
  const catalogMethod = String(obj.catalog_method ?? '').trim().toUpperCase();
  if (['AUTO', 'GET', 'POST'].includes(catalogMethod)) {
    out.catalog_method = catalogMethod as 'AUTO' | 'GET' | 'POST';
  }

  const reqFmt = String(obj.request_format ?? '').trim().toLowerCase();
  if (['auto', 'query', 'json', 'form'].includes(reqFmt)) {
    out.request_format = reqFmt as ProviderRequestFormat;
  }

  if (obj.status_id_param !== undefined && String(obj.status_id_param).trim()) {
    out.status_id_param = sanitizeParamName(obj.status_id_param, 'orders');
  }
  if (obj.create_action !== undefined && String(obj.create_action).trim()) {
    out.create_action = String(obj.create_action).trim().slice(0, 64);
  }
  if (obj.status_action !== undefined && String(obj.status_action).trim()) {
    out.status_action = String(obj.status_action).trim().slice(0, 64);
  }
  if (obj.services_action !== undefined && String(obj.services_action).trim()) {
    out.services_action = String(obj.services_action).trim().slice(0, 64);
  }
  if (obj.service_param !== undefined && String(obj.service_param).trim()) {
    out.service_param = sanitizeParamName(obj.service_param, 'service');
  }
  if (obj.qty_param !== undefined && String(obj.qty_param).trim()) {
    out.qty_param = sanitizeParamName(obj.qty_param, 'quantity');
  }
  if (obj.page_param !== undefined && String(obj.page_param).trim()) {
    out.page_param = sanitizeParamName(obj.page_param, 'page');
  }
  if (obj.limit_param !== undefined && String(obj.limit_param).trim()) {
    out.limit_param = sanitizeParamName(obj.limit_param, 'limit');
  }
  if (obj.max_pages !== undefined && obj.max_pages !== null && String(obj.max_pages).trim() !== '') {
    const mp = Number(obj.max_pages);
    if (Number.isFinite(mp) && mp >= 1) out.max_pages = Math.min(200, Math.floor(mp));
  }
  if (obj.rate_limit_rpm !== undefined && obj.rate_limit_rpm !== null && String(obj.rate_limit_rpm).trim() !== '') {
    const rpm = Number(obj.rate_limit_rpm);
    if (Number.isFinite(rpm) && rpm >= 1) out.rate_limit_rpm = Math.min(600, Math.floor(rpm));
  }
  if (obj.min_delay_ms !== undefined && obj.min_delay_ms !== null && String(obj.min_delay_ms).trim() !== '') {
    const dms = Number(obj.min_delay_ms);
    if (Number.isFinite(dms) && dms >= 0) out.min_delay_ms = Math.min(30000, Math.floor(dms));
  }
  if (obj.max_retries !== undefined && obj.max_retries !== null && String(obj.max_retries).trim() !== '') {
    const mr = Number(obj.max_retries);
    if (Number.isFinite(mr) && mr >= 0) out.max_retries = Math.min(6, Math.floor(mr));
  }
  if (obj.backoff_base_ms !== undefined && obj.backoff_base_ms !== null && String(obj.backoff_base_ms).trim() !== '') {
    const bb = Number(obj.backoff_base_ms);
    if (Number.isFinite(bb) && bb >= 250) out.backoff_base_ms = Math.min(60000, Math.floor(bb));
  }
  if (obj.webhook_secret !== undefined && String(obj.webhook_secret).trim()) {
    out.webhook_secret = String(obj.webhook_secret).trim().slice(0, 256);
  }
  const apiBaseRoot = sanitizeOptionalHttpUrl(obj.api_base_root);
  if (apiBaseRoot) out.api_base_root = apiBaseRoot.replace(/\/+$/, '');

  return out;
}

export function resolveClientApiBaseRoot(apiUrl: string): string {
  let clean = String(apiUrl || '').trim().replace(/\/+$/, '');
  clean = clean.replace(
    /\/client\/api(?:\/(?:products|profile|check|content(?:\/[^/?#]*)?|newOrder.*))?$/i,
    ''
  );
  if (clean.endsWith('/v1/orders')) {
    return clean.slice(0, -'/v1/orders'.length);
  }
  clean = clean.replace(/\/api(?:\/v\d+)?$/i, '');
  return clean;
}

/**
 * Resolves the effective base root before appending `/client/api/*` endpoints.
 * - Uses auto-detected `auth_config.api_base_root` when present.
 * - For programmer `meqdad`, preserves trailing `/api` (e.g. `https://mhd-game.com/api` -> `https://mhd-game.com/api/client/api/...`).
 * - Falls back to stripping `/api` or `/client/api/*` for root-hosted Client API stores (`ahminix`, `technorex`).
 */
export function resolveClientApiEndpointRoot(prov: ProviderRecordLike): string {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  if (cfg.api_base_root) {
    return cfg.api_base_root.replace(/\/+$/, '');
  }
  const ptype = normalizeCanonicalProviderType(prov.provider_type);
  const clean = String(prov.api_url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(
      /\/client\/api(?:\/(?:products|profile|check|content(?:\/[^/?#]*)?|newOrder.*))?$/i,
      ''
    );
  if (ptype === 'meqdad' && /\/api$/i.test(clean)) {
    return clean;
  }
  return resolveClientApiBaseRoot(prov.api_url);
}

/**
 * Resolves the effective protocol mode using provider type, explicit protocol_mode,
 * custom URLs, or API URL conventions.
 */
export function resolveEffectiveProtocolMode(
  prov: ProviderRecordLike,
  hasProductCode: boolean
): 'client_api' | 'smm' | 'generic_rest' {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const ptype = normalizeCanonicalProviderType(prov.provider_type);

  if (cfg.protocol_mode && cfg.protocol_mode !== 'auto') {
    return cfg.protocol_mode;
  }
  if (ptype === 'smm') return 'smm';
  if (ptype === 'custom_rest') {
    return cfg.request_format === 'form' && cfg.create_action ? 'smm' : 'generic_rest';
  }
  if (cfg.order_url || cfg.status_url || cfg.status_action || cfg.create_action) {
    if (cfg.create_action || cfg.status_action) return 'smm';
    if (!String(cfg.order_url || prov.api_url).toLowerCase().includes('/client/api')) {
      return 'generic_rest';
    }
  }
  const cleanApi = String(prov.api_url || '').trim().replace(/\/+$/, '');
  if (/\/api\/v\d+$/i.test(cleanApi)) {
    return 'smm';
  }
  if (cleanApi.endsWith('/v1/orders')) {
    return 'generic_rest';
  }
  if (hasProductCode) return 'client_api';
  return ptype === 'auto' ? 'client_api' : 'generic_rest';
}

export function applyProviderAuthHeadersAndParams(
  prov: ProviderRecordLike,
  targetUrl: URL,
  method: 'GET' | 'POST',
  payloadObj: Record<string, unknown> | undefined,
  format: 'query' | 'json' | 'form'
): { url: string; headers: Record<string, string>; body?: string; method: 'GET' | 'POST' } {
  const token = String(prov.api_token || '').trim();
  const rawPtype = String(prov.provider_type || 'meqdad').toLowerCase();
  const rawAuthType = String(prov.auth_type || 'api_token').toLowerCase();
  const authType: ProviderAuthTypeValue = (SUPPORTED_PROVIDER_AUTH_TYPES_LIST as readonly string[]).includes(
    rawAuthType
  )
    ? (rawAuthType as ProviderAuthTypeValue)
    : 'api_token';
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);

  const headers: Record<string, string> = { Accept: 'application/json, text/plain, */*' };
  const nextUrl = new URL(targetUrl.toString());
  const nextBody: Record<string, unknown> = payloadObj ? { ...payloadObj } : {};

  if (authType === 'bearer') {
    if (token) headers.Authorization = `Bearer ${token}`;
  } else if (authType === 'x_api_key') {
    const hName = sanitizeHeaderName(cfg.header_name, 'X-API-Key');
    if (token) headers[hName] = token;
  } else if (authType === 'basic') {
    let basicUser = String(cfg.basic_user ?? cfg.username ?? '').trim();
    let basicPass = String(cfg.basic_pass ?? cfg.password ?? '');
    if (!basicUser && token.includes(':')) {
      const idx = token.indexOf(':');
      basicUser = token.slice(0, idx);
      basicPass = token.slice(idx + 1);
    } else if (!basicUser && token) {
      basicUser = token;
    }
    if (basicUser || basicPass) {
      headers.Authorization = `Basic ${Buffer.from(`${basicUser}:${basicPass}`, 'utf8').toString('base64')}`;
    }
  } else if (authType === 'query_body') {
    const pName = sanitizeParamName(cfg.param_name, rawPtype === 'smm' ? 'key' : 'token');
    if (token) {
      if (method === 'GET' || format === 'query') {
        nextUrl.searchParams.set(pName, token);
      } else {
        nextBody[pName] = token;
      }
    }
    if (cfg.username && !nextBody.username && method === 'POST') nextBody.username = cfg.username;
    if (cfg.password && !nextBody.password && method === 'POST') nextBody.password = cfg.password;
  } else if (authType === 'custom_headers') {
    if (token) headers['api-token'] = token;
    const customMap = cfg.headers || {};
    for (const [k, v] of Object.entries(customMap)) {
      headers[k] = v;
    }
  } else if (authType === 'hmac') {
    const secret = String(cfg.hmac_secret || token || '').trim();
    const ts = String(Math.floor(Date.now() / 1000));
    const sigHeader = sanitizeHeaderName(cfg.signature_header, 'X-Signature');
    const tsHeader = sanitizeHeaderName(cfg.timestamp_header, 'X-Timestamp');
    if (token) {
      const keyHeader = sanitizeHeaderName(cfg.header_name, 'api-token');
      headers[keyHeader] = token;
    }
    headers[tsHeader] = ts;
    if (secret) {
      const serialized = method === 'POST' ? JSON.stringify(nextBody) : '';
      const signingPayload = `${ts}:${method}:${nextUrl.pathname}${nextUrl.search}:${serialized}`;
      headers[sigHeader] = crypto.createHmac('sha256', secret).update(signingPayload).digest('hex');
    }
  } else {
    // Default 'api_token': compatible with Meqdad/Zein/Technorex/Ahminix and SMM if key param configured
    const isSmm = rawPtype === 'smm' || cfg.protocol_mode === 'smm';
    const isLegacyV1Orders =
      rawPtype === 'generic' ||
      rawPtype === 'custom_rest' ||
      nextUrl.pathname.replace(/\/+$/, '').endsWith('/v1/orders');

    if (isSmm) {
      const pName = sanitizeParamName(cfg.param_name, 'key');
      if (token) {
        if (method === 'GET' || format === 'query') nextUrl.searchParams.set(pName, token);
        else nextBody[pName] = token;
      }
      if (cfg.username && method === 'POST') nextBody.username = cfg.username;
      if (cfg.password && method === 'POST') nextBody.password = cfg.password;
    } else if (isLegacyV1Orders && token) {
      headers.Authorization = `Bearer ${token}`;
      headers['api-token'] = token;
    } else if (token) {
      headers['api-token'] = token;
    }
  }

  if (method === 'GET' || format === 'query') {
    for (const [k, v] of Object.entries(nextBody)) {
      if (v === undefined || v === null || v === '') continue;
      if (typeof v === 'object') {
        nextUrl.searchParams.set(k, JSON.stringify(v));
      } else {
        nextUrl.searchParams.set(k, String(v));
      }
    }
    return { url: nextUrl.toString(), headers, method };
  }

  if (format === 'form') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8';
    const formParams = new URLSearchParams();
    for (const [k, v] of Object.entries(nextBody)) {
      if (v === undefined || v === null) continue;
      if (typeof v === 'object') {
        formParams.set(k, JSON.stringify(v));
      } else {
        formParams.set(k, String(v));
      }
    }
    return { url: nextUrl.toString(), headers, body: formParams.toString(), method };
  }

  headers['Content-Type'] = 'application/json';
  return { url: nextUrl.toString(), headers, body: JSON.stringify(nextBody), method };
}

export interface CreateOrderDispatchInput {
  orderCode: string;
  orderUuid: string;
  productCode: string;
  productNameEn: string;
  quantity: number;
  inputs: Record<string, unknown>;
}

/**
 * Builds an outbound HTTP request spec for creating/submitting an order to any supported provider.
 */
export function buildCreateOrderRequestSpec(
  prov: ProviderRecordLike,
  input: CreateOrderDispatchInput
): { url: string; method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; mode: string } {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const mode = resolveEffectiveProtocolMode(prov, Boolean(input.productCode));
  const baseRoot = resolveClientApiEndpointRoot(prov);

  if (mode === 'client_api' && input.productCode) {
    const createEndpoint = cfg.order_url
      ? cfg.order_url
          .replace(/\{product_code\}|\{service\}|\{id\}/gi, encodeURIComponent(input.productCode))
      : `${baseRoot}/client/api/newOrder/${encodeURIComponent(input.productCode)}/params`;

    const method: 'GET' | 'POST' =
      cfg.create_method === 'POST' ? 'POST' : cfg.create_method === 'GET' ? 'GET' : 'GET';
    const format: 'query' | 'json' | 'form' =
      method === 'GET'
        ? 'query'
        : cfg.request_format === 'form'
          ? 'form'
          : cfg.request_format === 'query'
            ? 'query'
            : 'json';

    const paramsPayload: Record<string, unknown> = {};
    paramsPayload[cfg.qty_param || 'qty'] = input.quantity;

    const reservedLowerKeys = new Set([
      'playerid',
      'player_id',
      'uid',
      'link',
      'anykey',
      'any_key',
      'zone_id',
      'zone',
      'server',
      'server_id',
      'qty',
      'order_uuid',
      'token',
      'api-token',
    ]);
    const nonEmptyEntries = Object.entries(input.inputs || {})
      .map(([k, v]) => [k, String(v ?? '').trim()] as const)
      .filter(([, v]) => Boolean(v));

    let consumedPlayerKey = '';
    const primaryMatch = nonEmptyEntries.find(([k]) =>
      ['playerid', 'player_id', 'uid', 'link'].includes(k.toLowerCase())
    );
    let pid = primaryMatch ? primaryMatch[1] : '';
    if (primaryMatch) consumedPlayerKey = primaryMatch[0];
    if (!pid) {
      // Provider catalogs often return localized param labels like "ادخل الايدي الاعب" or "User ID":
      // map the primary customer input to `playerId` per Client API spec.
      const firstPrimary = nonEmptyEntries.find(([k]) => !reservedLowerKeys.has(k.toLowerCase()));
      if (firstPrimary) {
        consumedPlayerKey = firstPrimary[0];
        pid = firstPrimary[1];
      }
    }
    if (pid) paramsPayload.playerId = pid;

    let consumedAnyKey = '';
    const secondaryMatch = nonEmptyEntries.find(
      ([k]) =>
        k !== consumedPlayerKey &&
        ['anykey', 'any_key', 'zone_id', 'zone', 'server', 'server_id'].includes(k.toLowerCase())
    );
    let anyKey = secondaryMatch ? secondaryMatch[1] : '';
    if (secondaryMatch) consumedAnyKey = secondaryMatch[0];
    if (!anyKey) {
      // Map a localized/human-readable secondary parameter (if present) to `anyKey`,
      // while preserving explicit ASCII snake_case/camelCase extra keys and omitting `anyKey` when unused.
      const secondField = nonEmptyEntries.find(
        ([k]) =>
          k !== consumedPlayerKey &&
          !reservedLowerKeys.has(k.toLowerCase()) &&
          !/^[a-z][a-zA-Z0-9_]*$/.test(k)
      );
      if (secondField) {
        consumedAnyKey = secondField[0];
        anyKey = secondField[1];
      }
    }
    if (anyKey) paramsPayload.anyKey = anyKey;

    for (const [k, strVal] of nonEmptyEntries) {
      if (k === consumedPlayerKey || k === consumedAnyKey || reservedLowerKeys.has(k.toLowerCase())) {
        continue;
      }
      paramsPayload[k] = strVal;
    }
    paramsPayload.order_uuid = input.orderUuid;

    const req = applyProviderAuthHeadersAndParams(
      prov,
      new URL(createEndpoint),
      method,
      paramsPayload,
      format
    );
    return { ...req, mode };
  }

  if (mode === 'smm') {
    const endpoint = cfg.order_url || prov.api_url;
    const method: 'GET' | 'POST' = cfg.create_method === 'GET' ? 'GET' : 'POST';
    const format: 'query' | 'json' | 'form' =
      method === 'GET'
        ? 'query'
        : cfg.request_format === 'json'
          ? 'json'
          : cfg.request_format === 'query'
            ? 'query'
            : 'form';

    const primaryTarget = String(
      input.inputs.link ??
        input.inputs.playerId ??
        input.inputs.player_id ??
        input.inputs.playerid ??
        input.inputs.uid ??
        input.inputs.account ??
        input.inputs.email ??
        Object.values(input.inputs).find((v) => String(v ?? '').trim()) ??
        ''
    ).trim();

    const smmPayload: Record<string, unknown> = {
      action: cfg.create_action || 'add',
      [cfg.service_param || 'service']: input.productCode || input.productNameEn,
      [cfg.qty_param || 'quantity']: input.quantity,
      order_uuid: input.orderUuid,
    };
    if (primaryTarget) smmPayload.link = primaryTarget;
    for (const [k, v] of Object.entries(input.inputs)) {
      const s = String(v ?? '').trim();
      if (s && smmPayload[k] === undefined) smmPayload[k] = s;
    }

    const req = applyProviderAuthHeadersAndParams(prov, new URL(endpoint), method, smmPayload, format);
    return { ...req, mode };
  }

  // Generic / Custom REST API
  const endpoint = cfg.order_url || prov.api_url;
  const method: 'GET' | 'POST' = cfg.create_method === 'GET' ? 'GET' : 'POST';
  const format: 'query' | 'json' | 'form' =
    method === 'GET'
      ? 'query'
      : cfg.request_format === 'form'
        ? 'form'
        : cfg.request_format === 'query'
          ? 'query'
          : 'json';

  const restPayload: Record<string, unknown> = {
    order_code: input.orderCode,
    order_uuid: input.orderUuid,
    [cfg.service_param || 'product_code']: input.productCode || input.productNameEn,
    [cfg.qty_param || 'quantity']: input.quantity,
    inputs: format === 'json' ? input.inputs : JSON.stringify(input.inputs),
  };
  // Also flatten top-level customer inputs for flexible custom REST APIs
  for (const [k, v] of Object.entries(input.inputs)) {
    const s = String(v ?? '').trim();
    if (s && restPayload[k] === undefined) restPayload[k] = s;
  }

  const req = applyProviderAuthHeadersAndParams(prov, new URL(endpoint), method, restPayload, format);
  return { ...req, mode };
}

/**
 * Builds one or more status check HTTP specs in priority order (e.g., UUID lookup then external order ID lookup).
 */
export function buildStatusCheckRequestSpecs(
  prov: ProviderRecordLike,
  identifiers: { apiOrderId?: string; orderUuid?: string }
): Array<{ url: string; method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; label: string }> {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const mode = resolveEffectiveProtocolMode(prov, true);
  const baseRoot = resolveClientApiEndpointRoot(prov);
  const extId =
    identifiers.apiOrderId && !identifiers.apiOrderId.startsWith('PRV-') ? identifiers.apiOrderId.trim() : '';
  const uuid = String(identifiers.orderUuid || '').trim();

  const specs: Array<{
    url: string;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    label: string;
  }> = [];

  if (mode === 'client_api' && !cfg.status_url) {
    const idParam = cfg.status_id_param || 'orders';
    const method: 'GET' | 'POST' = cfg.status_method === 'POST' ? 'POST' : 'GET';
    const format: 'query' | 'json' | 'form' =
      method === 'GET' ? 'query' : cfg.request_format === 'form' ? 'form' : 'json';

    if (uuid) {
      const payload: Record<string, unknown> = {
        [idParam]: idParam === 'orders' ? `[${uuid}]` : uuid,
        ...(idParam === 'orders' ? { uuid: '1' } : {}),
      };
      const req = applyProviderAuthHeadersAndParams(
        prov,
        new URL(`${baseRoot}/client/api/check`),
        method,
        payload,
        format
      );
      specs.push({ ...req, label: 'client_api_uuid' });
    }
    if (extId) {
      const payload: Record<string, unknown> = {
        [idParam]: idParam === 'orders' ? `[${extId}]` : extId,
      };
      const req = applyProviderAuthHeadersAndParams(
        prov,
        new URL(`${baseRoot}/client/api/check`),
        method,
        payload,
        format
      );
      specs.push({ ...req, label: 'client_api_order_id' });
    }
    return specs;
  }

  // SMM or Custom REST status endpoint
  const rawStatusUrl = cfg.status_url || (mode === 'smm' ? cfg.order_url || prov.api_url : '');
  const fallbackRestStatusUrl =
    !rawStatusUrl && extId
      ? `${prov.api_url.replace(/\/+$/, '')}/${encodeURIComponent(extId)}`
      : prov.api_url;

  const templateUrl = rawStatusUrl || fallbackRestStatusUrl;
  const primaryId = extId || uuid;
  if (!templateUrl || (!primaryId && !uuid)) return specs;

  const hasPlaceholder = /\{(?:id|order_id|external_order_id|uuid|order_uuid)\}/i.test(templateUrl);
  const method: 'GET' | 'POST' =
    cfg.status_method === 'GET'
      ? 'GET'
      : cfg.status_method === 'POST'
        ? 'POST'
        : mode === 'smm'
          ? 'POST'
          : 'GET';
  const format: 'query' | 'json' | 'form' =
    method === 'GET'
      ? 'query'
      : cfg.request_format === 'json'
        ? 'json'
        : cfg.request_format === 'query'
          ? 'query'
          : mode === 'smm'
            ? 'form'
            : 'json';

  if (hasPlaceholder) {
    const resolved = templateUrl
      .replace(/\{order_id\}|\{external_order_id\}|\{id\}/gi, encodeURIComponent(primaryId))
      .replace(/\{order_uuid\}|\{uuid\}/gi, encodeURIComponent(uuid || primaryId));
    const payload: Record<string, unknown> = {};
    if (mode === 'smm' || cfg.status_action) {
      payload.action = cfg.status_action || 'status';
    }
    const req = applyProviderAuthHeadersAndParams(prov, new URL(resolved), method, payload, format);
    specs.push({ ...req, label: 'templated_status_url' });
    return specs;
  }

  const idParam = cfg.status_id_param || (mode === 'smm' ? 'order' : 'order_id');
  const buildSingleSpec = (idValue: string, label: string, overrideParam?: string) => {
    const paramKey = overrideParam || idParam;
    const payload: Record<string, unknown> = {
      ...(mode === 'smm' || cfg.status_action ? { action: cfg.status_action || 'status' } : {}),
      [paramKey]: paramKey === 'orders' ? `[${idValue}]` : idValue,
    };
    return {
      ...applyProviderAuthHeadersAndParams(prov, new URL(templateUrl), method, payload, format),
      label,
    };
  };

  if (extId) specs.push(buildSingleSpec(extId, 'ext_id'));
  if (uuid && (idParam === 'uuid' || idParam === 'order_uuid' || !extId)) {
    specs.push(buildSingleSpec(uuid, 'uuid', extId ? 'uuid' : undefined));
  }
  return specs;
}

export function parseRawProviderBody(rawText: string): unknown {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

export function extractExternalOrderIdFromResponse(
  parsed: unknown,
  fallbackOrderCode = ''
): string {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const raw = parsed as Record<string, unknown>;
    const inner =
      raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : raw.order && typeof raw.order === 'object' && !Array.isArray(raw.order)
          ? (raw.order as Record<string, unknown>)
          : raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)
            ? (raw.result as Record<string, unknown>)
            : raw;

    for (const candidate of [
      inner.order_id,
      inner.order,
      inner.id,
      inner.external_order_id,
      inner.reference,
      raw.order_id,
      raw.order,
      raw.id,
    ]) {
      if (candidate !== undefined && candidate !== null && typeof candidate !== 'object') {
        const s = String(candidate).trim();
        if (s) return s.slice(0, 120);
      }
    }
  }
  return fallbackOrderCode ? `PRV-${fallbackOrderCode}`.slice(0, 120) : '';
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function entryHasStatusField(obj: Record<string, unknown>): boolean {
  return (
    obj.status !== undefined ||
    obj.order_status !== undefined ||
    obj.state !== undefined ||
    obj.status_text !== undefined ||
    obj.order_state !== undefined ||
    obj.delivery_status !== undefined ||
    (isPlainRecord(obj.data) && obj.data.status !== undefined) ||
    (isPlainRecord(obj.order) && obj.order.status !== undefined)
  );
}

/**
 * Finds the matching order entry across single-object, array, wrapped, or ID-indexed map responses
 * (including SMM batch dictionaries like `{ "9876": { status: "Completed" } }`).
 */
export function extractOrderEntryFromStatusResponse(
  parsed: unknown,
  identifiers: { apiOrderId?: string; orderUuid?: string }
): Record<string, unknown> | null {
  if (!parsed) return null;

  const targetExtId = String(identifiers.apiOrderId || '').trim();
  const targetUuid = String(identifiers.orderUuid || '').trim();

  const matchesIdentifiers = (entry: Record<string, unknown>): boolean => {
    const eUuid = String(entry.order_uuid ?? entry.uuid ?? '').trim();
    const eId = String(entry.order_id ?? entry.id ?? entry.order ?? '').trim();
    return Boolean((targetUuid && eUuid === targetUuid) || (targetExtId && eId === targetExtId));
  };

  if (Array.isArray(parsed)) {
    const objects = parsed.filter(isPlainRecord);
    return objects.find(matchesIdentifiers) || objects[0] || null;
  }

  if (!isPlainRecord(parsed)) {
    return null;
  }

  // Case A: ID-indexed dictionary at top level (`{ "12345": { status: "Completed", ... } }`)
  if (targetExtId && isPlainRecord(parsed[targetExtId])) {
    return { order_id: targetExtId, ...(parsed[targetExtId] as Record<string, unknown>) };
  }
  if (targetUuid && isPlainRecord(parsed[targetUuid])) {
    return { order_uuid: targetUuid, ...(parsed[targetUuid] as Record<string, unknown>) };
  }

  // Case B: Wrapped arrays (`data: [...]`, `orders: [...]`, `result: [...]`, `items: [...]`)
  for (const listKey of ['data', 'orders', 'result', 'results', 'items']) {
    const candidate = parsed[listKey];
    if (Array.isArray(candidate)) {
      const objects = candidate.filter(isPlainRecord);
      const hit = objects.find(matchesIdentifiers) || objects[0];
      if (hit) return hit;
    } else if (isPlainRecord(candidate)) {
      // Case C: Nested ID-indexed dictionary (`{ orders: { "12345": { status: ... } } }`)
      if (targetExtId && isPlainRecord(candidate[targetExtId])) {
        return { order_id: targetExtId, ...(candidate[targetExtId] as Record<string, unknown>) };
      }
      if (targetUuid && isPlainRecord(candidate[targetUuid])) {
        return { order_uuid: targetUuid, ...(candidate[targetUuid] as Record<string, unknown>) };
      }
      if (entryHasStatusField(candidate)) {
        return candidate;
      }
      const nestedValues = Object.entries(candidate).filter(([, v]) => isPlainRecord(v));
      if (nestedValues.length > 0 && nestedValues.every(([, v]) => entryHasStatusField(v as Record<string, unknown>))) {
        const [firstKey, firstVal] = nestedValues[0];
        return { order_id: firstKey, ...(firstVal as Record<string, unknown>) };
      }
    }
  }

  // Case D: Single unwrapped object `{ status: 'Completed', ... }` or `{ order: { status: ... } }`
  if (isPlainRecord(parsed.order) && entryHasStatusField(parsed.order)) {
    return { ...parsed, ...parsed.order };
  }
  if (entryHasStatusField(parsed)) {
    return parsed;
  }

  // Case E: Map of arbitrary keys whose values look like order status objects
  const topEntries = Object.entries(parsed).filter(([, v]) => isPlainRecord(v));
  if (topEntries.length > 0) {
    const withStatus = topEntries.find(([, v]) => entryHasStatusField(v as Record<string, unknown>));
    if (withStatus) {
      return { order_id: withStatus[0], ...(withStatus[1] as Record<string, unknown>) };
    }
  }

  return parsed;
}

export function extractRawStatusValue(entry: Record<string, unknown> | null): string {
  if (!entry) return '';
  const candidates: unknown[] = [
    entry.status,
    entry.order_status,
    entry.state,
    entry.status_text,
    entry.order_state,
    entry.delivery_status,
    isPlainRecord(entry.data) ? entry.data.status : undefined,
    isPlainRecord(entry.order) ? entry.order.status : undefined,
    isPlainRecord(entry.result) ? entry.result.status : undefined,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' || typeof val === 'number') {
      const s = String(val).trim();
      if (s) return s;
    } else if (isPlainRecord(val)) {
      const nested = String(val.name ?? val.code ?? val.status ?? val.text ?? '').trim();
      if (nested) return nested;
    }
  }
  return '';
}

export function normalizeProviderStatus(rawStatus: unknown): {
  canonical: CanonicalOrderStatus | '';
  legacy: LegacyRemoteStatus | '';
} {
  const s = String(rawStatus ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!s) return { canonical: '', legacy: '' };

  if (
    ['done', 'completed', 'complete', 'success', 'succeed', 'succeeded', 'finished', 'delivered', 'fulfilled'].includes(
      s
    )
  ) {
    return { canonical: 'completed', legacy: 'done' };
  }
  if (['refund', 'refunded', 'reverted', 'returned'].includes(s)) {
    return { canonical: 'refunded', legacy: 'reject' };
  }
  if (['reject', 'rejected', 'cancel', 'canceled', 'cancelled'].includes(s)) {
    return { canonical: 'cancelled', legacy: 'reject' };
  }
  if (['fail', 'failed', 'error', 'unsuccessful', 'expired', 'denied'].includes(s)) {
    return { canonical: 'failed', legacy: 'fail' };
  }
  if (['wait', 'waiting', 'pending', 'queued', 'new', 'awaiting', 'in_queue'].includes(s)) {
    return { canonical: 'pending', legacy: 'wait' };
  }
  if (['accept', 'accepted', 'processing', 'in_progress', 'running', 'active', 'partial'].includes(s)) {
    return { canonical: 'processing', legacy: 'accept' };
  }
  return { canonical: '', legacy: '' };
}

const CREDENTIAL_FIELD_LABELS: Array<{ keys: string[]; label: string }> = [
  { keys: ['code', 'card_code', 'activation_code', 'redeem_code', 'gift_code', 'voucher'], label: 'Code' },
  { keys: ['pin', 'pin_code'], label: 'PIN' },
  { keys: ['serial', 'serial_number', 'card_number', 'sn'], label: 'Serial' },
  { keys: ['key', 'license_key', 'token'], label: 'Key' },
  { keys: ['account', 'email', 'username'], label: 'Account' },
  { keys: ['password', 'pass'], label: 'Password' },
  { keys: ['reference', 'ref', 'trx_id', 'transaction_id'], label: 'Ref' },
];

function formatCredentialRecord(obj: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const spec of CREDENTIAL_FIELD_LABELS) {
    for (const key of spec.keys) {
      const val = obj[key];
      if (val !== undefined && val !== null && typeof val !== 'object') {
        const s = String(val).trim();
        if (s) {
          lines.push(`${spec.label}: ${s}`);
          break;
        }
      }
    }
  }
  if (lines.length === 1 && lines[0].startsWith('Code: ')) {
    return lines[0].slice('Code: '.length);
  }
  if (lines.length > 0) return lines.join(' | ');
  return '';
}

function isPureStatusNoise(text: string): boolean {
  const norm = text.trim().toLowerCase();
  return [
    'ok',
    'true',
    'false',
    'done',
    'wait',
    'waiting',
    'pending',
    'processing',
    'in_progress',
    'in progress',
    'accept',
    'accepted',
    'completed',
    'complete',
    'success',
    'reject',
    'rejected',
    'cancel',
    'canceled',
    'cancelled',
    'fail',
    'failed',
    'error',
  ].includes(norm);
}

/**
 * Extracts the COMPLETE reply/codes/PINs/serials/notes/rejection reasons from any provider response
 * without truncating codes or dropping important delivery data.
 */
export function extractFullProviderReply(
  entry: Record<string, unknown> | null,
  fullPayload: unknown,
  rawText: string,
  canonicalStatus: CanonicalOrderStatus | ''
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const pushPart = (val: string) => {
    const clean = val.trim();
    if (!clean || isPureStatusNoise(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    parts.push(clean);
  };

  const scanContainer = (node: unknown, depth = 0) => {
    if (!node || depth > 4) return;
    if (typeof node === 'string' || typeof node === 'number') {
      pushPart(String(node));
      return;
    }
    if (Array.isArray(node)) {
      for (const el of node) {
        if (typeof el === 'string' || typeof el === 'number') pushPart(String(el));
        else if (isPlainRecord(el)) {
          const formatted = formatCredentialRecord(el);
          if (formatted) pushPart(formatted);
          if (el.replay !== undefined || el.reply !== undefined || el.replies !== undefined) {
            scanContainer(el, depth + 1);
          } else if (!formatted) {
            scanContainer(el, depth + 1);
            if (parts.length === 0) pushPart(JSON.stringify(el));
          }
        }
      }
      return;
    }
    if (!isPlainRecord(node)) return;

    // 1. Direct primary reply fields (preserve verbatim, including nested `replay_api: [{ replay: [...] }]`)
    for (const key of [
      'replay_api',
      'replay',
      'replies',
      'reply',
      'response',
      'delivery_data',
      'output',
    ]) {
      const v = node[key];
      if (typeof v === 'string' || typeof v === 'number') {
        pushPart(String(v));
      } else if (Array.isArray(v)) {
        for (const el of v) {
          if (typeof el === 'string' || typeof el === 'number') {
            pushPart(String(el));
          } else if (isPlainRecord(el)) {
            const formatted = formatCredentialRecord(el);
            if (formatted) pushPart(formatted);
            const hasNestedReply =
              el.replay !== undefined ||
              el.reply !== undefined ||
              el.replies !== undefined ||
              el.replay_api !== undefined ||
              Array.isArray(el.codes);
            if (hasNestedReply) {
              scanContainer(el, depth + 1);
            } else if (!formatted) {
              const beforeLen = parts.length;
              scanContainer(el, depth + 1);
              if (parts.length === beforeLen) pushPart(JSON.stringify(el));
            }
          }
        }
      } else if (isPlainRecord(v)) {
        const formatted = formatCredentialRecord(v);
        if (formatted) pushPart(formatted);
        else scanContainer(v, depth + 1);
      }
    }

    // 2. Credential arrays (codes, pins, serials, vouchers, cards, keys, tokens)
    for (const arrKey of ['codes', 'pins', 'serials', 'vouchers', 'cards', 'keys', 'tokens']) {
      const arr = node[arrKey];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === 'string' || typeof item === 'number') {
            pushPart(String(item));
          } else if (isPlainRecord(item)) {
            const formatted = formatCredentialRecord(item);
            pushPart(formatted || JSON.stringify(item));
          }
        }
      } else if (typeof arr === 'string' && arr.trim()) {
        pushPart(arr);
      }
    }

    // 3. Individual credential fields (preserve ALL distinct fields like BOTH PIN + Serial!)
    const multiCred = formatCredentialRecord(node);
    if (multiCred) {
      // Avoid treating tiny numeric status error codes (e.g. code: 108 on failure) as a gift code
      const isFailureCodeOnly =
        (canonicalStatus === 'cancelled' || canonicalStatus === 'failed' || canonicalStatus === 'refunded') &&
        node.code !== undefined &&
        /^\d{1,4}$/.test(String(node.code).trim()) &&
        multiCred === String(node.code).trim();
      if (!isFailureCodeOnly) {
        pushPart(multiCred);
      }
    }

    // 4. Textual messages, notes, rejection reasons, or URLs
    for (const textKey of [
      'message',
      'msg',
      'note',
      'notes',
      'reason',
      'rejection_reason',
      'error_message',
      'error_description',
      'description',
      'details',
      'result',
      'comment',
      'link',
    ]) {
      const v = node[textKey];
      if (typeof v === 'string') {
        pushPart(v);
      } else if (isPlainRecord(v)) {
        const formatted = formatCredentialRecord(v);
        if (formatted) pushPart(formatted);
        else scanContainer(v, depth + 1);
      }
    }

    // 5. Nested wrapper containers (skip `node.data` when `node` is already an order entry echoing customer inputs)
    const isOrderEntryEchoingInputs =
      (node.order_id !== undefined || entryHasStatusField(node) || node.replay_api !== undefined) &&
      isPlainRecord(node.data) &&
      node.data.status === undefined &&
      node.data.replay_api === undefined &&
      node.data.replay === undefined &&
      node.data.code === undefined &&
      node.data.codes === undefined &&
      node.data.pin === undefined &&
      node.data.serial === undefined;

    for (const wrapKey of ['data', 'order', 'details', 'result']) {
      if (wrapKey === 'data' && isOrderEntryEchoingInputs) continue;
      if (isPlainRecord(node[wrapKey])) {
        scanContainer(node[wrapKey], depth + 1);
      }
    }
  };

  if (entry) scanContainer(entry, 0);
  if (fullPayload && fullPayload !== entry) {
    if (typeof fullPayload === 'string') pushPart(fullPayload);
    else if (isPlainRecord(fullPayload)) {
      for (const topMsgKey of ['message', 'msg', 'response', 'error_message', 'reason', 'replay_api', 'reply']) {
        const v = fullPayload[topMsgKey];
        if (typeof v === 'string') pushPart(v);
      }
    }
  }

  if (parts.length > 0) {
    return parts.join('\n');
  }

  // Fallback on terminal states if provider used custom unexpected keys or plain text
  const isTerminal =
    canonicalStatus === 'completed' ||
    canonicalStatus === 'cancelled' ||
    canonicalStatus === 'refunded' ||
    canonicalStatus === 'failed';
  if (isTerminal) {
    const trimmedRaw = String(rawText || '').trim();
    if (trimmedRaw && !isPureStatusNoise(trimmedRaw) && trimmedRaw !== '{}' && trimmedRaw !== '[]') {
      return trimmedRaw;
    }
  }

  return '';
}

/**
 * Merges site default reply template (from admin settings) with full provider reply
 * without EVER replacing or hiding the actual provider reply/codes.
 */
export function buildOrderFinalNoteWithSiteDefault(
  providerReply: string,
  siteDefaultReply: string,
  fallbackText: string
): string {
  const cleanProv = String(providerReply || '').trim();
  const cleanDef = String(siteDefaultReply || '').trim();
  if (cleanProv && cleanDef) {
    if (cleanProv.includes(cleanDef)) return cleanProv;
    return `${cleanProv}\n\n${cleanDef}`;
  }
  return cleanProv || cleanDef || fallbackText;
}

export function serializeRawProviderResponse(rawText: string, parsedPayload?: unknown): string {
  const clean = String(rawText || '').trim();
  if (clean) return clean.slice(0, 60000);
  if (parsedPayload !== undefined && parsedPayload !== null) {
    try {
      return JSON.stringify(parsedPayload).slice(0, 60000);
    } catch {
      return '';
    }
  }
  return '';
}

export function redactProviderApiToken(text: string, apiToken?: string): string {
  const cleanText = String(text || '');
  const tok = String(apiToken || '').trim();
  if (!cleanText || tok.length < 6) return cleanText;
  return cleanText.split(tok).join('[REDACTED]');
}

export function parseSqliteUtcTimestampMs(ts: unknown): number {
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    return ts > 1e12 ? ts : ts * 1000;
  }
  const raw = String(ts ?? '').trim();
  if (!raw) return NaN;
  if (/^\d{10,13}$/.test(raw)) {
    const n = Number(raw);
    return raw.length >= 13 ? n : n * 1000;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)) {
    const ms = Date.parse(`${raw.slice(0, 19).replace(' ', 'T')}Z`);
    return Number.isFinite(ms) ? ms : NaN;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : NaN;
}

export function formatUtcSqliteTimestamp(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return new Date(safeMs).toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Resolves the authoritative UTC completion/rejection timestamp and total elapsed seconds
 * from provider response metadata (if valid and bounded to [createdAt, now]), or exact transition time.
 */
export function resolveProviderFinalEventTimestamp(opts: {
  entry: Record<string, unknown> | null;
  fullPayload?: unknown;
  createdAt?: unknown;
  canonicalStatus: string;
  nowMs?: number;
}): { completedAtSql: string; eventMs: number; elapsedSec: number } {
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const createdMs = parseSqliteUtcTimestampMs(opts.createdAt);
  const statusLower = String(opts.canonicalStatus || '').toLowerCase();
  const isRejection = ['cancelled', 'canceled', 'refunded', 'failed', 'rejected', 'reject', 'fail'].includes(
    statusLower
  );

  const keys = isRejection
    ? [
        'rejected_at',
        'cancelled_at',
        'canceled_at',
        'failed_at',
        'refunded_at',
        'completed_at',
        'finished_at',
        'done_at',
        'executed_at',
        'processed_at',
        'updated_at',
      ]
    : [
        'completed_at',
        'finished_at',
        'done_at',
        'executed_at',
        'processed_at',
        'delivered_at',
        'updated_at',
      ];

  const containers: Record<string, unknown>[] = [];
  const pushContainer = (val: unknown) => {
    if (isPlainRecord(val)) containers.push(val);
  };
  pushContainer(opts.entry);
  if (opts.entry) {
    pushContainer(opts.entry.data);
    pushContainer(opts.entry.order);
  }
  pushContainer(opts.fullPayload);
  if (isPlainRecord(opts.fullPayload)) {
    pushContainer(opts.fullPayload.data);
    pushContainer(opts.fullPayload.order);
  }

  let resolvedMs: number | null = null;
  for (const container of containers) {
    for (const key of keys) {
      const candidate = container[key];
      if (candidate === undefined || candidate === null || candidate === '') continue;
      const parsedMs = parseSqliteUtcTimestampMs(candidate);
      if (!Number.isFinite(parsedMs)) continue;
      if (parsedMs > nowMs + 60_000) continue;
      if (Number.isFinite(createdMs)) {
        if (parsedMs < createdMs - 2_000) continue;
        resolvedMs = Math.max(createdMs, Math.min(parsedMs, nowMs));
      } else {
        if (parsedMs < nowMs - 30 * 86400 * 1000) continue;
        resolvedMs = Math.min(parsedMs, nowMs);
      }
      break;
    }
    if (resolvedMs !== null) break;
  }

  const eventMs = resolvedMs !== null ? resolvedMs : nowMs;
  const elapsedSec = Number.isFinite(createdMs) ? Math.max(1, Math.round((eventMs - createdMs) / 1000)) : 2;
  return {
    completedAtSql: formatUtcSqliteTimestamp(eventMs),
    eventMs,
    elapsedSec,
  };
}

export function verifyWebhookSecretConstantTime(provided: string, expected: string): boolean {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// =============================================================================
// Catalog Pull Adapters, Pagination, Per-Provider Rate Limiting & 429 Backoff
// =============================================================================

export interface EffectiveRateLimitPolicy {
  providerKey: string;
  rateLimitRpm: number;
  minDelayMs: number;
  effectiveIntervalMs: number;
  maxRetries: number;
  backoffBaseMs: number;
  maxInlineRetryWaitMs: number;
}

export class ProviderRateLimitError extends Error {
  readonly rateLimited = true;
  readonly httpStatus: number;
  readonly retryAfterSec: number;
  readonly attempts: number;
  readonly providerId: number;
  readonly providerName: string;

  constructor(
    message: string,
    opts: {
      httpStatus?: number;
      retryAfterSec?: number;
      attempts?: number;
      providerId?: number;
      providerName?: string;
    } = {}
  ) {
    super(message);
    this.name = 'ProviderRateLimitError';
    this.httpStatus = opts.httpStatus ?? 429;
    this.retryAfterSec = Math.max(1, Math.ceil(Number(opts.retryAfterSec || 15)));
    this.attempts = Math.max(1, Math.floor(Number(opts.attempts || 1)));
    this.providerId = Number(opts.providerId || 0);
    this.providerName = String(opts.providerName || '');
  }
}

export function isProviderRateLimitError(err: unknown): err is ProviderRateLimitError {
  return Boolean(
    err &&
      typeof err === 'object' &&
      ((err as ProviderRateLimitError).rateLimited === true ||
        (err as Error).name === 'ProviderRateLimitError')
  );
}

export function resolveProviderRateLimitPolicy(
  prov: ProviderRecordLike,
  overrides?: {
    rateLimitRpm?: number;
    minDelayMs?: number;
    maxRetries?: number;
    backoffBaseMs?: number;
    maxInlineRetryWaitMs?: number;
  }
): EffectiveRateLimitPolicy {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const ptype = normalizeCanonicalProviderType(prov.provider_type);
  // Conservative defaults to shield Meqdad (mhd-game.com) and similar panels against temporary bans
  const defaultRpm = ptype === 'smm' ? 40 : 30;
  const defaultMinDelay = ptype === 'smm' ? 500 : 750;
  const rateLimitRpm = Math.max(1, Math.min(600, Number(overrides?.rateLimitRpm ?? cfg.rate_limit_rpm ?? defaultRpm)));
  const minDelayMs = Math.max(0, Math.min(30000, Number(overrides?.minDelayMs ?? cfg.min_delay_ms ?? defaultMinDelay)));
  const rpmInterval = Math.ceil(60000 / rateLimitRpm);
  const effectiveIntervalMs = Math.max(minDelayMs, rpmInterval);
  const maxRetries = Math.max(0, Math.min(6, Number(overrides?.maxRetries ?? cfg.max_retries ?? 3)));
  const backoffBaseMs = Math.max(250, Math.min(60000, Number(overrides?.backoffBaseMs ?? cfg.backoff_base_ms ?? 2000)));
  const maxInlineRetryWaitMs = Math.max(
    500,
    Math.min(30000, Number(overrides?.maxInlineRetryWaitMs ?? 8000))
  );

  let hostKey = '';
  try {
    hostKey = new URL(String(prov.api_url || '')).host.toLowerCase();
  } catch {
    hostKey = String(prov.api_url || '').toLowerCase();
  }
  const providerKey = prov.id ? `prov:${prov.id}:${hostKey}` : `host:${hostKey || 'unknown'}`;

  return {
    providerKey,
    rateLimitRpm,
    minDelayMs,
    effectiveIntervalMs,
    maxRetries,
    backoffBaseMs,
    maxInlineRetryWaitMs,
  };
}

export function parseRetryAfterSeconds(headerVal: string | null | undefined, parsedBody?: unknown): number | null {
  const h = String(headerVal || '').trim();
  if (h) {
    if (/^\d+(?:\.\d+)?$/.test(h)) {
      const n = Math.ceil(Number(h));
      if (Number.isFinite(n) && n > 0) return Math.min(3600, n);
    }
    const parsedDate = Date.parse(h);
    if (Number.isFinite(parsedDate)) {
      const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
      if (diffSec > 0) return Math.min(3600, diffSec);
    }
  }
  if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
    const obj = parsedBody as Record<string, unknown>;
    for (const key of ['retry_after', 'retry_after_sec', 'wait_seconds', 'cooldown', 'block_seconds']) {
      const n = Number(obj[key]);
      if (Number.isFinite(n) && n > 0) return Math.min(3600, Math.ceil(n));
    }
    const codeStr = String(obj.code ?? obj.error_code ?? '').trim();
    if (codeStr === '111') {
      // Ahminix / Technorex code 111 = "Try again after 1 minute"
      return 60;
    }
  }
  return null;
}

export function isRateLimitPayloadOrStatus(
  httpStatus: number,
  parsedBody: unknown,
  rawText = ''
): boolean {
  if (httpStatus === 429) return true;
  const bodyObj = isPlainRecord(parsedBody) ? parsedBody : null;
  const codeStr = String(bodyObj?.code ?? bodyObj?.error_code ?? '').trim();
  const msg = String(bodyObj?.message ?? bodyObj?.error ?? bodyObj?.msg ?? rawText ?? '').toLowerCase();
  if (codeStr === '429' || codeStr === '111' || codeStr === '114') return true;
  if (
    msg.includes('too many requests') ||
    msg.includes('rate limit') ||
    msg.includes('ratelimit') ||
    msg.includes('slow down') ||
    msg.includes('try again after 1 minute') ||
    msg.includes('try again after') ||
    msg.includes('temporarily blocked') ||
    msg.includes('حظر مؤقت') ||
    msg.includes('طلبات كثيرة') ||
    msg.includes('تجاوزت الحد')
  ) {
    return true;
  }
  if (httpStatus === 503 && (msg.includes('busy') || msg.includes('throttle') || msg.includes('limit'))) {
    return true;
  }
  return false;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ProviderBucketState {
  tailPromise: Promise<void>;
  lastRequestStartedAt: number;
  cooldownUntilMs: number;
  totalRequests: number;
  totalRetries: number;
  lastErrorAt: number;
}

/**
 * Enforces concurrency=1 serial queue + Token/Min-Interval pacing + Cooldown/Retry-After lock per provider.
 */
export class ProviderRateLimitController {
  private readonly buckets = new Map<string, ProviderBucketState>();

  private getBucket(key: string): ProviderBucketState {
    let b = this.buckets.get(key);
    if (!b) {
      b = {
        tailPromise: Promise.resolve(),
        lastRequestStartedAt: 0,
        cooldownUntilMs: 0,
        totalRequests: 0,
        totalRetries: 0,
        lastErrorAt: 0,
      };
      this.buckets.set(key, b);
    }
    return b;
  }

  getStats(providerKey: string): {
    totalRequests: number;
    totalRetries: number;
    cooldownRemainingSec: number;
  } {
    const b = this.buckets.get(providerKey);
    if (!b) return { totalRequests: 0, totalRetries: 0, cooldownRemainingSec: 0 };
    return {
      totalRequests: b.totalRequests,
      totalRetries: b.totalRetries,
      cooldownRemainingSec: Math.max(0, Math.ceil((b.cooldownUntilMs - Date.now()) / 1000)),
    };
  }

  reset(providerKey?: string): void {
    if (providerKey) this.buckets.delete(providerKey);
    else this.buckets.clear();
  }

  async schedule<T>(
    prov: ProviderRecordLike,
    fn: (attempt: number) => Promise<{
      httpStatus: number;
      retryAfterHeader?: string | null;
      parsedBody: unknown;
      rawText: string;
      value?: T;
    }>,
    opts?: {
      rateLimitRpm?: number;
      minDelayMs?: number;
      maxRetries?: number;
      backoffBaseMs?: number;
      maxInlineRetryWaitMs?: number;
      onWait?: (info: { reason: 'pacing' | 'rate_limit'; waitMs: number; attempt: number }) => void;
    }
  ): Promise<{ value: T; attempts: number; waitedMs: number; policy: EffectiveRateLimitPolicy }> {
    const policy = resolveProviderRateLimitPolicy(prov, opts);
    const bucket = this.getBucket(policy.providerKey);

    let release!: () => void;
    const prev = bucket.tailPromise;
    bucket.tailPromise = new Promise<void>((res) => {
      release = res;
    });

    await prev;
    let totalWaitedMs = 0;

    try {
      const maxAttempts = policy.maxRetries + 1;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const now = Date.now();
        if (bucket.cooldownUntilMs > now) {
          const coolWait = bucket.cooldownUntilMs - now;
          if (coolWait > policy.maxInlineRetryWaitMs) {
            throw new ProviderRateLimitError(
              `المزود (${prov.name || 'API'}) في فترة تهدئة مؤقتة لحمايته من الحظر — يرجى الانتظار ${Math.ceil(coolWait / 1000)} ثانية قبل الاستكمال`,
              {
                httpStatus: 429,
                retryAfterSec: Math.ceil(coolWait / 1000),
                attempts: attempt,
                providerId: prov.id,
                providerName: prov.name,
              }
            );
          }
          opts?.onWait?.({ reason: 'rate_limit', waitMs: coolWait, attempt });
          totalWaitedMs += coolWait;
          await sleepMs(coolWait);
        }

        const sinceLast = Date.now() - bucket.lastRequestStartedAt;
        const pacingWait = bucket.lastRequestStartedAt > 0 ? Math.max(0, policy.effectiveIntervalMs - sinceLast) : 0;
        if (pacingWait > 0) {
          opts?.onWait?.({ reason: 'pacing', waitMs: pacingWait, attempt });
          totalWaitedMs += pacingWait;
          await sleepMs(pacingWait);
        }

        bucket.lastRequestStartedAt = Date.now();
        bucket.totalRequests += 1;

        const res = await fn(attempt);

        if (!isRateLimitPayloadOrStatus(res.httpStatus, res.parsedBody, res.rawText)) {
          return {
            value: res.value as T,
            attempts: attempt,
            waitedMs: totalWaitedMs,
            policy,
          };
        }

        // Detected 429 / rate limit!
        bucket.lastErrorAt = Date.now();
        const headerSec = parseRetryAfterSeconds(res.retryAfterHeader, res.parsedBody);
        const expDelayMs = Math.min(
          60000,
          policy.backoffBaseMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250)
        );
        const recommendedWaitMs = headerSec !== null ? Math.max(expDelayMs, headerSec * 1000) : expDelayMs;
        bucket.cooldownUntilMs = Date.now() + recommendedWaitMs;

        if (attempt >= maxAttempts || recommendedWaitMs > policy.maxInlineRetryWaitMs) {
          const retryAfterSec = Math.max(1, Math.ceil(recommendedWaitMs / 1000));
          throw new ProviderRateLimitError(
            `تم إيقاف السحب مؤقتاً لتفادي الحظر من المزود (${prov.name || 'API'}): تجاوز حد الطلبات (${res.httpStatus || 429}). تم حفظ التقدم ويمكنك الاستكمال بعد ${retryAfterSec} ثانية`,
            {
              httpStatus: res.httpStatus || 429,
              retryAfterSec,
              attempts: attempt,
              providerId: prov.id,
              providerName: prov.name,
            }
          );
        }

        bucket.totalRetries += 1;
        opts?.onWait?.({ reason: 'rate_limit', waitMs: recommendedWaitMs, attempt });
        totalWaitedMs += recommendedWaitMs;
        await sleepMs(recommendedWaitMs);
      }

      throw new ProviderRateLimitError(
        `تعذر متابعة السحب من المزود (${prov.name || 'API'}) بسبب قيود معدل الطلبات المتكررة`,
        {
          httpStatus: 429,
          retryAfterSec: Math.ceil(policy.backoffBaseMs / 1000),
          attempts: policy.maxRetries + 1,
          providerId: prov.id,
          providerName: prov.name,
        }
      );
    } finally {
      release();
    }
  }
}

export const sharedProviderRateLimiter = new ProviderRateLimitController();

export function resolveCatalogProtocolMode(prov: ProviderRecordLike): 'client_api' | 'smm' | 'generic_rest' {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const ptype = normalizeCanonicalProviderType(prov.provider_type);
  if (cfg.protocol_mode && cfg.protocol_mode !== 'auto') {
    return cfg.protocol_mode;
  }
  if (ptype === 'smm') return 'smm';
  if (ptype === 'custom_rest') {
    if (cfg.services_action || (cfg.request_format === 'form' && cfg.create_action)) return 'smm';
    return 'generic_rest';
  }
  if (cfg.services_action) return 'smm';
  if (cfg.catalog_url && !cfg.catalog_url.toLowerCase().includes('/client/api')) {
    return 'generic_rest';
  }
  const cleanUrl = String(prov.api_url || '').trim().toLowerCase();
  if (/\/api\/v\d+\/?$/i.test(cleanUrl)) return 'smm';
  if (/\/v\d+\/orders\/?$/i.test(cleanUrl)) return 'generic_rest';
  return 'client_api';
}

export interface CatalogFetchRequestOptions {
  productsId?: string;
  baseOnly?: boolean;
  categoryId?: string;
  parentId?: string;
  page?: number;
  limit?: number;
  cursor?: string;
  nextPageUrl?: string;
}

export function buildCatalogFetchRequestSpec(
  prov: ProviderRecordLike,
  opts: CatalogFetchRequestOptions = {}
): {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  mode: 'client_api' | 'smm' | 'generic_rest';
  baseRoot: string;
} {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const mode = resolveCatalogProtocolMode(prov);
  const baseRoot = resolveClientApiEndpointRoot(prov);

  if (mode === 'smm') {
    const endpoint = opts.nextPageUrl || cfg.catalog_url || cfg.order_url || prov.api_url;
    const method: 'GET' | 'POST' = cfg.catalog_method === 'GET' ? 'GET' : 'POST';
    const format: 'query' | 'json' | 'form' =
      method === 'GET'
        ? 'query'
        : cfg.request_format === 'json'
          ? 'json'
          : cfg.request_format === 'query'
            ? 'query'
            : 'form';
    const payload: Record<string, unknown> = {
      action: cfg.services_action || 'services',
    };
    if (opts.categoryId) payload.category = opts.categoryId;
    if (opts.page && opts.page > 1) payload[cfg.page_param || 'page'] = opts.page;
    if (opts.limit && cfg.limit_param) payload[cfg.limit_param] = opts.limit;
    if (opts.cursor) payload.cursor = opts.cursor;
    const req = applyProviderAuthHeadersAndParams(prov, new URL(endpoint), method, payload, format);
    return { ...req, mode, baseRoot };
  }

  if (mode === 'generic_rest') {
    let rawEndpoint = opts.nextPageUrl || cfg.catalog_url || prov.api_url;
    const pageNum = Math.max(1, Math.floor(Number(opts.page || 1)));
    const hasPagePlaceholder = /\{page\}/i.test(rawEndpoint);
    const hasCursorPlaceholder = /\{cursor\}/i.test(rawEndpoint);
    const hasLimitPlaceholder = /\{limit\}/i.test(rawEndpoint);

    rawEndpoint = rawEndpoint
      .replace(/\{page\}/gi, String(pageNum))
      .replace(/\{cursor\}/gi, encodeURIComponent(String(opts.cursor || '')))
      .replace(/\{limit\}/gi, String(opts.limit || 100));

    const method: 'GET' | 'POST' = cfg.catalog_method === 'POST' ? 'POST' : 'GET';
    const format: 'query' | 'json' | 'form' =
      method === 'GET'
        ? 'query'
        : cfg.request_format === 'form'
          ? 'form'
          : cfg.request_format === 'query'
            ? 'query'
            : 'json';

    const payload: Record<string, unknown> = {};
    if (opts.categoryId) payload.category_id = opts.categoryId;
    if (opts.parentId) payload.parent_id = opts.parentId;
    if (opts.productsId) payload.products_id = opts.productsId;
    if (opts.cursor && !hasCursorPlaceholder) payload.cursor = opts.cursor;
    if (!opts.nextPageUrl && !hasPagePlaceholder && (pageNum > 1 || cfg.page_param)) {
      payload[cfg.page_param || 'page'] = pageNum;
    }
    if (!opts.nextPageUrl && !hasLimitPlaceholder && opts.limit && cfg.limit_param) {
      payload[cfg.limit_param] = opts.limit;
    }
    const req = applyProviderAuthHeadersAndParams(prov, new URL(rawEndpoint), method, payload, format);
    return { ...req, mode, baseRoot };
  }

  // Client API (`meqdad` / `technorex` / `ahminix`)
  const endpoint = opts.nextPageUrl || cfg.catalog_url || `${baseRoot}/client/api/products`;
  const targetUrl = new URL(endpoint);
  if (opts.productsId && String(opts.productsId).trim()) {
    targetUrl.searchParams.set('products_id', String(opts.productsId).trim());
  }
  if (opts.categoryId && String(opts.categoryId).trim()) {
    targetUrl.searchParams.set('category_id', String(opts.categoryId).trim());
  }
  if (opts.parentId && String(opts.parentId).trim()) {
    targetUrl.searchParams.set('parent_id', String(opts.parentId).trim());
  }
  if (opts.baseOnly) {
    targetUrl.searchParams.set('base', '1');
  }
  const pageNum = Math.max(1, Math.floor(Number(opts.page || 1)));
  if (!opts.nextPageUrl && pageNum > 1) {
    targetUrl.searchParams.set(cfg.page_param || 'page', String(pageNum));
  }
  if (!opts.nextPageUrl && opts.limit && cfg.limit_param) {
    targetUrl.searchParams.set(cfg.limit_param, String(opts.limit));
  }
  if (opts.cursor) {
    targetUrl.searchParams.set('cursor', opts.cursor);
  }
  const method: 'GET' | 'POST' = cfg.catalog_method === 'POST' ? 'POST' : 'GET';
  const format: 'query' | 'json' | 'form' =
    method === 'GET' ? 'query' : cfg.request_format === 'form' ? 'form' : 'json';
  const req = applyProviderAuthHeadersAndParams(prov, targetUrl, method, undefined, format);
  return { ...req, mode, baseRoot };
}

export function buildContentTreeRequestSpec(
  prov: ProviderRecordLike,
  categoryId: string | number = 0
): {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  mode: 'client_api' | 'smm' | 'generic_rest';
  baseRoot: string;
} {
  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const mode = resolveCatalogProtocolMode(prov);
  const baseRoot = resolveClientApiEndpointRoot(prov);
  const catStr = String(categoryId ?? '0').trim() || '0';
  const safeCat = encodeURIComponent(catStr);

  const rawEndpoint = cfg.categories_url
    ? cfg.categories_url.replace(/\{category_id\}|\{id\}/gi, safeCat)
    : `${baseRoot}/client/api/content/${safeCat}`;

  const method: 'GET' | 'POST' = cfg.catalog_method === 'POST' ? 'POST' : 'GET';
  const format: 'query' | 'json' | 'form' =
    method === 'GET' ? 'query' : cfg.request_format === 'form' ? 'form' : 'json';
  const payload =
    cfg.categories_url && !/\{(?:category_id|id)\}/i.test(cfg.categories_url) && catStr !== '0'
      ? { category_id: catStr }
      : undefined;
  const req = applyProviderAuthHeadersAndParams(prov, new URL(rawEndpoint), method, payload, format);
  return { ...req, mode, baseRoot };
}

export interface PaginationNextStep {
  hasMore: boolean;
  nextPage?: number;
  nextCursor?: string;
  nextUrl?: string;
}

/**
 * Inspects provider JSON payloads for standard pagination metadata (`next_page_url`, `meta.last_page`, `next_cursor`, `has_more`, `total_pages`).
 */
export function extractPaginationNextStep(
  payload: unknown,
  currentPage: number,
  currentPageItemCount: number
): PaginationNextStep {
  if (!isPlainRecord(payload) || currentPageItemCount === 0) {
    return { hasMore: false };
  }

  const containers: Record<string, unknown>[] = [payload];
  if (isPlainRecord(payload.meta)) containers.push(payload.meta);
  if (isPlainRecord(payload.pagination)) containers.push(payload.pagination);
  if (isPlainRecord(payload.links)) containers.push(payload.links);
  if (isPlainRecord(payload.data)) {
    containers.push(payload.data);
    if (isPlainRecord(payload.data.meta)) containers.push(payload.data.meta);
    if (isPlainRecord(payload.data.pagination)) containers.push(payload.data.pagination);
  }

  for (const c of containers) {
    for (const urlKey of ['next_page_url', 'nextPageUrl', 'next_url', 'next']) {
      const val = c[urlKey];
      if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
        return { hasMore: true, nextUrl: val.trim(), nextPage: currentPage + 1 };
      }
    }
  }

  for (const c of containers) {
    for (const curKey of ['next_cursor', 'nextCursor', 'cursor']) {
      const val = c[curKey];
      if (typeof val === 'string' && val.trim() && c.has_more !== false) {
        return { hasMore: true, nextCursor: val.trim(), nextPage: currentPage + 1 };
      }
    }
  }

  for (const c of containers) {
    const curPage = Number(c.current_page ?? c.currentPage ?? c.page ?? currentPage);
    const lastPage = Number(c.last_page ?? c.lastPage ?? c.total_pages ?? c.totalPages ?? c.pages);
    if (Number.isFinite(curPage) && Number.isFinite(lastPage) && lastPage > curPage) {
      return { hasMore: true, nextPage: Math.floor(curPage) + 1 };
    }
    if (c.has_more === true || c.hasMore === true || c.has_next === true) {
      return { hasMore: true, nextPage: currentPage + 1 };
    }
  }

  return { hasMore: false };
}

interface CatalogCacheEntry {
  expiresAt: number;
  itemsJson: string;
}

const CATALOG_CACHE_MAX_ENTRIES = 120;
const providerCatalogCache = new Map<string, CatalogCacheEntry>();

export function buildProviderCatalogCacheKey(
  prov: ProviderRecordLike,
  opts: { productsId?: string; baseOnly?: boolean; categoryId?: string; parentId?: string } = {}
): string {
  return JSON.stringify([
    Number(prov.id || 0),
    String(prov.api_url || ''),
    String(prov.provider_type || ''),
    String(prov.auth_type || ''),
    String(prov.auth_config_json || ''),
    String(opts.productsId || ''),
    Boolean(opts.baseOnly),
    String(opts.categoryId || ''),
    String(opts.parentId || ''),
  ]);
}

export function getCachedProviderCatalog<T>(cacheKey: string): T[] | null {
  const hit = providerCatalogCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    providerCatalogCache.delete(cacheKey);
    return null;
  }
  try {
    return JSON.parse(hit.itemsJson) as T[];
  } catch {
    providerCatalogCache.delete(cacheKey);
    return null;
  }
}

export function setCachedProviderCatalog<T>(cacheKey: string, items: T[], ttlMs = 90_000): void {
  if (providerCatalogCache.size >= CATALOG_CACHE_MAX_ENTRIES) {
    const firstKey = providerCatalogCache.keys().next().value;
    if (firstKey !== undefined) providerCatalogCache.delete(firstKey);
  }
  providerCatalogCache.set(cacheKey, {
    expiresAt: Date.now() + Math.max(1000, ttlMs),
    itemsJson: JSON.stringify(items),
  });
}

export function invalidateProviderCatalogCache(providerId?: number): void {
  if (!providerId) {
    providerCatalogCache.clear();
    return;
  }
  const needle = `[${Number(providerId)},`;
  for (const key of providerCatalogCache.keys()) {
    if (key.startsWith(needle)) {
      providerCatalogCache.delete(key);
    }
  }
}

// =============================================================================
// Extensible Programmer Registry & Provider Presets (Zero-Config Auto-Binding)
// =============================================================================

export interface ProgrammerRegistryEntry {
  key: 'meqdad' | 'technorex' | 'ahminix';
  labelAr: string;
  labelEn: string;
  placeholderUrl: string;
  /** Whether trailing `/api` in base URL (e.g. https://mhd-game.com/api) is preserved before `/client/api/*` */
  preserveApiPath: boolean;
  /** Whether status "accept" immediately marks order completed */
  acceptCompletesOrder: boolean;
  auth_type: ProviderAuthTypeValue;
  auth_config: ProviderProtocolConfig;
}

/**
 * Central extensible registry of supported programmer integrations.
 * To add a new programmer in the future, append one entry here with its
 * internal rules — the Admin UI will automatically show only the programmer name.
 */
export const PROGRAMMER_REGISTRY: Record<'meqdad' | 'technorex' | 'ahminix', ProgrammerRegistryEntry> = {
  meqdad: {
    key: 'meqdad',
    labelAr: 'مقداد',
    labelEn: 'Meqdad',
    placeholderUrl: 'https://mhd-game.com/api',
    preserveApiPath: true,
    acceptCompletesOrder: false,
    auth_type: 'api_token',
    auth_config: {
      protocol_mode: 'client_api',
      create_method: 'GET',
      status_method: 'GET',
      catalog_method: 'GET',
      request_format: 'query',
      status_id_param: 'orders',
      rate_limit_rpm: 30,
      min_delay_ms: 750,
    },
  },
  technorex: {
    key: 'technorex',
    labelAr: 'تيكنو ريكس',
    labelEn: 'Technorex',
    placeholderUrl: 'https://api.alfaore-store.com',
    preserveApiPath: false,
    acceptCompletesOrder: true,
    auth_type: 'api_token',
    auth_config: {
      protocol_mode: 'client_api',
      create_method: 'GET',
      status_method: 'GET',
      catalog_method: 'GET',
      request_format: 'query',
      status_id_param: 'orders',
      rate_limit_rpm: 30,
      min_delay_ms: 750,
    },
  },
  ahminix: {
    key: 'ahminix',
    labelAr: 'أحمينكس',
    labelEn: 'Ahminix',
    placeholderUrl: 'https://api.example.com',
    preserveApiPath: false,
    acceptCompletesOrder: true,
    auth_type: 'api_token',
    auth_config: {
      protocol_mode: 'client_api',
      create_method: 'GET',
      status_method: 'GET',
      catalog_method: 'GET',
      request_format: 'query',
      status_id_param: 'orders',
      rate_limit_rpm: 30,
      min_delay_ms: 750,
    },
  },
};

export interface ProviderPresetDefinition {
  key: CanonicalProviderType;
  labelAr: string;
  labelEn: string;
  placeholderUrl: string;
  auth_type: ProviderAuthTypeValue;
  auth_config: ProviderProtocolConfig;
}

export const PROVIDER_PRESETS: Record<CanonicalProviderType, ProviderPresetDefinition> = {
  auto: {
    key: 'auto',
    labelAr: 'كشف تلقائي (Auto-Detect)',
    labelEn: 'Auto-Detect',
    placeholderUrl: 'https://mhd-game.com/api',
    auth_type: 'api_token',
    auth_config: {
      protocol_mode: 'auto',
      rate_limit_rpm: 30,
      min_delay_ms: 750,
    },
  },
  meqdad: {
    key: 'meqdad',
    labelAr: PROGRAMMER_REGISTRY.meqdad.labelAr,
    labelEn: PROGRAMMER_REGISTRY.meqdad.labelEn,
    placeholderUrl: PROGRAMMER_REGISTRY.meqdad.placeholderUrl,
    auth_type: PROGRAMMER_REGISTRY.meqdad.auth_type,
    auth_config: { ...PROGRAMMER_REGISTRY.meqdad.auth_config },
  },
  ahminix: {
    key: 'ahminix',
    labelAr: PROGRAMMER_REGISTRY.ahminix.labelAr,
    labelEn: PROGRAMMER_REGISTRY.ahminix.labelEn,
    placeholderUrl: PROGRAMMER_REGISTRY.ahminix.placeholderUrl,
    auth_type: PROGRAMMER_REGISTRY.ahminix.auth_type,
    auth_config: { ...PROGRAMMER_REGISTRY.ahminix.auth_config },
  },
  technorex: {
    key: 'technorex',
    labelAr: PROGRAMMER_REGISTRY.technorex.labelAr,
    labelEn: PROGRAMMER_REGISTRY.technorex.labelEn,
    placeholderUrl: PROGRAMMER_REGISTRY.technorex.placeholderUrl,
    auth_type: PROGRAMMER_REGISTRY.technorex.auth_type,
    auth_config: { ...PROGRAMMER_REGISTRY.technorex.auth_config },
  },
  smm: {
    key: 'smm',
    labelAr: 'SMM Panel قياسي',
    labelEn: 'SMM Panel Standard',
    placeholderUrl: 'https://smm-provider.example/api/v2',
    auth_type: 'api_token',
    auth_config: {
      protocol_mode: 'smm',
      create_method: 'POST',
      status_method: 'POST',
      catalog_method: 'POST',
      request_format: 'form',
      create_action: 'add',
      status_action: 'status',
      services_action: 'services',
      status_id_param: 'order',
      service_param: 'service',
      qty_param: 'quantity',
      param_name: 'key',
      rate_limit_rpm: 40,
      min_delay_ms: 500,
    },
  },
  custom_rest: {
    key: 'custom_rest',
    labelAr: 'REST / بطاقات مخصص',
    labelEn: 'Custom REST / Cards',
    placeholderUrl: 'https://api.vendor.example/v1/orders',
    auth_type: 'bearer',
    auth_config: {
      protocol_mode: 'generic_rest',
      create_method: 'POST',
      status_method: 'GET',
      catalog_method: 'GET',
      request_format: 'json',
      status_id_param: 'order_id',
      rate_limit_rpm: 30,
      min_delay_ms: 750,
    },
  },
};

/**
 * Applies preset protocol/auth defaults for a chosen provider type without clobbering
 * explicit developer overrides unless `overwriteProtocolFields` is true.
 */
export function applyProviderPresetDefaults(
  rawProviderType: unknown,
  rawAuthType?: unknown,
  rawAuthConfig?: unknown,
  opts: { overwriteProtocolFields?: boolean } = {}
): {
  provider_type: CanonicalProviderType;
  auth_type: ProviderAuthTypeValue;
  auth_config: ProviderProtocolConfig;
} {
  const providerType = normalizeCanonicalProviderType(rawProviderType);
  const preset = PROVIDER_PRESETS[providerType] || PROVIDER_PRESETS.meqdad;
  const currentCfg = parseProviderProtocolConfig(rawAuthConfig);

  const rawAuthStr = String(rawAuthType ?? '').trim().toLowerCase();
  const hasExplicitNonDefaultAuth =
    Boolean(rawAuthStr) &&
    (SUPPORTED_PROVIDER_AUTH_TYPES_LIST as readonly string[]).includes(rawAuthStr) &&
    rawAuthStr !== 'api_token';

  let authType: ProviderAuthTypeValue = preset.auth_type;
  if (!opts.overwriteProtocolFields && hasExplicitNonDefaultAuth) {
    authType = rawAuthStr as ProviderAuthTypeValue;
  } else if (
    !opts.overwriteProtocolFields &&
    rawAuthStr &&
    (SUPPORTED_PROVIDER_AUTH_TYPES_LIST as readonly string[]).includes(rawAuthStr) &&
    providerType !== 'custom_rest'
  ) {
    authType = rawAuthStr as ProviderAuthTypeValue;
  }

  if (opts.overwriteProtocolFields) {
    const preservedDevExtras: Partial<ProviderProtocolConfig> = {};
    if (currentCfg.webhook_secret) preservedDevExtras.webhook_secret = currentCfg.webhook_secret;
    if (currentCfg.rate_limit_rpm !== undefined) preservedDevExtras.rate_limit_rpm = currentCfg.rate_limit_rpm;
    if (currentCfg.min_delay_ms !== undefined) preservedDevExtras.min_delay_ms = currentCfg.min_delay_ms;
    return {
      provider_type: providerType,
      auth_type: authType,
      auth_config: parseProviderProtocolConfig({
        ...preset.auth_config,
        ...preservedDevExtras,
      }),
    };
  }

  return {
    provider_type: providerType,
    auth_type: authType,
    auth_config: parseProviderProtocolConfig({
      ...preset.auth_config,
      ...currentCfg,
    }),
  };
}

export function isSafeExternalHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(String(url || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^fe80:/i.test(host) ||
      /^f[cd]/i.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface NormalizedProviderProfileResult {
  status: string;
  balance: number;
  currency: string;
  user_display: string;
  email: string;
  raw_user: unknown;
  fetched_at: string;
  ok: boolean;
  detected_protocol?: string;
  error?: string;
}

export interface AutoDetectProviderResult {
  detected: boolean;
  provider_type: CanonicalProviderType;
  auth_type: ProviderAuthTypeValue;
  auth_config: ProviderProtocolConfig;
  profile: NormalizedProviderProfileResult;
  matched_strategy: string;
}

function formatUtcTimestampNow(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function parseUserAndBalanceFromProfilePayload(
  payload: unknown,
  fallbackHost = ''
): { balance: number; currency: string; user_display: string; email: string; raw_user: unknown; status: string } | null {
  if (!isPlainRecord(payload)) return null;
  const statusUpper = String(payload.status || '').trim().toUpperCase();
  if (statusUpper === 'ERROR' || payload.ok === false || payload.success === false) {
    return null;
  }
  const hasAnyErrorOnly = Boolean(payload.error && payload.balance === undefined && payload.balance_usd === undefined);
  if (hasAnyErrorOnly) return null;

  const container = isPlainRecord(payload.data)
    ? payload.data
    : isPlainRecord(payload.account)
      ? payload.account
      : payload;

  const rawBalCandidate =
    container.balance ??
    container.balance_usd ??
    container.wallet_balance ??
    container.wallet ??
    container.credit ??
    payload.balance ??
    payload.balance_usd ??
    payload.wallet_balance;
  const hasBalance = rawBalCandidate !== undefined && rawBalCandidate !== null && rawBalCandidate !== '';
  const hasUser =
    container.user !== undefined ||
    container.email !== undefined ||
    container.username !== undefined ||
    payload.user !== undefined ||
    payload.email !== undefined ||
    statusUpper === 'OK';

  if (!hasBalance && !hasUser) return null;

  const rawUser = container.user ?? payload.user ?? null;
  let userDisplay = '';
  let email = '';

  if (typeof rawUser === 'string') {
    userDisplay = rawUser.trim();
    if (userDisplay.includes('@')) email = userDisplay;
  } else if (isPlainRecord(rawUser)) {
    email = String(rawUser.email || container.email || payload.email || '').trim();
    userDisplay = String(
      rawUser.full_name ||
        rawUser.name ||
        rawUser.username ||
        rawUser.email ||
        (rawUser.id !== undefined ? `#${rawUser.id}` : '')
    ).trim();
  } else {
    email = String(container.email || payload.email || '').trim();
    userDisplay = String(
      container.username || container.name || payload.username || payload.name || email || fallbackHost || ''
    ).trim();
  }

  const numBal = Number(rawBalCandidate ?? 0);
  return {
    status: String(payload.status || container.status || 'OK').trim() || 'OK',
    balance: Number.isFinite(numBal) ? numBal : 0,
    currency: String(container.currency || payload.currency || 'USD').trim() || 'USD',
    user_display: userDisplay || fallbackHost,
    email,
    raw_user: rawUser,
  };
}

async function fetchWithShortTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 5500
): Promise<{ ok: boolean; status: number; rawText: string; parsed: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const rawText = await res.text().catch(() => '');
    const parsed = parseRawProviderBody(rawText);
    return { ok: res.ok, status: res.status, rawText, parsed };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchConfiguredProviderProfile(
  prov: ProviderRecordLike,
  opts: {
    isSafeUrl?: (u: string) => boolean;
    translateError?: (code: unknown, msg: string, ptype: string) => string;
  } = {}
): Promise<NormalizedProviderProfileResult> {
  const safeCheck = opts.isSafeUrl || isSafeExternalHttpUrl;
  if (!prov.api_url || !safeCheck(prov.api_url)) {
    throw new Error(`رابط المزوّد (${prov.name || 'API'}) غير صالح أو محظور`);
  }

  const cfg = parseProviderProtocolConfig(prov.auth_config_json);
  const mode = resolveCatalogProtocolMode(prov);
  const baseRoot = resolveClientApiEndpointRoot(prov);
  const hostLabel = (() => {
    try {
      return new URL(prov.api_url).hostname;
    } catch {
      return '';
    }
  })();

  if (mode === 'smm') {
    const endpoint = cfg.status_url || cfg.catalog_url || cfg.order_url || prov.api_url;
    const method: 'GET' | 'POST' = cfg.status_method === 'GET' ? 'GET' : 'POST';
    const format: 'query' | 'json' | 'form' =
      method === 'GET'
        ? 'query'
        : cfg.request_format === 'json'
          ? 'json'
          : cfg.request_format === 'query'
            ? 'query'
            : 'form';
    const req = applyProviderAuthHeadersAndParams(
      prov,
      new URL(endpoint),
      method,
      { action: 'balance' },
      format
    );
    const res = await fetchWithShortTimeout(req.url, {
      method: req.method,
      headers: req.headers,
      ...(req.body !== undefined ? { body: req.body } : {}),
    });
    const parsedProfile = parseUserAndBalanceFromProfilePayload(res.parsed, hostLabel);
    if (!res.ok || !parsedProfile) {
      const errObj = isPlainRecord(res.parsed) ? res.parsed : {};
      const msg = String(errObj.error || errObj.message || '');
      throw new Error(msg || `تعذر جلب رصيد SMM من ${prov.name || 'المزوّد'} (HTTP ${res.status})`);
    }
    return {
      ...parsedProfile,
      fetched_at: formatUtcTimestampNow(),
      ok: true,
      detected_protocol: 'smm',
    };
  }

  if (mode === 'generic_rest') {
    const candidates = Array.from(
      new Set(
        [
          cfg.status_url && !/\{(?:id|order_id|external_order_id|uuid|order_uuid)\}/i.test(cfg.status_url)
            ? cfg.status_url
            : '',
          `${baseRoot}/api/profile`,
          `${baseRoot}/v1/profile`,
          `${baseRoot}/api/balance`,
        ].filter((u) => Boolean(u) && safeCheck(u))
      )
    );
    let lastErr = '';
    for (const ep of candidates) {
      const req = applyProviderAuthHeadersAndParams(prov, new URL(ep), 'GET', undefined, 'query');
      const res = await fetchWithShortTimeout(req.url, { method: 'GET', headers: req.headers }).catch(() => null);
      if (!res) continue;
      const parsedProfile = parseUserAndBalanceFromProfilePayload(res.parsed, hostLabel);
      if (res.ok && parsedProfile) {
        return {
          ...parsedProfile,
          fetched_at: formatUtcTimestampNow(),
          ok: true,
          detected_protocol: 'custom_rest',
        };
      }
      if (isPlainRecord(res.parsed)) {
        lastErr = String(res.parsed.message || res.parsed.error || lastErr);
      }
    }
    throw new Error(lastErr || `تعذر جلب معلومات REST من ${prov.name || 'المزوّد'}`);
  }

  // Default: Client API (/client/api/profile)
  const targetUrl = new URL(`${baseRoot}/client/api/profile`);
  const req = applyProviderAuthHeadersAndParams(prov, targetUrl, 'GET', undefined, 'query');
  const res = await fetchWithShortTimeout(req.url, { method: 'GET', headers: req.headers });
  const parsedObj = isPlainRecord(res.parsed) ? res.parsed : null;
  const parsedProfile = parseUserAndBalanceFromProfilePayload(parsedObj, hostLabel);
  if (!res.ok || !parsedProfile) {
    const rawErr = parsedObj ? String(parsedObj.message || parsedObj.error || '') : '';
    const errCode = parsedObj ? (parsedObj.code ?? parsedObj.error_code ?? '') : '';
    const translated = opts.translateError
      ? opts.translateError(errCode, rawErr, String(prov.provider_type || 'meqdad'))
      : rawErr;
    throw new Error(translated || `تعذر جلب معلومات المزوّد ${prov.name || ''} (HTTP ${res.status})`);
  }
  return {
    ...parsedProfile,
    fetched_at: formatUtcTimestampNow(),
    ok: true,
    detected_protocol: normalizeCanonicalProviderType(prov.provider_type),
  };
}

interface ProbeStrategy {
  label: string;
  providerType: CanonicalProviderType;
  authType: ProviderAuthTypeValue;
  protocolMode: 'client_api' | 'smm' | 'generic_rest';
  url: string;
  method: 'GET' | 'POST';
  format: 'query' | 'json' | 'form';
  payload?: Record<string, unknown>;
  configPatch: Partial<ProviderProtocolConfig>;
  fallbackCatalogCheck?: boolean;
}

/**
 * Smart Auto-Detect & Profile Fetcher:
 * Tests standard API patterns (Client API api-token / Bearer / X-API-Key / ?token, SMM Panel v2, Custom REST)
 * against the given URL + API key and persists the winning configuration automatically on first valid response.
 */
export async function autoDetectAndFetchProviderProfile(
  prov: ProviderRecordLike,
  opts: {
    forceAutoDetect?: boolean;
    isSafeUrl?: (u: string) => boolean;
    translateError?: (code: unknown, msg: string, ptype: string) => string;
  } = {}
): Promise<AutoDetectProviderResult> {
  const safeCheck = opts.isSafeUrl || isSafeExternalHttpUrl;
  const cleanUrl = String(prov.api_url || '').trim().replace(/\/+$/, '');
  if (!cleanUrl || !safeCheck(cleanUrl)) {
    throw new Error(`رابط المزوّد (${prov.name || 'API'}) غير صالح أو محظور`);
  }

  const rawPtype = normalizeCanonicalProviderType(prov.provider_type);
  const existingCfg = parseProviderProtocolConfig(prov.auth_config_json);
  const existingAuth = (String(prov.auth_type || 'api_token').toLowerCase() as ProviderAuthTypeValue) || 'api_token';
  const baseRoot = resolveClientApiBaseRoot(cleanUrl);
  const endpointRoot = resolveClientApiEndpointRoot(prov);
  const cleanWithoutClientApi = cleanUrl.replace(
    /\/client\/api(?:\/(?:products|profile|check|content(?:\/[^/?#]*)?|newOrder.*))?$/i,
    ''
  );
  const originRoot = (() => {
    try {
      return new URL(cleanUrl).origin;
    } catch {
      return baseRoot;
    }
  })();
  const hostLabel = (() => {
    try {
      return new URL(cleanUrl).hostname;
    } catch {
      return '';
    }
  })();

  const hasCustomDevConfig = Boolean(
    existingCfg.order_url ||
      existingCfg.status_url ||
      existingCfg.catalog_url ||
      existingCfg.categories_url ||
      existingAuth === 'basic' ||
      existingAuth === 'hmac' ||
      existingAuth === 'custom_headers'
  );

  // If developer explicitly locked custom endpoints/auth and didn't ask for auto-detect, honor exact config directly
  if (!opts.forceAutoDetect && rawPtype !== 'auto' && hasCustomDevConfig) {
    const profile = await fetchConfiguredProviderProfile(prov, opts);
    return {
      detected: false,
      provider_type: rawPtype,
      auth_type: existingAuth,
      auth_config: existingCfg,
      profile,
      matched_strategy: 'explicit_custom_config',
    };
  }

  const preservedDevExtras: Partial<ProviderProtocolConfig> = {};
  if (existingCfg.webhook_secret) preservedDevExtras.webhook_secret = existingCfg.webhook_secret;
  if (existingCfg.rate_limit_rpm !== undefined) preservedDevExtras.rate_limit_rpm = existingCfg.rate_limit_rpm;
  if (existingCfg.min_delay_ms !== undefined) preservedDevExtras.min_delay_ms = existingCfg.min_delay_ms;
  if (existingCfg.max_pages !== undefined) preservedDevExtras.max_pages = existingCfg.max_pages;

  const candidateRootsOrder =
    rawPtype === 'meqdad'
      ? [endpointRoot, cleanWithoutClientApi, baseRoot, originRoot]
      : [baseRoot, originRoot, cleanWithoutClientApi];
  const uniqueClientRoots = Array.from(
    new Set(candidateRootsOrder.map((r) => String(r || '').replace(/\/+$/, '')).filter((r) => Boolean(r) && safeCheck(r)))
  );

  const clientApiEntries = uniqueClientRoots.map((root) => ({
    root,
    profileUrl: `${root}/client/api/profile`,
    productsUrl: `${root}/client/api/products`,
  }));

  const smmEndpointUrls = Array.from(
    new Set(
      [
        /\/api(?:\/v\d+)?$/i.test(cleanUrl) ? cleanUrl : `${baseRoot}/api/v2`,
        cleanUrl,
        `${originRoot}/api/v2`,
      ].filter((u) => Boolean(u) && safeCheck(u))
    )
  );
  const restCandidateUrls = Array.from(
    new Set(
      [
        /\/(?:api|v\d+)/i.test(cleanUrl) ? `${cleanUrl}/profile` : '',
        /\/(?:api|v\d+)/i.test(cleanUrl) ? `${cleanUrl}/balance` : '',
        /\/(?:api|v\d+)/i.test(cleanUrl) ? cleanUrl : '',
        `${baseRoot}/api/profile`,
        `${baseRoot}/v1/profile`,
        `${baseRoot}/api/balance`,
        `${baseRoot}/v1/balance`,
        `${originRoot}/api/profile`,
      ].filter((u) => Boolean(u) && safeCheck(u))
    )
  );

  const clientTypeForWin: CanonicalProviderType =
    rawPtype === 'technorex' || rawPtype === 'ahminix' ? rawPtype : 'meqdad';
  const isExplicitClientProgrammer =
    rawPtype === 'meqdad' || rawPtype === 'technorex' || rawPtype === 'ahminix';

  const clientStrategies: ProbeStrategy[] = [];
  for (const entry of clientApiEntries) {
    clientStrategies.push({
      label: `client_api:api_token:${entry.profileUrl}`,
      providerType: clientTypeForWin,
      authType: 'api_token',
      protocolMode: 'client_api',
      url: entry.profileUrl,
      method: 'GET',
      format: 'query',
      configPatch: {
        ...PROVIDER_PRESETS[clientTypeForWin].auth_config,
        api_base_root: entry.root,
      },
    });
    if (!isExplicitClientProgrammer) {
      clientStrategies.push(
        {
          label: `client_api:bearer:${entry.profileUrl}`,
          providerType: clientTypeForWin,
          authType: 'bearer',
          protocolMode: 'client_api',
          url: entry.profileUrl,
          method: 'GET',
          format: 'query',
          configPatch: {
            ...PROVIDER_PRESETS[clientTypeForWin].auth_config,
            api_base_root: entry.root,
          },
        },
        {
          label: `client_api:x_api_key:${entry.profileUrl}`,
          providerType: clientTypeForWin,
          authType: 'x_api_key',
          protocolMode: 'client_api',
          url: entry.profileUrl,
          method: 'GET',
          format: 'query',
          configPatch: {
            ...PROVIDER_PRESETS[clientTypeForWin].auth_config,
            api_base_root: entry.root,
            header_name: existingCfg.header_name || 'X-API-Key',
          },
        },
        {
          label: `client_api:query_body:${entry.profileUrl}`,
          providerType: clientTypeForWin,
          authType: 'query_body',
          protocolMode: 'client_api',
          url: entry.profileUrl,
          method: 'GET',
          format: 'query',
          configPatch: {
            ...PROVIDER_PRESETS[clientTypeForWin].auth_config,
            api_base_root: entry.root,
            param_name: existingCfg.param_name || 'token',
          },
        }
      );
    }
  }
  // Fallback Client API products probe in case /profile is disabled on a valid Client API host
  for (const entry of clientApiEntries) {
    if (safeCheck(entry.productsUrl)) {
      clientStrategies.push({
        label: `client_api:products_probe:${entry.productsUrl}`,
        providerType: clientTypeForWin,
        authType: 'api_token',
        protocolMode: 'client_api',
        url: entry.productsUrl,
        method: 'GET',
        format: 'query',
        configPatch: {
          ...PROVIDER_PRESETS[clientTypeForWin].auth_config,
          api_base_root: entry.root,
        },
        fallbackCatalogCheck: true,
      });
    }
  }

  const smmStrategies: ProbeStrategy[] = [];
  for (const smmUrl of smmEndpointUrls) {
    smmStrategies.push(
      {
        label: `smm:post_form:${smmUrl}`,
        providerType: 'smm',
        authType: 'api_token',
        protocolMode: 'smm',
        url: smmUrl,
        method: 'POST',
        format: 'form',
        payload: { action: 'balance' },
        configPatch: {
          ...PROVIDER_PRESETS.smm.auth_config,
          order_url: smmUrl,
          status_url: smmUrl,
          catalog_url: smmUrl,
        },
      },
      {
        label: `smm:get_query:${smmUrl}`,
        providerType: 'smm',
        authType: 'api_token',
        protocolMode: 'smm',
        url: smmUrl,
        method: 'GET',
        format: 'query',
        payload: { action: 'balance' },
        configPatch: {
          ...PROVIDER_PRESETS.smm.auth_config,
          order_url: smmUrl,
          status_url: smmUrl,
          catalog_url: smmUrl,
          create_method: 'GET',
          status_method: 'GET',
          catalog_method: 'GET',
          request_format: 'query',
        },
      }
    );
  }

  const restStrategies: ProbeStrategy[] = [];
  for (const restUrl of restCandidateUrls) {
    restStrategies.push(
      {
        label: `rest:bearer:${restUrl}`,
        providerType: 'custom_rest',
        authType: 'bearer',
        protocolMode: 'generic_rest',
        url: restUrl,
        method: 'GET',
        format: 'query',
        configPatch: {
          ...PROVIDER_PRESETS.custom_rest.auth_config,
        },
      },
      {
        label: `rest:x_api_key:${restUrl}`,
        providerType: 'custom_rest',
        authType: 'x_api_key',
        protocolMode: 'generic_rest',
        url: restUrl,
        method: 'GET',
        format: 'query',
        configPatch: {
          ...PROVIDER_PRESETS.custom_rest.auth_config,
          header_name: existingCfg.header_name || 'X-API-Key',
        },
      }
    );
  }

  // Order candidates based on explicit programmer choice or URL shape
  let orderedStrategies: ProbeStrategy[];
  const looksLikeSmmUrl = /\/api\/v\d+\/?$/i.test(cleanUrl) || cleanUrl.toLowerCase().includes('smm');
  const looksLikeRestUrl = /\/v\d+(?:\/(?:orders|profile|balance))?\/?$/i.test(cleanUrl);

  if (isExplicitClientProgrammer) {
    // Honor the selected programmer (`meqdad`, `technorex`, `ahminix`) strictly without mutating protocol type
    orderedStrategies = clientStrategies;
  } else if (rawPtype === 'smm' || (rawPtype === 'auto' && looksLikeSmmUrl)) {
    orderedStrategies = [...smmStrategies, ...clientStrategies, ...restStrategies];
  } else if (rawPtype === 'custom_rest' || (rawPtype === 'auto' && looksLikeRestUrl)) {
    orderedStrategies = [...restStrategies, ...clientStrategies, ...smmStrategies];
  } else {
    // Interleave primary strategies across Client API, SMM v2, and REST first so auto-detect never starves on unusual URLs
    const primaryProbes = [
      clientStrategies[0],
      smmStrategies[0],
      restStrategies[0],
      ...clientStrategies.slice(1),
      ...smmStrategies.slice(1),
      ...restStrategies.slice(1),
    ].filter(Boolean) as ProbeStrategy[];
    const seenLabels = new Set<string>();
    orderedStrategies = primaryProbes.filter((s) => {
      if (seenLabels.has(s.label)) return false;
      seenLabels.add(s.label);
      return true;
    });
  }

  let bestAuthError = '';
  let lastNetworkError = '';
  const maxProbes = Math.min(orderedStrategies.length, 18);

  for (let i = 0; i < maxProbes; i += 1) {
    const strat = orderedStrategies[i];
    const probeProv: ProviderRecordLike = {
      ...prov,
      provider_type: strat.providerType,
      auth_type: strat.authType,
      auth_config_json: JSON.stringify(strat.configPatch),
    };

    try {
      const req = applyProviderAuthHeadersAndParams(
        probeProv,
        new URL(strat.url),
        strat.method,
        strat.payload,
        strat.format
      );
      const res = await fetchWithShortTimeout(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
      });

      if (strat.fallbackCatalogCheck) {
        const hasCatalogArray =
          Array.isArray(res.parsed) ||
          (isPlainRecord(res.parsed) &&
            (Array.isArray(res.parsed.products) ||
              Array.isArray(res.parsed.data) ||
              Array.isArray(res.parsed.items)));
        if (res.ok && hasCatalogArray) {
          const mergedCfg = parseProviderProtocolConfig({
            ...strat.configPatch,
            ...preservedDevExtras,
          });
          return {
            detected: true,
            provider_type: strat.providerType,
            auth_type: strat.authType,
            auth_config: mergedCfg,
            profile: {
              status: 'OK',
              balance: 0,
              currency: 'USD',
              user_display: hostLabel || prov.name || 'API',
              email: '',
              raw_user: null,
              fetched_at: formatUtcTimestampNow(),
              ok: true,
              detected_protocol: strat.providerType,
            },
            matched_strategy: strat.label,
          };
        }
        continue;
      }

      const parsedProfile = parseUserAndBalanceFromProfilePayload(res.parsed, hostLabel);
      if (res.ok && parsedProfile) {
        const mergedCfg = parseProviderProtocolConfig({
          ...strat.configPatch,
          ...preservedDevExtras,
        });
        return {
          detected: true,
          provider_type: strat.providerType,
          auth_type: strat.authType,
          auth_config: mergedCfg,
          profile: {
            ...parsedProfile,
            fetched_at: formatUtcTimestampNow(),
            ok: true,
            detected_protocol: strat.providerType,
          },
          matched_strategy: strat.label,
        };
      }

      // Track structured authentication errors from recognized API endpoints
      if (isPlainRecord(res.parsed)) {
        const errCode = res.parsed.code ?? res.parsed.error_code ?? '';
        const errMsg = String(res.parsed.message || res.parsed.error || '');
        if ((res.status === 401 || res.status === 403 || String(res.parsed.status || '').toUpperCase() === 'ERROR') && (errMsg || errCode)) {
          const translated = opts.translateError
            ? opts.translateError(errCode, errMsg, strat.providerType)
            : errMsg;
          if (!bestAuthError) bestAuthError = translated;
        }
      } else if (res.status === 401 || res.status === 403) {
        if (!bestAuthError) bestAuthError = `فشل التحقق من مفتاح API (${res.status})`;
      }
    } catch (err) {
      lastNetworkError = (err as Error)?.message || lastNetworkError;
    }
  }

  throw new Error(
    bestAuthError ||
      lastNetworkError ||
      `تعذر التعرف التلقائي أو الاتصال بالمزوّد (${prov.name || prov.api_url}) — تحقق من الرابط ومفتاح API`
  );
}


