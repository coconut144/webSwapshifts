import Link from 'next/link';
import { Chip, Empty, LoadLine, RuleChips, Status } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { dShort, stamp, until, WD, weekday } from '@/lib/format';
import { REASON, type Issue } from '@/lib/labels';
import { LISTING } from '@/lib/queries';

export const metadata = { title: 'กล่องอนุมัติ' };
export default async function Approvals() {
  const u = await requireUser('ward_head');
  const { rows, members, done, own } = await asUser(u.id, async (q) => ({
    rows: await q(`with x as (${LISTING} where l.ward_id = $1 and l.status in ('pending_approval','provisional','cancel_requested') and $2 <> l.poster_id and $2 <> l.taker_id)
      select x.*, app.rules_for_listing(x.id) rules, app.taker_load(x.id) load from x order by x.starts_at`, [u.ward_id, u.id]),
    own: (await q(`select count(*)::int n from app.listings where ward_id = $1 and status in ('pending_approval','provisional','cancel_requested') and $2 in (poster_id, taker_id)`, [u.ward_id, u.id]))[0].n as number,
    members: (await q(`select count(*)::int n from app.users where ward_id = $1 and status = 'pending'`, [u.ward_id]))[0].n as number,
    done: await q(`${LISTING} where l.ward_id = $1 and l.decided_at is not null order by l.decided_at desc limit 20`, [u.ward_id]),
  }));
  return (
    <main className="stack-l">
      <section className="stack"><h1>กล่องอนุมัติ</h1>
        {members > 0 && <Link href="/ward/members" className="note warn b">มี {members} คนรอยืนยันเข้าหอ</Link>}
        {own > 0 && <p className="note">มี {own} รายการที่คุณเป็นคู่อยู่เอง ต้องให้ผู้รักษาการหัวหน้าหออนุมัติ ดูได้ใน <Link href="/requests">รายการของฉัน</Link></p>}
        {rows.length === 0 ? <Empty title="ไม่มีคำขอค้าง" /> : <div className="tickets">{rows.map((r) => {
          const issues = [...r.rules.taker, ...r.rules.poster] as Issue[];
          return <Link key={r.id} href={`/listing/${r.id}`} className="ticket"><Chip code={r.code} tone={r.tone} incharge={r.is_incharge} size="lg" />
            <div><p className="row wrap" style={{ gap: '2px 8px' }}><span className="date">{WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</span>{(r.is_urgent || r.status === 'provisional') && <span className="pill bad">{r.status === 'provisional' ? 'ย้อนหลัง' : 'ด่วน'} {until(r.starts_at)}</span>}</p>
              <p>{r.poster_nick ?? r.poster_name} → <b className="b">{r.taker_nick ?? r.taker_name}</b></p>
              <p className="small muted">{r.o_code ? `แลกกับเวร${r.o_name} ${dShort(r.o_date)}` : 'ขออยู่เวรแทน'} · {REASON[r.reason]}</p>{r.reason_detail && <p className="small" style={{ overflowWrap: 'anywhere' }}>“{r.reason_detail.length > 90 ? r.reason_detail.slice(0, 90) + '…' : r.reason_detail}”</p>}</div>
            <div className="foot stack-s">{r.status !== 'pending_approval' && <span><Status s={r.status} /></span>}<RuleChips items={issues} empty={r.status === 'pending_approval'} />{r.load && <LoadLine load={r.load} />}</div></Link>;
        })}</div>}</section>
      {done.length > 0 && <section className="stack"><h2>ตัดสินล่าสุด</h2><div className="list">{done.map((r) => <Link key={r.id} href={`/listing/${r.id}`}><Chip code={r.code} tone={r.tone} /><span className="grow">{r.poster_nick ?? r.poster_name} → {r.taker_nick ?? r.taker_name}<span className="small muted" style={{ display: 'block' }}>เวร {dShort(r.duty_date)} · ตัดสิน {stamp(r.decided_at)}</span></span><Status s={r.status} /></Link>)}</div></section>}
    </main>
  );
}
