import Link from 'next/link';
import { Chip, RuleChips } from './ui';
import { asUser } from '@/lib/db';
import type { User } from '@/lib/auth';
import { dShort, mLong, until, WD, weekday } from '@/lib/format';
import { LEAVE, type Issue } from '@/lib/labels';
import { LISTING } from '@/lib/queries';

/** หน้าแรกของหัวหน้าหอ: มีเฉพาะเรื่องที่ต้องลงมือ เรียงตามความเร่งด่วน */
export async function HeadHome({ u }: { u: User }) {
  const d = await asUser(u.id, async (q) => ({
    pending: await q(`with x as (${LISTING} where l.ward_id = $1 and l.status in ('pending_approval','provisional','cancel_requested') and $2 <> l.poster_id and $2 <> l.taker_id)
      select x.*, app.rules_for_listing(x.id) rules from x order by x.starts_at limit 5`, [u.ward_id, u.id]),
    n: (await q(`select count(*)::int n from app.listings where ward_id = $1 and status in ('pending_approval','provisional','cancel_requested') and $2 <> poster_id and $2 <> taker_id`, [u.ward_id, u.id]))[0].n as number,
    open: await q(`${LISTING} where l.ward_id = $1 and l.status = 'open' and l.is_urgent and l.starts_at > now() order by l.starts_at`, [u.ward_id]),
    leaves: await q(`select e.id, e.duty_date, e.user_id, t.code, t.pay_category tone, coalesce(x.nickname, x.full_name) name, v.leave_type from app.leave_records v join app.roster_entries e on e.user_id = v.user_id and e.is_active and e.duty_date between v.starts_on and v.ends_on
      join app.shift_templates t on t.id = e.shift_template_id join app.users x on x.id = e.user_id where v.ward_id = $1 and lower(e.period) > now() and e.duty_date < app.today() + 30 order by e.period`, [u.ward_id]),
    mix: await q(`select e.duty_date, t.code, t.name, t.pay_category tone, count(*) filter (where x.is_senior)::int senior, bool_or(e.is_incharge) incharge, coalesce((select (s.params ->> 'min_senior')::int from app.ward_shift_rules s where s.ward_id = w.id and s.rule_code = 'W-14' and s.enabled), 0) min_senior
      from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id join app.users x on x.id = e.user_id join app.wards w on w.id = e.ward_id
      where e.ward_id = $1 and e.is_active and x.position = 'RN' and lower(e.period) > now() and e.duty_date <= app.today() + 7 group by e.duty_date, t.id, w.id
      having count(*) filter (where x.is_senior) < coalesce((select (s.params ->> 'min_senior')::int from app.ward_shift_rules s where s.ward_id = w.id and s.rule_code = 'W-14' and s.enabled), 0) or not bool_or(e.is_incharge) order by min(lower(e.period))`, [u.ward_id]),
    months: await q(`select app.month_of(e.duty_date)::text m, count(*)::int n from app.roster_entries e where e.ward_id = $1 and e.is_active and e.duty_status = 'scheduled' and upper(e.period) <= now()
      and not exists (select 1 from app.roster_months r where r.ward_id = e.ward_id and r.month = app.month_of(e.duty_date) and r.locked_at is not null) group by 1 order by 1`, [u.ward_id]),
    members: (await q(`select count(*)::int n from app.users where ward_id = $1 and status = 'pending'`, [u.ward_id]))[0].n as number,
  }));
  const clear = !d.n && !d.open.length && !d.leaves.length && !d.mix.length;
  return (
    <>
      <section className="stack"><div className="row between"><h1>รออนุมัติ {d.n > 0 && d.n}</h1>{d.n > d.pending.length && <Link href="/approvals">ดูทั้งหมด</Link>}</div>
        {d.pending.length === 0 ? <p className="muted">ไม่มีคำขอค้าง</p> : <div className="list">{d.pending.map((r) => <Link key={r.id} href={`/listing/${r.id}`}><Chip code={r.code} tone={r.tone} incharge={r.is_incharge} />
          <span className="grow stack-s"><span><b className="b">{WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</b> {r.poster_nick ?? r.poster_name} → {r.taker_nick ?? r.taker_name}</span><RuleChips brief items={[...r.rules.taker, ...r.rules.poster] as Issue[]} /></span>
          <span className={`small nw ${r.is_urgent ? 'b' : 'muted'}`} style={r.is_urgent ? { color: 'var(--bad)' } : undefined}>{r.status === 'cancel_requested' ? 'ขอยกเลิก' : until(r.starts_at)}</span></Link>)}</div>}</section>
      {d.open.length > 0 && <section className="stack"><h2>เวรด่วนที่ยังไม่มีคนรับ</h2><div className="list">{d.open.map((r) => <Link key={r.id} href={`/listing/${r.id}`}><Chip code={r.code} tone={r.tone} incharge={r.is_incharge} /><span className="grow"><b className="b">{WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</b> ของ {r.poster_nick ?? r.poster_name}</span><span className="small b nw" style={{ color: 'var(--bad)' }}>{until(r.starts_at)}</span></Link>)}</div></section>}
      {d.leaves.length > 0 && <section className="stack"><h2>ลาแล้วแต่ยังมีเวร</h2><div className="list">{d.leaves.map((r) => <Link key={r.id} href={`/ward?month=${r.duty_date.slice(0, 7)}&v=day&day=${r.duty_date}`}><Chip code={r.code} tone={r.tone} /><span className="grow"><b className="b">{r.name}</b> {WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</span><span className="small muted">{LEAVE[r.leave_type]}</span></Link>)}</div></section>}
      {d.mix.length > 0 && <section className="stack"><h2>ผลัดที่คนไม่ครบเกณฑ์ใน 7 วัน</h2><div className="list">{d.mix.map((r) => <Link key={r.duty_date + r.code} href={`/ward?month=${r.duty_date.slice(0, 7)}&v=day&day=${r.duty_date}`}><Chip code={r.code} tone={r.tone} /><span className="grow"><b className="b">{WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</b></span><span className="small muted">{[!r.incharge && 'ไม่มีหัวหน้าเวร', r.senior < r.min_senior && `อาวุโส ${r.senior} คน`].filter(Boolean).join(' · ')}</span></Link>)}</div></section>}
      {clear && d.pending.length === 0 && <p className="note ok">ไม่มีเวรด่วน ไม่มีลาชนเวร และ 7 วันข้างหน้าคนครบเกณฑ์ทุกผลัด</p>}
      {(d.months.length > 0 || d.members > 0) && <section className="stack"><h2>งานที่รอได้</h2><div className="list">
        {d.members > 0 && <Link href="/ward/members"><span className="grow">ยืนยันสมาชิกใหม่</span><span className="muted">{d.members} คน</span></Link>}
        {d.months.map((m) => <Link key={m.m} href={`/ward/payroll?month=${m.m.slice(0, 7)}`}><span className="grow">ยืนยันการขึ้นเวร {mLong(m.m)}</span><span className="muted">{m.n} เวร</span></Link>)}</div></section>}
    </>
  );
}
