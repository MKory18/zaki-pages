import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';

const key = /^[0-9a-f]{64}$/i.test(config.appKey) ? Buffer.from(config.appKey, 'hex') : createHash('sha256').update(config.appKey).digest();

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('hex')}:${c.getAuthTag().toString('hex')}:${body.toString('hex')}`;
}

export function decrypt(sealed: string): string {
  const [v, iv, tag, body] = sealed.split(':');
  if (v !== 'v1') throw new Error('unknown secret version');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
  d.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([d.update(Buffer.from(body, 'hex')), d.final()]).toString('utf8');
}

export const secretHint = (s: string) => (s.length <= 4 ? '••••' : `••••${s.slice(-3)}`);
export const hmac = (secret: string | Buffer, data: string) => createHmac('sha256', secret).update(data).digest('hex');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function domainToken(workspaceId: string, host: string): string {
  return `zaki-verify-${hmac(key, `domain:${workspaceId}:${host}`).slice(0, 32)}`;
}

export function signPreview(pageId: string, ttlMs = 10 * 60_000): string {
  const exp = Date.now() + ttlMs;
  return `${exp}.${hmac(key, `preview:${pageId}:${exp}`).slice(0, 40)}`;
}

export function checkPreview(pageId: string, token: string): boolean {
  const [exp, sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, hmac(key, `preview:${pageId}:${exp}`).slice(0, 40));
}

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  return `s1:${salt.toString('hex')}:${scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [v, salt, hash] = stored.split(':');
  if (v !== 's1') return false;
  return timingSafeEqual(Buffer.from(hash, 'hex'), scryptSync(pw, Buffer.from(salt, 'hex'), 32, { N: 16384, r: 8, p: 1 }));
}
