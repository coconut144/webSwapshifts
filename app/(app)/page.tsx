import Link from 'next/link';
import { redirect } from 'next/navigation';
import { HeadHome } from '@/components/head-home';
import { MyCalendar, type Day } from '@/components/my-calendar';
import { Chip, RestStrip } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addDays, addMonths, dLong, daysIn, dShort, mLong, parseMonth, range, today, until } from '@/lib/format';
import { LEAVE, type Tone } from '@/lib/labels';
import { shiftsAround } from '@/lib/queries';
import { listingsForMe } from '@/lib/board';

export default async function Home({ searchParams }: { searchParams: Promise<{ month?: string; view?: string }> }) {
  const u = await requireUser(), head = u.roles.includes('ward_head');
  // คนที่ไม่ขึ้นเวรไปหน้างานของตัวเองทันที (B-08)
  if (!u.takes_shifts && !head) redirect(u.roles.includes('finance') ? '/ward/payroll' : u.roles.includes('scheduler') ? '/ward' : '/menu');
  const sp = await searchParams, view = sp.view === 'free' ? 'free' : 'mine';
  const month = parseMonth(sp.month), first = month + '-01', last = `${month}-${daysIn(month)}`, now = today();
  const d = await asUser(u.id, async (q) => {
    const entries = await q(`select e.id, e.duty_date, t.code, t.name, t.pay_category tone, e.is_incharge, e.source, lower(e.period) starts_at, upper(e.period) ends_at, e.duty_status,
        lower(e.period) > now() + make_interval(hours => w.min_notice_hours) normal, lower(e.period) > now() future, c.listing_id, l.status listing_status
      from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id join app.wards w on w.id = e.ward_id
      left join app.entry_claims c on c.roster_entry_id = e.id left join app.listings l on l.id = c.listing_id
      where e.user_id = $1 and e.is_active and e.duty_date between $2 and $3 order by e.period`, [u.id, first, last]);
    const [next] = await q(`select e.id, e.duty_date, t.code, t.name, t.pay_category tone, e.is_incharge, lower(e.period) starts_at, upper(e.period) ends_at, lower(e.period) <= now() ongoing
      from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id where e.user_id = $1 and e.is_active and upper(e.period) > now() order by e.period limit 1`, [u.id]);
    return {
      entries, next, around: next ? await shiftsAround(q, u.id, next.duty_date, [next.id]) : [],
      sign: await q(`select id from app.listings where poster_id = $1 and status = 'matched'`, [u.id]),
      leaves: await q(`select leave_type, starts_on, ends_on from app.leave_records where user_id = $1 and starts_on <= $3 and ends_on >= $2`, [u.id, first, last]),
      holidays: await q(`select day, name from app.holidays where day between $1 and $2`, [first, last]),
      flags: u.takes_shifts ? await q('select * from app.my_shift_flags($1)', [first]) : [],
      offers: u.takes_shifts ? (await listingsForMe(q, u)).items.filter((x) => x.can && x.duty_date >= first && x.duty_date <= last) : [],
      options: u.takes_shifts && view === 'free' && last >= now ? await q('select day::text, code, level, short, message from app.my_day_options($1)', [first]) : [],
      free: await q(`select d::date::text d from generate_series(app.today() + 1, app.today() + 45, interval '1 day') d where not exists (select 1 from app.roster_entries e where e.user_id = $1 and e.is_active and e.duty_date = d::date)`, [u.id]),
    };
  });
  const tpl = new Map<string, Tone>(d.entries.map((e) => [e.code, e.tone]));
  for (const [c, t] of [['ช', 'day'], ['บ', 'evening'], ['ด', 'night'], ['D12', 'day'], ['N12', 'night']] as const) if (!tpl.has(c)) tpl.set(c, t);
  const days: Day[] = Array.from({ length: daysIn(month) }, (_, i) => {
    const date = addDays(first, i);
    return { date, offers: d.offers.filter((o) => o.duty_date === date).map((o) => ({ id: o.id, code: o.code, tone: o.tone, kind: o.kind, who: o.poster_nick ?? o.poster_name, line: o.line, color: o.color })),
      options: d.options.filter((o) => o.day === date).map((o) => ({ code: o.code, level: o.level, short: o.short, message: o.message, tone: tpl.get(o.code) ?? 'day' })), holiday: d.holidays.find((h) => h.day === date)?.name ?? null, leave: LEAVE[d.leaves.find((l) => l.starts_on <= date && l.ends_on >= date)?.leave_type] ?? null,
      shifts: d.entries.filter((e) => e.duty_date === date).map((e) => ({ id: e.id, code: e.code, name: e.name, tone: e.tone, incharge: e.is_incharge, time: range(e.starts_at, e.ends_at), swapped: ['swap', 'cover'].includes(e.source),
        future: e.future, urgent: !e.normal, listing: e.listing_id, absent: e.duty_status === 'absent',
        flags: d.flags.filter((f) => f.entry_id === e.id).map((f) => ({ level: f.level, text: `${f.code} ${f.message}` })) })) };
  });
  const own = !head || d.entries.length > 0 || !!d.next;
  return (
    <main className="stack-l">
      {head && <HeadHome u={u} />}
      {own && head && <h2>เวรของฉัน</h2>}
      {d.sign.map((s) => <Link key={s.id} href={`/listing/${s.id}`} className="note warn b">มีคนรับเวรของคุณแล้ว ตรวจและลงนามเพื่อส่งหัวหน้าหอ</Link>)}
      {own && <><section className="card hero" aria-label="เวรถัดไป">
        {d.next ? <>
          <div className="row" style={{ gap: 14 }}><Chip code={d.next.code} tone={d.next.tone} incharge={d.next.is_incharge} size="lg" />
            <div className="grow"><h1 className="big">{d.next.ongoing ? `กำลังขึ้นเวร${d.next.name}` : `เวร${d.next.name} ${until(d.next.starts_at)}`}</h1>
              <p className="muted">{dLong(d.next.duty_date)} <span className="nw">{range(d.next.starts_at, d.next.ends_at)} น.</span>{d.next.is_incharge && ' หัวหน้าเวร'}</p></div></div>
          <RestStrip date={d.next.duty_date} bars={[...d.around, { start: d.next.starts_at, end: d.next.ends_at, code: d.next.code, tone: d.next.tone, focus: true }]} />
        </> : <h1 className="big">ยังไม่มีเวรข้างหน้า</h1>}
      </section>
      <section className="stack">
        <div className="row between"><h2>{mLong(month)}</h2><div className="row" style={{ gap: 6 }}>
          <Link className="btn sm" href={`/?month=${addMonths(month, -1)}`} aria-label="เดือนก่อน">‹</Link>{month !== now.slice(0, 7) && <Link className="btn sm" href="/">เดือนนี้</Link>}<Link className="btn sm" href={`/?month=${addMonths(month, 1)}`} aria-label="เดือนถัดไป">›</Link></div></div>
        <nav className="seg" aria-label="มุมมอง"><Link href={`/?month=${month}`} aria-current={view === 'mine' ? 'true' : undefined}>เวรของฉัน</Link><Link href={`/?month=${month}&view=free`} aria-current={view === 'free' ? 'true' : undefined}>วันที่รับเวรเพิ่มได้</Link></nav>
        <p className="muted">{view === 'free' ? (last < now ? 'เดือนนี้ผ่านไปแล้ว' : 'ป้ายเขียวคือจำนวนผลัดที่คุณรับเพิ่มได้ตามกฎ ป้ายส้มคือรับได้แต่มีข้อควรระวัง แตะวันเพื่อดูว่าผลัดไหนได้ ผลัดไหนไม่ได้เพราะอะไร') : 'แตะเวรที่ยังไม่ถึงเพื่อหาคนแทนหรือขอแลก ป้าย "รับได้" คือวันที่มีประกาศที่คุณรับได้'}</p>
        {view === 'mine' && d.flags.length > 0 && <p className="note warn">มีเวรของคุณ {new Set(d.flags.map((f) => f.entry_id)).size} วันที่เกินเกณฑ์หรือผิดกฎของหอ ดูได้จากกรอบสีในปฏิทิน</p>}
        <MyCalendar view={view} days={days} today={now} free={d.free.map((x) => ({ d: x.d, label: dShort(x.d) }))} />
        {d.holidays.length > 0 && <p className="small muted">วันหยุด: {d.holidays.map((h) => `${dShort(h.day)} ${h.name}`).join(', ')}</p>}
      </section>
      <nav className="list" aria-label="ทางลัด"><Link href={`/summary?month=${month}`}><span className="grow">สรุปเวรและค่าตอบแทน</span></Link></nav></>}
    </main>
  );
}
