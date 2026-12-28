'use client';
import { useState } from 'react';
import { ActionButton, Sheet } from './dialogs';
import { useAction } from '@/lib/client';
import { EMPLOYMENT, LEAVE, POSITION } from '@/lib/labels';

const STATUS: Record<string, string> = { active: 'ใช้งานอยู่', suspended: 'พักใช้', left: 'ย้ายหรือลาออก', invited: 'ยังไม่สมัคร' };
type P = { id: string; employee_no: string; full_name: string; nickname: string | null; position: string; employment_type: string; funding_source: string | null; can_be_incharge: boolean; is_senior: boolean; is_orientation: boolean; takes_shifts: boolean; status: string };

export function InviteBox({ invite }: { invite: { code: string; expires: string; expired: boolean } | null }) {
  const { run, busy, error } = useAction();
  return <section className="card stack"><div className="row between wrap"><div><h2>รหัสเชิญเข้าหอ</h2>{invite && !invite.expired ? <p><b className="b num" style={{ fontSize: '1.375rem', letterSpacing: '.06em' }}>{invite.code}</b><span className="small muted" style={{ display: 'block' }}>ใช้ได้ถึง {invite.expires}</span></p> : <p className="muted">ไม่มีรหัสที่ใช้ได้</p>}</div>
    <button className="btn sm" disabled={busy} onClick={() => run('ward/invite')}>สร้างรหัสใหม่</button></div>{error && <p className="note bad">{error}</p>}</section>;
}

export function LeaveBox({ people }: { people: { id: string; name: string }[] }) {
  const { run, busy, error } = useAction(), [msg, setMsg] = useState<number | null>(null);
  return <details className="fold card"><summary>บันทึกวันลา</summary><form className="stack" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; setMsg(null); run('ward/leaves', Object.fromEntries(new FormData(form)), { done: (r) => { setMsg(r.collisions); form.reset(); } }); }}>
    <div className="grid2"><label className="field"><span>ใคร</span><select name="userId" required defaultValue=""><option value="" disabled>เลือกชื่อ</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="field"><span>ประเภท</span><select name="type">{Object.entries(LEAVE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="field"><span>ตั้งแต่</span><input type="date" name="from" required /></label><label className="field"><span>ถึง</span><input type="date" name="to" required /></label></div>
    {error && <p role="alert" className="note bad">{error}</p>}{msg !== null && <p role="status" className={`note ${msg ? 'warn' : 'ok'}`}>{msg ? `บันทึกแล้ว แต่ชนกับเวร ${msg} ผลัด ต้องจัดคนแทน` : 'บันทึกวันลาแล้ว'}</p>}
    <button className="btn primary" disabled={busy}>บันทึกวันลา</button></form></details>;
}

export function AddMember() {
  const [open, setOpen] = useState(false), { run, busy, error } = useAction();
  return <><button className="btn sm" onClick={() => setOpen(true)}>เพิ่มรายชื่อ</button><Sheet open={open} onClose={() => setOpen(false)} title="เพิ่มรายชื่อ">
    <form className="stack" onSubmit={(e) => { e.preventDefault(); run('ward/members', Object.fromEntries(new FormData(e.currentTarget)), { done: () => setOpen(false) }); }}><p className="muted">ใส่ตารางเวรให้ได้ทันที เจ้าตัวสมัครด้วยรหัสพนักงานนี้ภายหลัง</p>
      <label className="field"><span>รหัสพนักงาน</span><input name="employee_no" required /></label><label className="field"><span>ชื่อ-สกุล</span><input name="full_name" required /></label>
      <label className="field"><span>ตำแหน่ง</span><select name="position">{Object.entries(POSITION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label><label className="field"><span>ประเภทการจ้าง</span><select name="employment_type">{Object.entries(EMPLOYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      {error && <p role="alert" className="note bad">{error}</p>}<button className="btn primary" disabled={busy}>เพิ่ม</button></form></Sheet></>;
}

export function MemberRow({ p, head, me, roles }: { p: P; head: boolean; me: boolean; roles: { id: string; role: string; label: string; fixed: boolean }[] }) {
  const [open, setOpen] = useState(false), { run, busy, error } = useAction(), [grant, setGrant] = useState('');
  const tags = [p.can_be_incharge && 'หัวหน้าเวรได้', p.is_senior && 'อาวุโส', p.is_orientation && 'ปฐมนิเทศ', ...roles.map((r) => r.label)].filter(Boolean);
  const body = <><span className="grow"><b className="b">{p.full_name}</b>{p.nickname && ` (${p.nickname})`}<span className="small muted" style={{ display: 'block' }}>{p.takes_shifts && `${p.position} `}{p.employee_no}{tags.length > 0 && ` · ${tags.join(', ')}`}</span></span>{p.status !== 'active' && <span className="pill off">{STATUS[p.status]}</span>}</>;
  if (!head) return <div className="row">{body}</div>;
  return <><button onClick={() => setOpen(true)}>{body}</button><Sheet open={open} onClose={() => setOpen(false)} title={p.full_name}>
    <form className="stack" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); run('ward/members', { id: p.id, ...Object.fromEntries([...f].filter(([k]) => !['can_be_incharge', 'is_senior', 'is_orientation', 'takes_shifts'].includes(k))), can_be_incharge: f.has('can_be_incharge'), is_senior: f.has('is_senior'), is_orientation: f.has('is_orientation'), takes_shifts: f.has('takes_shifts') }, { done: () => setOpen(false) }); }}>
      <div className="grid2"><label className="field"><span>ชื่อ-สกุล</span><input name="full_name" defaultValue={p.full_name} required /></label><label className="field"><span>ชื่อเล่น</span><input name="nickname" defaultValue={p.nickname ?? ''} /></label>
        <label className="field"><span>ตำแหน่ง</span><select name="position" defaultValue={p.position}>{Object.entries(POSITION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label><label className="field"><span>ประเภทการจ้าง</span><select name="employment_type" defaultValue={p.employment_type}>{Object.entries(EMPLOYMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>แหล่งเงิน</span><input name="funding_source" defaultValue={p.funding_source ?? ''} /></label>{p.status !== 'invited' && !me && <label className="field"><span>สถานะ</span><select name="status" defaultValue={p.status}>{['active', 'suspended', 'left'].map((s) => <option key={s} value={s}>{STATUS[s]}</option>)}</select></label>}</div>
      <label className="check"><input type="checkbox" name="takes_shifts" defaultChecked={p.takes_shifts} /><span>ขึ้นเวรในหอนี้<span className="small muted" style={{ display: 'block' }}>เอาออกสำหรับคนที่ใช้แค่ระบบ เช่น ฝ่ายการเงิน</span></span></label>
      <label className="check"><input type="checkbox" name="can_be_incharge" defaultChecked={p.can_be_incharge} /><span>เป็นหัวหน้าเวรได้</span></label><label className="check"><input type="checkbox" name="is_senior" defaultChecked={p.is_senior} /><span>นับเป็นพยาบาลอาวุโสของผลัด</span></label><label className="check"><input type="checkbox" name="is_orientation" defaultChecked={p.is_orientation} /><span>อยู่ในช่วงปฐมนิเทศหรือทดลองงาน</span></label>
      {error && <p role="alert" className="note bad">{error}</p>}<button className="btn primary" disabled={busy}>บันทึก</button></form>
    {p.status === 'active' && !me && <div className="stack part">
      {!roles.some((r) => r.fixed) && <div><ActionButton small pin label="ลืมรหัสผ่านหรือ PIN" title={`ให้ ${p.full_name} ตั้งบัญชีใหม่`} path="ward/members/reset" body={{ id: p.id }} done="ล้างบัญชีแล้ว"><p>บัญชีเดิมใช้ไม่ได้ทันที เจ้าตัวต้องสมัครใหม่ด้วยรหัสเชิญของหอ แล้วคุณยืนยันตัวอีกครั้ง ตารางเวรและประวัติคงเดิม</p></ActionButton></div>}
      <h3>สิทธิ์เพิ่มเติม</h3>{roles.map((r) => <div key={r.id} className="row between"><span>{r.label}</span>{!r.fixed && <button className="btn sm" disabled={busy} onClick={() => run('ward/roles/revoke', { id: r.id })}>ถอนสิทธิ์</button>}</div>)}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); run('ward/roles', { userId: p.id, ...Object.fromEntries(new FormData(e.currentTarget)) }, { done: () => setGrant('') }); }}>
        <select name="role" aria-label="ให้สิทธิ์" value={grant} onChange={(e) => setGrant(e.target.value)}><option value="">ให้สิทธิ์…</option><option value="ward_head">รักษาการหัวหน้าหอ</option><option value="scheduler">ผู้จัดตารางเวร</option><option value="finance">ฝ่ายการเงิน</option></select>
        {grant && <><div className="grid2"><label className="field"><span>ตั้งแต่</span><input type="date" name="from" /><small>เว้นว่าง = วันนี้</small></label><label className="field"><span>ถึง</span><input type="date" name="to" required={grant === 'ward_head'} /></label></div><button className="btn" disabled={busy}>ให้สิทธิ์</button></>}</form></div>}
  </Sheet></>;
}
