// Encryption of sensitive HR profile fields (bank, PAN, UAN, DOB, address, phone, emergency contact).
// AES-256-GCM with a dedicated key HR_DATA_KEY (32 bytes, base64), never derived from JWT_SECRET, so rotating the login
// secret can't destroy HR data. Each blob is bound to its user id (GCM associated data), so a blob copied onto another
// person's row fails to decrypt. A missing/wrong key or damaged blob is an error, never "empty": saving then would wipe data.
import crypto from 'crypto';

const VERSION = 'v1';

export class HrKeyError extends Error {}

function key(): Buffer {
  const raw = process.env.HR_DATA_KEY || '';
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new HrKeyError('HR_DATA_KEY is not set to a 32-byte base64 key');
  if (process.env.JWT_SECRET && raw === process.env.JWT_SECRET) throw new HrKeyError('HR_DATA_KEY must differ from JWT_SECRET');
  return k;
}

export function hrKeyConfigured(): boolean {
  try { key(); return true; } catch { return false; }
}

const aad = (userId: number) => Buffer.from(`hr-profile:${userId}`);

export function encryptSensitive(userId: number, data: Record<string, string | null>): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(aad(userId));
  const ct = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return [VERSION, ...[iv, c.getAuthTag(), ct].map((b) => b.toString('base64'))].join('.');
}

export function decryptSensitive(userId: number, stored: string | null | undefined): Record<string, string | null> {
  if (!stored) return {};
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== VERSION || !ct) throw new HrKeyError('Unrecognised HR data format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAAD(aad(userId));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  try { return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8')); }
  catch { throw new HrKeyError('HR data could not be decrypted (wrong key or damaged value)'); }
}

// HR files (documents, expense receipts): the same key; each file bound to its own stored name, so a file swapped onto
// another record fails to decrypt. Layout: "HRF1" | iv (12) | tag (16) | ciphertext.
const FILE_MAGIC = Buffer.from('HRF1');
export function encryptFile(name: string, data: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(`hr-file:${name}`));
  const ct = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([FILE_MAGIC, iv, c.getAuthTag(), ct]);
}
export function decryptFile(name: string, blob: Buffer): Buffer {
  if (blob.length < 32 || !blob.subarray(0, 4).equals(FILE_MAGIC)) throw new HrKeyError('Unrecognised HR file format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), blob.subarray(4, 16));
  d.setAAD(Buffer.from(`hr-file:${name}`));
  d.setAuthTag(blob.subarray(16, 32));
  try { return Buffer.concat([d.update(blob.subarray(32)), d.final()]); }
  catch { throw new HrKeyError('HR file could not be decrypted (wrong key or damaged file)'); }
}
