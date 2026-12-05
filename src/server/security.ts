import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : EPHEMERAL_SESSION_SECRET;
}

export function hashSecret(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function verifySecretHash(plain: string, expectedHexHash: string): boolean {
  const actualHex = hashSecret(plain);
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHexHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generateGatewayCode(): string {
  const num = crypto.randomInt(100000, 999999);
  return `GW-${num}`;
}

export function generateDeviceToken(): string {
  return `gw_${crypto.randomBytes(24).toString('base64url')}`;
}

export function generateClientApiKey(): { rawKey: string; prefix: string; hash: string } {
  const rawKey = `sms_live_${crypto.randomBytes(24).toString('base64url')}`;
  return {
    rawKey,
    prefix: rawKey.slice(0, 16),
    hash: hashSecret(rawKey),
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function verifyConfiguredAdminPassword(password: string, configuredPassword: string): boolean {
  const a = Buffer.from(hashSecret(password), 'hex');
  const b = Buffer.from(hashSecret(configuredPassword), 'hex');
  return crypto.timingSafeEqual(a, b);
}

export function signAdminToken(ttlMs = 12 * 60 * 60 * 1000): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'admin',
      iat: Date.now(),
      exp: Date.now() + ttlMs,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    if (parsed.sub !== 'admin' || typeof parsed.exp !== 'number') return false;
    return parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export function isDisallowedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o))) return true;
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true; // Multicast & reserved/broadcast
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe80:') || lower.startsWith('ff')) return true;
    if (lower.startsWith('::ffff:')) {
      return isDisallowedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

export function validateWebhookUrl(rawUrl: string): { valid: boolean; url?: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: false, error: 'Webhook URL cannot be empty.' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid webhook URL syntax.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Webhook URL must use http or https.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Webhook URL cannot contain embedded credentials.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.arpa') ||
    hostname === 'metadata.google.internal'
  ) {
    return { valid: false, error: 'Webhook URL host is not allowed.' };
  }

  const bareHost = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
  if (net.isIP(bareHost) && isDisallowedIp(bareHost)) {
    return { valid: false, error: 'Webhook URL cannot target private or loopback IP addresses.' };
  }

  return { valid: true, url: parsed.toString() };
}

export async function verifyResolvedWebhookHost(urlStr: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  const bareHost = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;

  if (net.isIP(bareHost)) {
    return !isDisallowedIp(bareHost);
  }

  try {
    const records = await dns.lookup(bareHost, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => !isDisallowedIp(rec.address));
  } catch {
    return false;
  }
}

export async function dispatchWebhook(webhookUrl: string, payload: Record<string, unknown>): Promise<void> {
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid || !check.url) return;

  const isPublic = await verifyResolvedWebhookHost(check.url);
  if (!isPublic) {
    console.warn('Webhook delivery blocked: target resolved to a disallowed IP address.');
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    await fetch(check.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'SIM-SMS-Gateway-Webhook/1.0',
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (err) {
    console.warn('Webhook delivery failed:', err instanceof Error ? err.message : 'Unknown error');
  } finally {
    clearTimeout(timer);
  }
}

const rateBuckets = new Map<string, number[]>();
const MAX_RATE_BUCKETS = 10_000;

export function checkRateLimit(bucketKey: string, maxPerMin: number): { allowed: boolean; remaining: number } {
  const now = Date.now();
  const windowStart = now - 60_000;

  if (rateBuckets.size >= MAX_RATE_BUCKETS) {
    for (const [key, timestamps] of rateBuckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > windowStart);
      if (fresh.length === 0) {
        rateBuckets.delete(key);
      } else {
        rateBuckets.set(key, fresh);
      }
    }
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
    }
  }

  const existing = rateBuckets.get(bucketKey) ?? [];
  const recent = existing.filter((ts) => ts > windowStart);

  if (recent.length >= maxPerMin) {
    rateBuckets.set(bucketKey, recent);
    return { allowed: false, remaining: 0 };
  }

  recent.push(now);
  rateBuckets.set(bucketKey, recent);
  return { allowed: true, remaining: Math.max(0, maxPerMin - recent.length) };
}
