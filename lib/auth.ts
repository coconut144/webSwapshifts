import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { asSystem } from './db';
import { hashSecret, newToken, sha256, verifySecret } from './crypto';
import { ApiError } from './errors';

const COOKIE = 'sid';
const SHARED_IDLE_MIN = 10;
const PERSONAL_DAYS = 30;

export type Role = 'ward_head' | 'scheduler' | 'finance';
export type User = {
  id: string; ward_id: string; hospital_id: string; full_name: string; nickname: string | null; employee_no: string;
  position: string; status: string; shared_device: boolean; takes_shifts: boolean; notify_scope: string; roles: Role[]; ward_name: string; hospital_name: string;
};

/** เข้าโดยไม่ใส่รหัส: เฉพาะ next dev + DEMO_MODE + ฐานข้อมูลในเครื่อง build ที่ใช้จริงไม่มีทางเปิดได้ */
export const demoMode = () =>
  process.env.NODE_ENV !== 'production' && process.env.DEMO_MODE === '1' && ['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL ?? 'postgres://x').hostname);

export const getUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  return asSystem(async (q) => {
    const h = sha256(token);
    const [s] = await q<User & { stale: boolean }>(
      `select u.id, u.ward_id, u.hospital_id, u.full_name, u.nickname, u.employee_no, u.position, u.status, u.takes_shifts, u.notify_scope, s.shared_device,
              w.name ward_name, h.name hospital_name, s.last_seen_at < now() - interval '30 seconds' stale,
              array(select distinct r.role from app.user_roles r where r.user_id = u.id and r.ward_id = u.ward_id
                    and app.today() >= r.valid_from and (r.valid_to is null or app.today() <= r.valid_to)) roles
       from app.sessions s join app.users u on u.id = s.user_id join app.wards w on w.id = u.ward_id join app.hospitals h on h.id = u.hospital_id
       where s.token_hash = $1 and s.expires_at > now() and u.status in ('active','pending')
         and (not s.shared_device or s.last_seen_at > now() - make_interval(mins => $2))`, [h, SHARED_IDLE_MIN]);
    if (!s) return null;
    if (s.stale) await q('update app.sessions set last_seen_at = now() where token_hash = $1', [h]);
    return s;
  });
});

export async function requireUser(...roles: Role[]): Promise<User> {
  const u = await getUser();
  if (!u) redirect('/login');
  if (u.status !== 'active') redirect('/pending');
  if (roles.length && !roles.some((r) => u.roles.includes(r))) redirect('/');
  return u;
}

export async function startSession(userId: string, shared: boolean, secure: boolean) {
  const token = newToken();
  await asSystem((q) => q(`insert into app.sessions (token_hash, user_id, shared_device, expires_at) values ($1, $2, $3, now() + $4::interval)`,
    [sha256(token), userId, shared, shared ? '12 hours' : `${PERSONAL_DAYS} days`]));
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure, path: '/', ...(shared ? {} : { maxAge: PERSONAL_DAYS * 86400 }),
  });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await asSystem((q) => q('delete from app.sessions where token_hash = $1', [sha256(token)]));
  jar.delete(COOKIE);
}

let dummy: Promise<string> | undefined;

export async function login(employeeNo: string, password: string): Promise<string> {
  const rows = await asSystem((q) => q(`select u.id, c.password_hash, c.login_locked_until > now() locked from app.users u
    join app.user_credentials c on c.user_id = u.id where u.employee_no = $1 and u.status in ('active','pending')`, [employeeNo]));
  if (!rows.length) await verifySecret(password, await (dummy ??= hashSecret('x'))); // เวลาเท่ากันไม่ว่ามีบัญชีหรือไม่
  for (const r of rows) {
    if (r.locked) throw new ApiError(429, 'ใส่รหัสผิดหลายครั้ง รอ 15 นาทีแล้วลองใหม่');
    if (await verifySecret(password, r.password_hash)) {
      await asSystem((q) => q('update app.user_credentials set failed_logins = 0, login_locked_until = null where user_id = $1', [r.id]));
      return r.id;
    }
    await asSystem((q) => q(`update app.user_credentials set failed_logins = case when failed_logins >= 7 then 0 else failed_logins + 1 end,
      login_locked_until = case when failed_logins >= 7 then now() + interval '15 minutes' end where user_id = $1`, [r.id]));
  }
  throw new ApiError(401, 'รหัสพนักงานหรือรหัสผ่านไม่ถูกต้อง');
}

/** ยืนยันตัวอีกครั้งก่อนลงนามหรืออนุมัติ */
export async function verifyPin(userId: string, pin: unknown) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw new ApiError(422, 'ใส่ PIN 6 หลัก');
  const [r] = await asSystem((q) => q('select pin_hash, pin_locked_until > now() locked from app.user_credentials where user_id = $1', [userId]));
  if (!r) throw new ApiError(403, 'บัญชีนี้ยังไม่ได้ตั้ง PIN');
  if (r.locked) throw new ApiError(429, 'ใส่ PIN ผิดหลายครั้ง รอ 15 นาทีแล้วลองใหม่');
  const ok = await verifySecret(pin, r.pin_hash);
  await asSystem((q) => q(ok ? 'update app.user_credentials set failed_pins = 0, pin_locked_until = null where user_id = $1 and failed_pins > 0'
    : `update app.user_credentials set failed_pins = case when failed_pins >= 4 then 0 else failed_pins + 1 end,
       pin_locked_until = case when failed_pins >= 4 then now() + interval '15 minutes' end where user_id = $1`, [userId]));
  if (!ok) throw new ApiError(422, 'PIN ไม่ถูกต้อง');
}

export async function register(p: { invite: string; employeeNo: string; fullName: string; nickname: string; password: string; pin: string }) {
  const [ph, pinh] = await Promise.all([hashSecret(p.password), hashSecret(p.pin)]);
  return asSystem(async (q) => {
    const [w] = await q(`select w.id, w.hospital_id from app.ward_invites i join app.wards w on w.id = i.ward_id where i.code = $1 and i.expires_at > now()`, [p.invite.toUpperCase()]);
    if (!w) throw new ApiError(422, 'รหัสเชิญไม่ถูกต้องหรือหมดอายุ ขอรหัสใหม่จากหัวหน้าหอ');
    const [old] = await q('select u.id, u.ward_id, u.status, exists (select 1 from app.user_credentials c where c.user_id = u.id) has_account from app.users u where u.hospital_id = $1 and u.employee_no = $2 for update of u', [w.hospital_id, p.employeeNo]);
    let id = old?.id;
    if (old) {
      if (old.has_account || !['invited', 'pending', 'active'].includes(old.status) || old.ward_id !== w.id) throw new ApiError(409, 'รหัสพนักงานนี้มีบัญชีแล้ว ให้เข้าสู่ระบบหรือติดต่อหัวหน้าหอ');
      await q(`update app.users set status = 'pending', nickname = coalesce(nullif($2, ''), nickname), privacy_ack_at = now() where id = $1`, [id, p.nickname]);
    } else {
      [{ id }] = await q(`insert into app.users (hospital_id, ward_id, employee_no, full_name, nickname, status, privacy_ack_at)
        values ($1, $2, $3, $4, nullif($5, ''), 'pending', now()) returning id`, [w.hospital_id, w.id, p.employeeNo, p.fullName, p.nickname]);
    }
    await q('insert into app.user_credentials (user_id, password_hash, pin_hash) values ($1, $2, $3)', [id, ph, pinh]);
    await q(`select app._notify_heads($1, 'มีคนขอเข้าหอ', $2, '/ward/members', false)`, [w.id, `${p.fullName} รอยืนยันตัวตน`]);
    return id as string;
  });
}

export async function changeCredentials(userId: string, current: string, password: string | null, pin: string | null) {
  const [c] = await asSystem((q) => q('select u.employee_no from app.users u where u.id = $1', [userId]));
  if ((await login(c.employee_no, current)) !== userId) throw new ApiError(401, 'รหัสผ่านปัจจุบันไม่ถูกต้อง');
  const ph = password ? await hashSecret(password) : null, pinh = pin ? await hashSecret(pin) : null;
  const token = (await cookies()).get(COOKIE)?.value ?? '';
  await asSystem(async (q) => {
    await q('update app.user_credentials set password_hash = coalesce($2, password_hash), pin_hash = coalesce($3, pin_hash), updated_at = now() where user_id = $1', [userId, ph, pinh]);
    if (ph) await q('delete from app.sessions where user_id = $1 and token_hash <> $2', [userId, sha256(token)]); // เครื่องอื่นต้องเข้าใหม่
  });
}
