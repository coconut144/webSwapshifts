import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const derive = (s: string, salt: Buffer) =>
  new Promise<Buffer>((ok, no) => scrypt(s.normalize('NFKC'), salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(k))));

export async function hashSecret(secret: string) {
  const salt = randomBytes(16);
  return `s1$${salt.toString('base64')}$${(await derive(secret, salt)).toString('base64')}`;
}

export async function verifySecret(secret: string, stored: string) {
  const [v, salt, key] = stored.split('$');
  if (v !== 's1' || !salt || !key) return false;
  return timingSafeEqual(await derive(secret, Buffer.from(salt, 'base64')), Buffer.from(key, 'base64'));
}

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');
