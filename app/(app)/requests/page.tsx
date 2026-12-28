import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Chip, Empty, Status } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { dShort, WD, weekday } from '@/lib/format';
import { LISTING } from '@/lib/queries';

export const metadata = { title: 'รายการของฉัน' };
export default async function Requests() {
  const u = await requireUser();
  if (!u.takes_shifts) redirect('/');
  const rows = await asUser(u.id, (q) => q(`${LISTING} where $1 in (l.poster_id, l.taker_id) order by l.updated_at desc limit 100`, [u.id]));
  const active = rows.filter((r) => ['open', 'matched', 'pending_approval', 'provisional', 'cancel_requested'].includes(r.status) || (r.status === 'approved' && r.starts_at > new Date()));
  const past = rows.filter((r) => !active.includes(r));
  const List = ({ items }: { items: typeof rows }) => <div className="list">{items.map((r) => {
    const mine = r.poster_id === u.id, other = mine ? r.taker_nick ?? r.taker_name : r.poster_nick ?? r.poster_name;
    return <Link key={r.id} href={`/listing/${r.id}`}><Chip code={r.code} tone={r.tone} incharge={r.is_incharge} /><span className="grow"><b className="b">{WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</b>
      <span className="small muted" style={{ display: 'block' }}>{mine ? (other ? `${other} ขึ้นแทนคุณ` : 'กำลังหาคนแทนคุณ') : `คุณขึ้นแทน ${other}`}{r.o_code && ` แลกกับ ${dShort(r.o_date)}`}</span></span><Status s={r.status} /></Link>;
  })}</div>;
  return <main className="stack-l"><section className="stack"><h1>รายการของฉัน</h1>{active.length ? <List items={active} /> : <Empty title="ไม่มีรายการที่เดินเรื่องอยู่"><p>ประกาศและเวรที่คุณรับไว้จะอยู่ที่นี่</p></Empty>}</section>
    {past.length > 0 && <section className="stack"><h2>ที่ผ่านมา</h2><List items={past} /></section>}</main>;
}
