import Link from 'next/link';
import { ActionButton } from '@/components/dialogs';
import { Chip } from '@/components/ui';
import { RosterGrid, type Cell, type Person } from '@/components/roster-grid';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addDays, addMonths, daysIn, dShort, WD, mLong, parseMonth, range, stamp, today, weekday } from '@/lib/format';

export const metadata = { title: 'ตารางเวรหอ' };
export default async function Ward({ searchParams }: { searchParams: Promise<{ month?: string; v?: string; day?: string }> }) {
  const u = await requireUser(), sp = await searchParams, month = parseMonth(sp.month ?? sp.day?.slice(0, 7)), first = month + '-01', n = daysIn(month), last = `${month}-${n}`;
  const head = u.roles.includes('ward_head'), editor = head || u.roles.includes('scheduler');
  const d = await asUser(u.id, async (q) => ({
    people: (await q(`select u.id, coalesce(u.nickname, u.full_name) name, u.full_name, u.position, u.can_be_incharge ic from app.users u where u.ward_id = $1 and (u.takes_shifts and u.status in ('active','pending','invited')
      or exists (select 1 from app.roster_entries e where e.user_id = u.id and e.is_active and e.duty_date between $2 and $3)) order by u.position desc, u.employee_no`, [u.ward_id, first, last])) as unknown as Person[],
    entries: await q(`select e.id, e.user_id, e.duty_date, t.code, t.name, t.pay_category tone, e.is_incharge incharge, e.source, e.duty_status, e.listing_id, lower(e.period) s, upper(e.period) f, lower(e.period) <= now() started,
        coalesce(p.nickname, p.full_name) old from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id
        left join app.roster_entries o on o.id = e.replaces_id left join app.users p on p.id = o.user_id
      where e.ward_id = $1 and e.is_active and e.duty_date between $2 and $3 order by e.period`, [u.ward_id, first, last]),
    templates: await q(`select code, name, pay_category tone, start_time::text s, end_time::text e from app.shift_templates where ward_id = $1 and is_active order by sort`, [u.ward_id]),
    lock: (await q(`select m.locked_at, coalesce(x.nickname, x.full_name) by from app.roster_months m left join app.users x on x.id = m.locked_by where m.ward_id = $1 and m.month = $2 and m.locked_at is not null`, [u.ward_id, first]))[0],
    holidays: await q(`select day from app.holidays where day between $1 and $2`, [first, last]),
    amendments: await q(`select a.ref_no, a.duty_date, a.reason, a.created_at, coalesce(x.nickname, x.full_name) who from app.roster_amendments a join app.users x on x.id = a.user_id where a.ward_id = $1 and a.month = $2 order by a.created_at`, [u.ward_id, first]),
    flags: editor ? await q(`select entry_id, level, code || ' ' || short item from app.check_roster_month($1, $2) where entry_id is not null and level <> 'info'`, [u.ward_id, first]) : [],
    leaves: editor ? await q(`select user_id, starts_on, ends_on from app.leave_records where ward_id = $1 and starts_on <= $3 and ends_on >= $2`, [u.ward_id, first, last]) : [],
  }));
  const people = d.people.filter((p) => editor || d.entries.some((e) => e.user_id === p.id));
  const flags = new Map<string, { level: string; items: string[] }>();
  for (const f of d.flags) { const x = flags.get(f.entry_id) ?? { level: 'warn', items: [] }; x.items.push(f.item); if (f.level === 'block') x.level = 'block'; flags.set(f.entry_id, x); }
  const cells: Record<string, Cell[]> = {};
  for (const e of d.entries) (cells[`${e.user_id}:${+e.duty_date.slice(8)}`] ??= []).push({ id: e.id, code: e.code, name: e.name, tone: e.tone, incharge: e.incharge, time: range(e.s, e.f), started: e.started, status: e.duty_status, changed: ['swap', 'cover'].includes(e.source), old: e.old, listing: e.listing_id, flag: flags.get(e.id) });
  const leave = d.leaves.flatMap((l) => Array.from({ length: n }, (_, i) => addDays(first, i)).filter((x) => l.starts_on <= x && l.ends_on >= x).map((x) => `${l.user_id}:${+x.slice(8)}`));
  const unmarked = d.entries.filter((e) => e.duty_status === 'scheduled').length, ended = last < today() && d.entries.length > 0;
  const day = sp.day && sp.day >= first && sp.day <= last && /^\d{4}-\d\d-\d\d$/.test(sp.day) ? sp.day : today() >= first && today() <= last ? today() : first;
  const view = sp.v === 'day' || sp.v === 'month' ? sp.v : '', q = `/ward?month=${month}`, dn = +day.slice(8);
  // ไม่ระบุมุมมอง: จอเล็กเห็นรายวัน จอใหญ่เห็นทั้งเดือน
  const cls = (v: string) => (view ? (view === v ? '' : 'hide') : v === 'day' ? 'small-only' : 'wide-only');
  const today_ = d.entries.filter((e) => e.duty_date === day), onLeave = people.filter((p) => leave.includes(`${p.id}:${dn}`));
  const step = (k: number) => { const x = addDays(day, k); return `/ward?month=${x.slice(0, 7)}&v=day&day=${x}`; };
  return (
    <main className="wide stack">
      <div className="row between wrap"><h1>{mLong(month)}</h1>
        <div className="row wrap noprint" style={{ gap: 6 }}><span className={`row ${cls('month')}`} style={{ gap: 6 }}><Link className="btn sm" href={`/ward?month=${addMonths(month, -1)}&v=month`} aria-label="เดือนก่อน">‹</Link>{month !== today().slice(0, 7) && <Link className="btn sm" href="/ward?v=month">เดือนนี้</Link>}<Link className="btn sm" href={`/ward?month=${addMonths(month, 1)}&v=month`} aria-label="เดือนถัดไป">›</Link></span>
          {(editor || u.roles.includes('finance')) && <details className="more"><summary className="btn sm" aria-label="คำสั่งเพิ่มเติม">⋯</summary><div className="list">
            {editor && !d.lock && <Link href={`/ward/import?month=${month}`}>นำเข้าจาก Excel</Link>}
            {d.entries.length > 0 && <a href={`/api/ward/exports/roster.xlsx?month=${month}`}>ส่งออก Excel</a>}
            <Link href={`/ward/summary?month=${month}`}>สรุปจำนวนเวรต่อคน</Link>
            {(head || u.roles.includes('finance')) && <Link href={`/ward/payroll?month=${month}`}>ยืนยันเวรและสรุปเบิก</Link>}
            {editor && <Link href="/ward/members">สมาชิกและวันลา</Link>}</div></details>}
          {head && !d.lock && ended && <ActionButton small tone="primary" pin label="ล็อกเดือน" title={`ล็อกตาราง${mLong(month)}`} path="ward/roster/lock" body={{ month, confirmRest: true }} done="ล็อกแล้ว ส่งออกสรุปเบิกได้">
            <p>{unmarked > 0 ? `คุณรับรองว่าเวรที่ยังไม่ได้ทำเครื่องหมายอีก ${unmarked} เวรมีผู้ขึ้นจริงทั้งหมด ถ้ามีคนไม่มา ให้กลับไปบันทึกก่อน` : 'ทุกเวรมีผลการขึ้นเวรครบแล้ว'}</p><p>หลังล็อกแก้ได้ด้วยใบแก้ไขเพิ่มเติมเท่านั้น</p></ActionButton>}</div></div>
      {d.lock && <p className="note ok">ล็อกเมื่อ {stamp(d.lock.locked_at)} โดย {d.lock.by}</p>}
      {d.entries.length === 0 && <p className="note">เดือนนี้ยังไม่มีตารางเวร{editor && <> <Link href={`/ward/import?month=${month}`}>นำเข้าจาก Excel</Link> หรือแตะช่องเพื่อใส่ทีละเวร</>}</p>}
      <nav className="seg noprint" aria-label="มุมมอง">
        <Link href={`${q}&v=day&day=${day}`} className={view ? '' : 'auto-day'} aria-current={view === 'day' ? 'true' : undefined}>รายวัน</Link><Link href={`${q}&v=month`} className={view ? '' : 'auto-month'} aria-current={view === 'month' ? 'true' : undefined}>ทั้งเดือน</Link></nav>
      <section className={`stack ${cls('day')}`}>
        <div className="row between"><Link className="btn sm" href={step(-1)} aria-label="วันก่อน">‹</Link><h2 style={{ textAlign: 'center' }}>{day === today() ? `วันนี้ ${WD[weekday(day)]} ${dShort(day)}` : `${WD[weekday(day)]} ${dShort(day)}`}</h2><Link className="btn sm" href={step(1)} aria-label="วันถัดไป">›</Link></div>
        {d.templates.map((t) => { const on = today_.filter((e) => e.code === t.code); return on.length > 0 && <div key={t.code} className="shift"><Chip code={t.code} tone={t.tone} /><div><h3>เวร{t.name} <span className="muted small num" style={{ fontWeight: 400 }}>{range(on[0].s, on[0].f)} · {on.length} คน</span></h3>
          <ul className="people">{on.sort((a, b) => +b.incharge - +a.incharge).map((e) => { const p = people.find((x) => x.id === e.user_id); return <li key={e.id} className={e.duty_status === 'absent' ? 'out' : ''}><span className={e.user_id === u.id ? 'b' : ''}>{p?.name}{p && p.position !== 'RN' && <span className="muted small"> {p.position}</span>}</span><span className="small muted">{[e.incharge && 'หัวหน้าเวร', ['swap', 'cover'].includes(e.source) && `แทน ${e.old}`, e.duty_status === 'absent' && 'ไม่มา'].filter(Boolean).join(' · ')}</span></li>; })}</ul></div></div>; })}
        {today_.length === 0 && <p className="muted">ไม่มีใครขึ้นเวร</p>}
        {onLeave.length > 0 && <p className="small muted">ลา: {onLeave.map((p) => p.name).join(', ')}</p>}
        {editor && <p className="small muted">แก้เวรหรือบันทึกคนไม่มา ให้แตะช่องในมุมมอง<Link href={`${q}&v=month`}>ทั้งเดือน</Link></p>}
      </section>
      <div className={`stack ${cls('month')}`}><RosterGrid people={people} cells={cells} leave={leave} templates={d.templates as any} locked={!!d.lock} editor={editor && (!d.lock || head)} head={head} me={u.id}
        days={Array.from({ length: n }, (_, i) => { const x = addDays(first, i); return { date: x, wd: weekday(x), off: [0, 6].includes(weekday(x)) || d.holidays.some((h) => h.day === x), today: x === today() }; })} />
      <p className="legend noprint"><span><i className="sw" style={{ borderRadius: 2 }} />มุมเขียว = แลกหรืออยู่แทน</span><span><b style={{ borderBottom: '2px solid' }}>ช</b>ขีดใต้ = หัวหน้าเวร</span><span>กรอบแดง = ไม่มาขึ้นเวร</span>{editor && <span>ลา = วันลาที่บันทึกไว้</span>}{flags.size > 0 && <span><b style={{ boxShadow: 'inset 0 0 0 2px var(--bad)', padding: '0 4px', borderRadius: 4 }}>กรอบ</b> แดง = ผิดกฎระดับห้าม ส้ม = ควรดู แตะช่องเพื่อดูกฎ</span>}</p></div>
      {d.amendments.length > 0 && <section className="card stack"><h2>ใบแก้ไขเพิ่มเติม</h2><div className="scroll"><table className="tbl"><thead><tr><th>เลขที่</th><th>ใคร</th><th>วันที่</th><th>เหตุผล</th><th>แก้เมื่อ</th></tr></thead><tbody>{d.amendments.map((a) => <tr key={a.ref_no}><td>{a.ref_no}</td><td>{a.who}</td><td>{dShort(a.duty_date)}</td><td style={{ whiteSpace: 'normal' }}>{a.reason}</td><td>{stamp(a.created_at)}</td></tr>)}</tbody></table></div></section>}
    </main>
  );
}
