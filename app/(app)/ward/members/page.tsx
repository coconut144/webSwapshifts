import { LeaveBox, MemberRow, AddMember, InviteBox } from '@/components/members';
import { ActionButton } from '@/components/dialogs';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { dMed, stamp } from '@/lib/format';
import { LEAVE, ROLE } from '@/lib/labels';

export const metadata = { title: 'สมาชิกและวันลา' };
export default async function Members() {
  const u = await requireUser('ward_head', 'scheduler'), head = u.roles.includes('ward_head');
  const d = await asUser(u.id, async (q) => ({
    people: await q(`select id, employee_no, full_name, nickname, position, employment_type, funding_source, can_be_incharge, is_senior, is_orientation, takes_shifts, status from app.users where ward_id = $1 order by status = 'left', position desc, employee_no`, [u.ward_id]),
    roles: await q(`select id, user_id, role, valid_from, valid_to from app.user_roles where ward_id = $1 and (valid_to is null or valid_to >= app.today()) order by role`, [u.ward_id]),
    invite: (await q('select code, expires_at from app.ward_invites where ward_id = $1', [u.ward_id]))[0],
    leaves: await q(`select l.id, l.leave_type, l.starts_on, l.ends_on, coalesce(x.nickname, x.full_name) name,
      (select count(*)::int from app.listings z join app.roster_entries e on e.id = z.roster_entry_id where z.poster_id = l.user_id and z.status in ('matched','pending_approval','approved','provisional','cancel_requested') and e.duty_date between l.starts_on and l.ends_on) covers from app.leave_records l join app.users x on x.id = l.user_id where l.ward_id = $1 and l.ends_on >= app.today() - 7 order by l.starts_on`, [u.ward_id]),
  }));
  const pending = d.people.filter((p) => p.status === 'pending');
  const row = (list: typeof d.people) => <div className="list">{list.map((p) => <MemberRow key={p.id} p={p as any} head={head} me={p.id === u.id} roles={d.roles.filter((r) => r.user_id === p.id).map((r) => ({ id: r.id, role: r.role, label: `${r.role === 'ward_head' && r.valid_to ? 'รักษาการหัวหน้าหอ' : ROLE[r.role]}${r.valid_to ? ` ถึง ${dMed(r.valid_to)}` : ''}`, fixed: r.role === 'ward_head' && !r.valid_to }))} />)}</div>;
  return (
    <main className="stack-l">
      <h1>สมาชิกและวันลา</h1>
      {pending.length > 0 && <section className="stack"><h2>รอยืนยันว่าอยู่ในหอ</h2>{pending.map((p) => <div key={p.id} className="card stack"><div><b className="b">{p.full_name}</b><p className="small muted">รหัส {p.employee_no} ตรวจกับรายชื่อจริงของหอก่อนยืนยัน</p></div>
        <div className="row"><ActionButton small tone="primary" confirm={false} label="ยืนยัน" path="ward/members/decide" body={{ id: p.id, approve: true }} /><ActionButton small label="ไม่ใช่คนในหอ" path="ward/members/decide" body={{ id: p.id, approve: false }}><p>บัญชีที่สมัครไว้จะถูกลบ และเจ้าของรหัสจริงสมัครใหม่ได้</p></ActionButton></div></div>)}</section>}
      <section className="stack"><h2>วันลา</h2><LeaveBox people={d.people.filter((p) => p.status === 'active' && p.takes_shifts).map((p) => ({ id: p.id, name: p.full_name }))} />
        {d.leaves.length > 0 && <div className="list">{d.leaves.map((l) => <div key={l.id} className="row between"><span>{l.name} <span className="muted">{LEAVE[l.leave_type]} {dMed(l.starts_on)}{l.ends_on !== l.starts_on && ` – ${dMed(l.ends_on)}`}</span></span><ActionButton small label="ลบ" tone="danger" title={`ลบวันลาของ ${l.name}`} path="ward/leaves/remove" body={{ id: l.id }} done="ลบแล้ว"><p>{LEAVE[l.leave_type]} {dMed(l.starts_on)}{l.ends_on !== l.starts_on && ` – ${dMed(l.ends_on)}`}</p>{l.covers > 0 && <p className="note warn">ช่วงนี้มีคนขึ้นเวรแทนอยู่ {l.covers} เวร การลบวันลาไม่ได้คืนเวรให้ ถ้าจะให้กลับมาขึ้นเองต้องยกเลิกรายการนั้นด้วย</p>}<p className="small muted">ระบบเก็บประวัติว่าใครลบเมื่อไร</p></ActionButton></div>)}</div>}</section>
      <section className="stack"><div className="row between"><h2>ขึ้นเวรในหอ {d.people.filter((p) => p.status === 'active' && p.takes_shifts).length} คน</h2>{head && <AddMember />}</div>
        {row(d.people.filter((p) => p.status !== 'pending' && p.takes_shifts))}</section>
      {d.people.some((p) => p.status !== 'pending' && !p.takes_shifts) && <section className="stack"><h2>ใช้ระบบแต่ไม่ขึ้นเวร</h2>{row(d.people.filter((p) => p.status !== 'pending' && !p.takes_shifts))}</section>}
      <InviteBox invite={d.invite ? { code: d.invite.code, expires: stamp(d.invite.expires_at), expired: d.invite.expires_at < new Date() } : null} />
    </main>
  );
}
