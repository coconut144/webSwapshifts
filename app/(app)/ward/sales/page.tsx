import Link from 'next/link';
import { Empty } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addMonths, mLong, parseMonth } from '@/lib/format';
import { RULE } from '@/lib/labels';

export const metadata = { title: 'ภาพรวมการโอนเวร' };
const hrs = (h: number | null) => (h == null ? '–' : h < 1 ? `${Math.round(h * 60)} นาที` : h < 48 ? `${Math.round(h)} ชม.` : `${Math.round(h / 24)} วัน`);
export default async function Sales({ searchParams }: { searchParams: Promise<{ month?: string; k?: string }> }) {
  const u = await requireUser('ward_head'), sp = await searchParams, month = parseMonth(sp.month), kind = ['cover', 'swap'].includes(sp.k ?? '') ? sp.k! : '';
  const KINDS = [['', 'ทั้งหมด'], ['cover', 'อยู่แทน'], ['swap', 'แลก']] as const;
  const only = `($3 = '' or l.kind = $3)`;
  const { k, people, rules } = await asUser(u.id, async (q) => ({
    // นับตามวันที่ของเวร เฉพาะประกาศที่ปิดผลแล้วหรือมีคนรับแล้วจึงเทียบอัตราได้ ประกาศที่ยังหาคนอยู่แยกไว้ต่างหาก
    k: (await q(`select count(*) filter (where l.status = 'open')::int open, count(*) filter (where l.status = 'expired' and l.taker_id is null)::int missed,
        count(*) filter (where l.taker_id is not null)::int filled,
        (extract(epoch from percentile_cont(0.5) within group (order by l.taker_signed_at - l.created_at)) / 3600)::float fill_h,
        (extract(epoch from percentile_cont(0.5) within group (order by l.decided_at - l.poster_signed_at)) / 3600)::float approve_h
      from app.listings l join app.roster_entries e on e.id = l.roster_entry_id
      where l.ward_id = $1 and app.month_of(e.duty_date) = $2 and ${only}`, [u.ward_id, month + '-01', kind]))[0],
    rules: await q(`select h ->> 'code' code, count(*)::int n from app.rule_evaluations v, jsonb_array_elements(v.result) h where v.ward_id = $1 and v.context <> 'board' and v.created_at > now() - interval '90 days'
      and h ->> 'level' in ('block','override') group by 1 order by n desc limit 5`, [u.ward_id]),
    people: await q(`with s as (select l.poster_id, l.taker_id, l.kind, t.pay_category from app.listings l join app.roster_entries e on e.id = l.roster_entry_id join app.shift_templates t on t.id = e.shift_template_id
        where l.ward_id = $1 and app.month_of(e.duty_date) = $2 and l.status in ('approved','provisional','cancel_requested') and ${only})
      select u.id, coalesce(u.nickname, u.full_name) name, u.is_senior, (select count(*)::int from s where poster_id = u.id) sold, (select count(*)::int from s where taker_id = u.id) took,
        (select count(*)::int from s where taker_id = u.id and pay_category = 'night') nights,
        (select coalesce(sum(extract(epoch from upper(r.period) - lower(r.period)) / 3600), 0)::int from app.roster_entries r where r.user_id = u.id and r.is_active and app.month_of(r.duty_date) = $2) hours
      from app.users u where u.ward_id = $1 and exists (select 1 from s where u.id in (poster_id, taker_id)) order by took desc, sold desc, u.employee_no`, [u.ward_id, month + '-01', kind]),
  }));
  const closed = k.filled + k.missed;
  return (
    <main className="stack-l">
      <div className="row between"><h1>การโอนเวร {mLong(month)}</h1><div className="row" style={{ gap: 6 }}><Link className="btn sm" href={`/ward/sales?month=${addMonths(month, -1)}&k=${kind}`} aria-label="เดือนก่อน">‹</Link><Link className="btn sm" href={`/ward/sales?month=${addMonths(month, 1)}&k=${kind}`} aria-label="เดือนถัดไป">›</Link></div></div>
      <nav className="seg" aria-label="ประเภท">{KINDS.map(([x, l]) => <Link key={x} href={`/ward/sales?month=${month}&k=${x}`} aria-current={kind === x ? 'true' : undefined}>{l}</Link>)}</nav>
      {closed + k.open === 0 ? <Empty title="เดือนนี้ไม่มีรายการประเภทนี้" /> : <>
        <section className="card stack"><div className="kpis"><div><b>{closed ? `${Math.round((k.filled / closed) * 100)}%` : '–'}</b><span className="small muted">มีคนรับ ({k.filled}/{closed})</span></div><div><b>{k.open}</b><span className="small muted">ยังหาคนอยู่</span></div>
          <div><b>{hrs(k.fill_h)}</b><span className="small muted">กว่าจะมีคนรับ</span></div><div><b>{hrs(k.approve_h)}</b><span className="small muted">รออนุมัติ</span></div></div>
          <p className="small muted">เวลาเป็นค่ากลาง</p></section>
        {people.length > 0 && <section className="card stack"><div><h2>เวรไปอยู่ที่ใคร</h2><p className="small muted">นับเฉพาะรายการที่อนุมัติแล้ว ชั่วโมงรวมทุกเวรในเดือน</p></div>
          <div className="scroll"><table className="tbl"><thead><tr><th>ชื่อ</th><th className="r">ให้คนอื่น</th><th className="r">รับมา</th><th className="r">รับเวรดึก</th><th className="r">ชม.รวม</th></tr></thead><tbody>{people.map((p) => <tr key={p.id}><td>{p.name}{p.is_senior && <span className="muted small"> อาวุโส</span>}</td><td className="r">{p.sold}</td><td className="r">{p.took}</td><td className="r">{p.nights}</td><td className="r">{p.hours}</td></tr>)}</tbody></table></div></section>}</>}
      {rules.length > 0 && <section className="card stack"><div><h2>กฎที่ติดบ่อยตอนกดรับและอนุมัติ 90 วัน</h2><p className="small muted">ถ้าข้อไหนติดบ่อยผิดปกติ อาจต้องดูตารางหรือปรับค่าใน<Link href="/ward/settings">กฎของหอ</Link></p></div><ul style={{ margin: 0, paddingLeft: 18 }}>{rules.map((r) => <li key={r.code}>{r.code} {RULE[r.code] ?? ''} {r.n} ครั้ง</li>)}</ul></section>}
    </main>
  );
}
