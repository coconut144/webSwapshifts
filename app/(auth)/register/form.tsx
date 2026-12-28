'use client';
import { useState } from 'react';
import { api } from '@/lib/client';

export function RegisterForm() {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  return (
    <form className="stack" onSubmit={async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)); setBusy(true); setError('');
      try {
        if (f.password !== f.password2) throw new Error('รหัสผ่านสองช่องไม่ตรงกัน');
        await api('auth/register', { ...f, privacy: f.privacy === 'on' }); location.href = '/pending';
      } catch (x: any) { setError(x.message); setBusy(false); }
    }}>
      <label className="field"><span>รหัสเชิญของหอ</span><input name="invite" required autoCapitalize="characters" autoComplete="off" /><small>ขอจากหัวหน้าหอหรือผู้จัดตารางเวร</small></label>
      <label className="field"><span>รหัสพนักงาน</span><input name="employeeNo" required autoComplete="username" /></label>
      <label className="field"><span>ชื่อ-สกุล</span><input name="fullName" required autoComplete="name" /></label>
      <label className="field"><span>ชื่อเล่น</span><input name="nickname" autoComplete="nickname" /><small>เพื่อนในหอเห็นชื่อนี้บนกระดานเวร</small></label>
      <label className="field"><span>รหัสผ่าน</span><input name="password" type="password" minLength={10} required autoComplete="new-password" /><small>อย่างน้อย 10 ตัวอักษร</small></label>
      <label className="field"><span>รหัสผ่านอีกครั้ง</span><input name="password2" type="password" minLength={10} required autoComplete="new-password" /></label>
      <label className="field"><span>PIN 6 หลัก</span><input name="pin" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} required autoComplete="off" /><small>ใช้แทนลายเซ็นทุกครั้งที่รับเวรหรือลงนาม ห้ามบอกใคร</small></label>
      <label className="check"><input type="checkbox" name="privacy" required /><span>อ่านและรับทราบ <a href="/privacy" target="_blank">ประกาศความเป็นส่วนตัว</a></span></label>
      {error && <p role="alert" className="note bad">{error}</p>}
      <button className="btn primary" disabled={busy}>{busy ? 'กำลังสมัคร…' : 'สมัคร'}</button>
    </form>
  );
}
