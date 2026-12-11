import crypto from 'node:crypto';

export const DEFAULT_R2_ACCOUNT_ID = '97f0b677431b98e91f4ceeb90c31856e';
export const DEFAULT_R2_BUCKET_NAME = 'josef-card-media';
export const DEFAULT_R2_S3_ENDPOINT =
  'https://97f0b677431b98e91f4ceeb90c31856e.r2.cloudflarestorage.com';
export const DEFAULT_D1_DATABASE_NAME = 'josef-card-db';
export const DEFAULT_D1_DATABASE_ID = '603de2f1-7008-4919-a399-997d6ad17721';

export interface R2RuntimeConfig {
  accountId: string;
  bucketName: string;
  s3Endpoint: string;
  publicUrl: string;
  accessKeyId: string;
  secretAccessKey: string;
  apiToken: string;
  s3Configured: boolean;
}

function sanitizeHttpUrl(raw: string, fallback = ''): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed || /[\s[\]()]/.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // ignore malformed URL
  }
  return fallback;
}

export function getR2Config(): R2RuntimeConfig {
  const accountId = (process.env.R2_ACCOUNT_ID || DEFAULT_R2_ACCOUNT_ID).trim();
  const bucketName = (process.env.R2_BUCKET_NAME || DEFAULT_R2_BUCKET_NAME).trim();
  const s3Endpoint = sanitizeHttpUrl(
    process.env.R2_S3_ENDPOINT || DEFAULT_R2_S3_ENDPOINT,
    DEFAULT_R2_S3_ENDPOINT
  );
  const publicUrl = sanitizeHttpUrl(process.env.R2_PUBLIC_URL || '', '');
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const apiToken = (process.env.R2_API_TOKEN || '').trim();

  return {
    accountId,
    bucketName,
    s3Endpoint,
    publicUrl,
    accessKeyId,
    secretAccessKey,
    apiToken,
    s3Configured: Boolean(accountId && bucketName && s3Endpoint && accessKeyId && secretAccessKey),
  };
}

export function isR2S3Configured(): boolean {
  return getR2Config().s3Configured;
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function normalizeR2Key(rawKey: string): string {
  const segments = String(rawKey || '')
    .trim()
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    throw new Error('Invalid R2 object key');
  }
  return segments.join('/');
}

function buildSignedR2Request(
  method: 'GET' | 'HEAD' | 'PUT',
  objectKey: string,
  payload: Buffer | null = null,
  extraHeaders: Record<string, string> = {}
): { url: string; headers: Record<string, string> } {
  const cfg = getR2Config();
  if (!cfg.s3Configured) {
    throw new Error('Cloudflare R2 S3 credentials are not configured');
  }

  const safeKey = normalizeR2Key(objectKey);
  const endpointUrl = new URL(cfg.s3Endpoint);
  const pathSegments = [cfg.bucketName, ...safeKey.split('/')].map(encodeRfc3986);
  const canonicalUri = `/${pathSegments.join('/')}`;
  const fullUrl = `${endpointUrl.origin}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const payloadHash = sha256Hex(payload ?? Buffer.alloc(0));

  const canonicalHeaders =
    `host:${endpointUrl.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: fullUrl,
    headers: {
      Host: endpointUrl.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: authorization,
      ...extraHeaders,
    },
  };
}

export async function uploadObjectToR2(
  objectKey: string,
  bytes: Buffer,
  contentType: string,
  cacheControl = 'public, max-age=31536000, immutable'
): Promise<{ ok: boolean; key: string; publicUrl: string }> {
  const cfg = getR2Config();
  const safeKey = normalizeR2Key(objectKey);
  const signed = buildSignedR2Request('PUT', safeKey, bytes, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(bytes),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`R2 upload failed (${res.status}): ${errText.slice(0, 200)}`);
    }
    const publicUrl = cfg.publicUrl ? `${cfg.publicUrl}/${safeKey}` : `/${safeKey}`;
    return { ok: true, key: safeKey, publicUrl };
  } finally {
    clearTimeout(timer);
  }
}

export async function getObjectFromR2(
  objectKey: string
): Promise<{ body: Buffer; contentType: string; etag?: string; cacheControl?: string } | null> {
  if (!isR2S3Configured()) return null;
  const safeKey = normalizeR2Key(objectKey);
  const signed = buildSignedR2Request('GET', safeKey, null);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(signed.url, {
      method: 'GET',
      headers: signed.headers,
      signal: controller.signal,
    });
    if (res.status === 404 || !res.ok) {
      return null;
    }
    const arrBuf = await res.arrayBuffer();
    return {
      body: Buffer.from(arrBuf),
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      etag: res.headers.get('etag') || undefined,
      cacheControl: res.headers.get('cache-control') || undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
