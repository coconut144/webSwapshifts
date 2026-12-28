'use client';
import { useState } from 'react';
import { useAction } from '@/lib/client';

export function Credentials() {
  const { run, busy, error } = useAction(), [ok, setOk] = useState(false);
  return <details className="card fold"><summary>เปลี่ยนรหัสผ่านหรือ PIN</summary>
    <form className="stack" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; setOk(false); run('me/credentials', Object.fromEntries(new FormData(f)), { refresh: false, done: () => { setOk(true); f.reset(); } }); }}>
      <label className="field"><span>รหัสผ่านปัจจุบัน</span><input name="current" type="password" autoComplete="current-password" required /></label>
      <label className="field"><span>รหัสผ่านใหม่</span><input name="password" type="password" autoComplete="new-password" minLength={10} /><small>เว้นว่างถ้าไม่เปลี่ยน</small></label>
      <label className="field"><span>PIN ใหม่ 6 หลัก</span><input name="pin" type="password" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="off" /><small>เว้นว่างถ้าไม่เปลี่ยน</small></label>
      {error && <p role="alert" className="note bad">{error}</p>}{ok && <p role="status" className="note ok">เปลี่ยนแล้ว</p>}<button className="btn" disabled={busy}>บันทึก</button></form></details>;
}
