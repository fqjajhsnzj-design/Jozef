import crypto from 'node:crypto';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    if (!storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split(':');
    if (parts[0] === 'scrypt' && parts.length === 3) {
      const [, salt, originalHex] = parts;
      if (!salt || !originalHex) return false;
      const derivedBuffer = crypto.scryptSync(password, salt, 64);
      const originalBuffer = Buffer.from(originalHex, 'hex');
      if (derivedBuffer.length !== originalBuffer.length) {
        return false;
      }
      return crypto.timingSafeEqual(derivedBuffer, originalBuffer);
    }
    if (parts[0] === 'pbkdf2' && (parts.length === 3 || parts.length === 4)) {
      const iterations = parts.length === 4 ? Number(parts[1]) : 100000;
      const salt = parts.length === 4 ? parts[2] : parts[1];
      const originalHex = parts.length === 4 ? parts[3] : parts[2];
      if (!salt || !originalHex || !Number.isFinite(iterations) || iterations <= 0) return false;
      const originalBuffer = Buffer.from(originalHex, 'hex');
      const derivedBuffer = crypto.pbkdf2Sync(password, salt, iterations, originalBuffer.length || 32, 'sha256');
      if (derivedBuffer.length !== originalBuffer.length) {
        return false;
      }
      return crypto.timingSafeEqual(derivedBuffer, originalBuffer);
    }
    return false;
  } catch {
    return false;
  }
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashToken(token: string): string {
  const secret = process.env.SESSION_SECRET || 'jozef-card-default-session-hmac';
  return crypto.createHmac('sha256', secret).update(token).digest('hex');
}

export function generateApiToken(): string {
  return `ex_live_${crypto.randomBytes(24).toString('hex')}`;
}

export function generateOrderCode(): string {
  const num = crypto.randomInt(100000, 999999);
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `EX-${num}-${suffix}`;
}
