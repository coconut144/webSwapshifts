import 'server-only';
import type { Query } from './db';

/** จำนวนเวรต่อคนในหนึ่งเดือน แยกตามผลัด ใช้ทั้งหน้าสรุปและไฟล์ CSV (ผ่าน RLS ของผู้เรียก) */
export type ShiftCount = {
  user_id: string; employee_no: string; name: string; full_name: string; position: string;
  by: Record<string, number>; total: number; worked: number; absent: number; hours: number; nights: number; doubles: number; taken: number; given: number;
};

export async function countShifts(q: Query, ward: string, month: string) {
  const first = month + '-01';
  const [templates, people, entries, given] = await Promise.all([
    q(`select code, name, pay_category tone from app.shift_templates where ward_id = $1 and is_active order by sort`, [ward]),
    q(`select id, employee_no, coalesce(nickname, full_name) name, full_name, position from app.users u where ward_id = $1 and takes_shifts
       and (status = 'active' or exists (select 1 from app.roster_entries e where e.user_id = u.id and e.is_active and app.month_of(e.duty_date) = $2)) order by position desc, employee_no`, [ward, first]),
    q(`select e.user_id, t.code, t.pay_category, e.duty_status, e.source, lower(e.period) s, upper(e.period) f from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id
       where e.ward_id = $1 and e.is_active and app.month_of(e.duty_date) = $2 order by e.user_id, e.period`, [ward, first]),
    // เวรของตัวเองที่ให้คนอื่นขึ้นแทนหรือแลกออกไป และอนุมัติแล้ว
    q(`select l.poster_id user_id, count(*)::int n from app.listings l join app.roster_entries e on e.id = l.roster_entry_id
       where l.ward_id = $1 and app.month_of(e.duty_date) = $2 and l.status in ('approved','provisional','cancel_requested') group by 1`, [ward, first]),
  ]);
  const rows = new Map<string, ShiftCount>(people.map((p) => [p.id, { user_id: p.id, employee_no: p.employee_no, name: p.name, full_name: p.full_name, position: p.position,
    by: {}, total: 0, worked: 0, absent: 0, hours: 0, nights: 0, doubles: 0, taken: 0, given: 0 }]));
  let prevUser = '', prevEnd = 0;
  for (const e of entries) {
    const r = rows.get(e.user_id);
    if (!r) continue;
    const s = +new Date(e.s), f = +new Date(e.f);
    // ควง = เวรที่เริ่มต่อจากเวรก่อนหน้าทันที นับครั้งละหนึ่งคู่
    if (prevUser === e.user_id && s - prevEnd <= 60_000 && e.duty_status !== 'absent') r.doubles++;
    prevUser = e.user_id; prevEnd = e.duty_status === 'absent' ? 0 : f;
    if (e.duty_status === 'absent') { r.absent++; continue; }
    r.by[e.code] = (r.by[e.code] ?? 0) + 1; r.total++;
    if (e.duty_status === 'worked') r.worked++;
    r.hours += (f - s) / 3600e3;
    if (e.pay_category === 'night') r.nights++;
    if (e.source === 'swap' || e.source === 'cover') r.taken++;
  }
  for (const g of given) { const r = rows.get(g.user_id); if (r) r.given = g.n; }
  const list = [...rows.values()];
  for (const r of list) r.hours = Math.round(r.hours * 10) / 10;
  const used = templates.filter((t) => list.some((r) => r.by[t.code]));
  return { templates: used as { code: string; name: string; tone: string }[], rows: list.filter((r) => r.total + r.absent > 0) };
}

const cell = (v: unknown) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
export function shiftCountCsv(c: Awaited<ReturnType<typeof countShifts>>) {
  const head = ['employee_no', 'full_name', 'position', ...c.templates.map((t) => `${t.code} ${t.name}`), 'total_shifts', 'hours', 'night_shifts', 'doubles', 'taken_from_others', 'given_to_others', 'absent', 'confirmed_worked'];
  const lines = c.rows.map((r) => [cell(r.employee_no), cell(r.full_name), cell(r.position), ...c.templates.map((t) => r.by[t.code] ?? 0), r.total, r.hours, r.nights, r.doubles, r.taken, r.given, r.absent, r.worked].join(','));
  return '\uFEFF' + [head.map(cell).join(','), ...lines].join('\r\n') + '\r\n';
}
