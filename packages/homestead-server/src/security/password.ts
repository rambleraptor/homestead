/**
 * Password validation policy shared across `/api/setup`, user creation, and
 * password-change routes. Password hashing (Argon2id) and timing-safe
 * verification are delegated to `myhomestead/homestead`.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_BYTES = 128;

export type PasswordCheck = { ok: true; password: string } | { ok: false; error: string };

export function validatePassword(password: unknown): PasswordCheck {
  if (typeof password !== 'string' || password === '') {
    return { ok: false, error: 'password is required' };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, error: `password must be at least ${MIN_PASSWORD_LENGTH} characters` };
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return { ok: false, error: `password must be at most ${MAX_PASSWORD_BYTES} bytes` };
  }
  if (password.trim() === '') {
    return { ok: false, error: 'password must not be entirely whitespace' };
  }
  return { ok: true, password };
}
