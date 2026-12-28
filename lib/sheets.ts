import 'server-only';
import ExcelJS from 'exceljs';
import { asUser, type Row } from './db';
import { ApiError } from './errors';
import { daysIn, dMed, stamp, time } from './format';
import { EMPLOYMENT, PAY } from './labels';

const thaiDigits = (s: string) => s.replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0xe50));
const OFF = new Set(['', '-', 'x', 'off', 'o', 'อ', 'หยุด']);

function parseCsv(text: string) {
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { rows.at(-1)!.push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += ch;
  }
  rows.at(-1)!.push(cell);
  return rows;
}

async function readGrid(file: File): Promise<string[][]> {
  if (file.size > 2_000_000) throw new ApiError(422, 'ไฟล์ใหญ่เกิน 2 MB');
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.subarray(0, 2).toString() !== 'PK') {
    if (/\.xls$/i.test(file.name)) throw new ApiError(422, 'ไฟล์ .xls รุ่นเก่าอ่านไม่ได้ บันทึกเป็น .xlsx หรือ .csv (UTF-8) ก่อน');
    const text = buf.toString('utf8');
    if (text.includes('\uFFFD')) throw new ApiError(422, 'ไฟล์ CSV ไม่ใช่ UTF-8 ใน Excel ให้เลือกบันทึกเป็น "CSV UTF-8"');
    return parseCsv(text);
  }
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { throw new ApiError(422, 'เปิดไฟล์ Excel นี้ไม่ได้'); }
  const ws = wb.worksheets[0];
  const out: string[][] = [];
  ws?.eachRow({ includeEmpty: false }, (r) => { const row: string[] = []; for (let i = 1; i <= Math.min(r.cellCount, 60); i++) { const v = r.getCell(i).value; row.push(v instanceof Date ? v.toISOString().slice(0, 16).replace('T', ' ') : r.getCell(i).text ?? ''); } out.push(row); });
  return out;
}

export type ImportIssue = { row: number | null; name: string; message: string };
type Cell = { code: string; incharge: boolean };

/** แปลง "บด", "บ/ด", "บ*" (ดอกจัน = หัวหน้าเวร) เป็นรหัสผลัด คืน null ถ้าอ่านไม่ออก */
export function parseCell(raw: string, codes: string[]): Cell[] | null {
  let s = thaiDigits(raw).replace(/\s+/g, '');
  if (OFF.has(s.toLowerCase())) return [];
  const sorted = [...codes].sort((a, b) => b.length - a.length);
  const out: Cell[] = [];
  while (s) {
    s = s.replace(/^[\/,+;]/, '');
    const c = sorted.find((x) => s.toUpperCase().startsWith(x.toUpperCase()));
    if (!c) return null;
    s = s.slice(c.length);
    const incharge = s.startsWith('*');
    if (incharge) s = s.slice(1);
    if (out.some((x) => x.code === c)) return null;
    out.push({ code: c, incharge });
  }
  return out;
}

export async function readRosterFile(file: File, month: string, people: Row[], codes: string[]) {
  const grid = await readGrid(file);
  const clean = (s: string) => thaiDigits(s ?? '').trim();
  const hi = grid.findIndex((r) => r.some((c) => ['employee_no', 'รหัสพนักงาน', 'เลขประจำตัว'].includes(clean(c).toLowerCase())));
  if (hi < 0) throw new ApiError(422, 'ไม่พบหัวคอลัมน์ "รหัสพนักงาน" ใช้ไฟล์ตัวอย่างเป็นแบบได้');
  const head = grid[hi].map((c) => clean(c).toLowerCase());
  const idCol = head.findIndex((c) => ['employee_no', 'รหัสพนักงาน', 'เลขประจำตัว'].includes(c));
  const days = daysIn(month);
  const dayCols = Array.from({ length: days }, (_, i) => head.findIndex((c) => c === String(i + 1)));
  if (dayCols.some((c) => c < 0)) throw new ApiError(422, `คอลัมน์วันที่ไม่ครบ ต้องมี 1 ถึง ${days}`);
  const byNo = new Map(people.map((p) => [p.employee_no, p]));
  const issues: ImportIssue[] = [], rows: { user_id: string; days: Record<string, Cell[]> }[] = [], seen = new Set<string>();
  grid.slice(hi + 1).forEach((r, i) => {
    const no = clean(r[idCol]);
    if (!no) return;
    const p = byNo.get(no), n = hi + 2 + i;
    if (!p) { issues.push({ row: n, name: no, message: 'ไม่มีรหัสพนักงานนี้ในหอ เพิ่มรายชื่อก่อน' }); return; }
    if (seen.has(no)) { issues.push({ row: n, name: p.full_name, message: 'รหัสพนักงานซ้ำในไฟล์' }); return; }
    seen.add(no);
    const out: Record<string, Cell[]> = {};
    dayCols.forEach((c, d) => {
      const cell = parseCell(r[c] ?? '', codes);
      if (!cell) issues.push({ row: n, name: p.full_name, message: `วันที่ ${d + 1}: ไม่รู้จักรหัสผลัด "${(r[c] ?? '').trim().slice(0, 20)}"` });
      else if (cell.length) out[d + 1] = cell;
    });
    rows.push({ user_id: p.id, days: out });
  });
  if (!rows.length && !issues.length) issues.push({ row: null, name: '', message: 'ไม่มีข้อมูลพนักงานในไฟล์' });
  return { rows, issues, missing: people.filter((p) => !seen.has(p.employee_no) && p.in_roster).map((p) => p.full_name as string) };
}

export type Scan = { user_id: string; at: number };
/** ไฟล์เครื่องสแกน: รหัสพนักงาน + วันเวลา (คอลัมน์เดียว หรือแยกวันที่กับเวลา) รับปี ค.ศ. และ พ.ศ. */
export async function readScanFile(file: File, people: Row[]) {
  const grid = await readGrid(file), clean = (s: string) => thaiDigits(s ?? '').trim();
  const ID = ['employee_no', 'รหัสพนักงาน', 'เลขประจำตัว'], AT = ['scanned_at', 'datetime', 'วันเวลา', 'เวลาสแกน'], DAY = ['date', 'วันที่'], TIME = ['time', 'เวลา'];
  const hi = grid.findIndex((r) => r.some((c) => ID.includes(clean(c).toLowerCase())));
  if (hi < 0) throw new ApiError(422, 'ไม่พบหัวคอลัมน์ "รหัสพนักงาน"');
  const head = grid[hi].map((c) => clean(c).toLowerCase()), col = (xs: string[]) => head.findIndex((c) => xs.includes(c));
  const id = col(ID), at = col(AT), day = col(DAY), tm = col(TIME);
  if (at < 0 && (day < 0 || tm < 0)) throw new ApiError(422, 'ต้องมีคอลัมน์ "วันเวลา" หรือ "วันที่" กับ "เวลา"');
  const byNo = new Map(people.map((p) => [p.employee_no, p.id as string])), scans: Scan[] = [], issues: ImportIssue[] = [];
  grid.slice(hi + 1).forEach((r, i) => {
    const no = clean(r[id]);
    if (!no) return;
    const raw = at >= 0 ? clean(r[at]) : `${clean(r[day]).slice(0, 10)} ${clean(r[tm]).slice(-5)}`;
    const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ]+(\d{1,2})[:.](\d{2})/), dmy = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})[T ]+(\d{1,2})[:.](\d{2})/);
    const [y, mo, d, h, mi] = iso ? iso.slice(1).map(Number) : dmy ? [dmy[3], dmy[2], dmy[1], dmy[4], dmy[5]].map(Number) : [];
    const p = (n: number) => String(n).padStart(2, '0'), t = y ? Date.parse(`${y > 2400 ? y - 543 : y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+07:00`) : NaN;
    if (Number.isNaN(t)) { issues.push({ row: hi + 2 + i, name: no, message: `อ่านวันเวลาไม่ออก "${raw.slice(0, 30)}"` }); return; }
    const u = byNo.get(no);
    if (u) scans.push({ user_id: u, at: t }); // รหัสที่ไม่อยู่ในหอข้ามไป ไฟล์เครื่องสแกนมักมีทั้งโรงพยาบาล
  });
  return { scans, issues };
}

/** เวรตรงกับการสแกนเมื่อสแกนเข้าก่อนเวรไม่เกิน 2 ชม. หรือสายไม่เกิน 1 ชม. เวรควงสแกนเข้าครั้งเดียวได้ */
export function matchScans(entries: Row[], scans: Scan[]) {
  const H = 3600e3, by = new Map<string, number[]>();
  for (const s of scans) by.set(s.user_id, [...(by.get(s.user_id) ?? []), s.at]);
  const matched: string[] = [], missing: Row[] = [], used = new Map<string, Set<number>>(), okEnd = new Set<string>();
  for (const e of [...entries].sort((a, b) => +a.s - +b.s)) {
    const s = +e.s, f = +e.f, mine = by.get(e.user_id) ?? [];
    const near = mine.filter((t) => (t >= s - 2 * H && t <= s + H) || (t >= f - H && t <= f + 2 * H));
    used.set(e.user_id, new Set([...(used.get(e.user_id) ?? []), ...near]));
    if (mine.some((t) => t >= s - 2 * H && t <= s + H) || okEnd.has(`${e.user_id}:${s}`)) { okEnd.add(`${e.user_id}:${f}`); if (e.duty_status === 'scheduled' && e.ended && !e.on_leave) matched.push(e.id); else if (e.duty_status === 'absent') missing.push({ ...e, why: 'สแกนแล้ว แต่ทำเครื่องหมายว่าไม่มา' }); else if (e.on_leave) missing.push({ ...e, why: 'สแกนแล้ว แต่มีวันลา' }); }
    else if (e.ended && e.duty_status === 'scheduled') missing.push({ ...e, why: e.on_leave ? 'ตรงกับวันลา' : 'ไม่พบการสแกน' });
  }
  const extra = [...by].flatMap(([u, ts]) => ts.filter((t) => !used.get(u)?.has(t)).map((t) => ({ user_id: u, at: t, time: time(new Date(t)) })));
  return { matched, missing, extra };
}

/** กัน Excel ตีความข้อความเป็นสูตร */
const safe = (s: unknown) => { const v = String(s ?? ''); return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; };

export async function rosterXlsx(userId: string, ward: string, month: string, blank = false) {
  const first = month + '-01', days = daysIn(month);
  const { people, entries } = await asUser(userId, async (q) => ({
    people: await q(`select id, employee_no, full_name from app.users where ward_id = $1 and takes_shifts and status in ('active','pending','invited') order by position desc, employee_no`, [ward]),
    entries: blank ? [] : await q(`select e.user_id, extract(day from e.duty_date)::int d, t.code, e.is_incharge, e.source, e.duty_date, e.duty_status, d.doc_no, d.approved_at, p.full_name old_name
      from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id
      left join app.documents d on d.listing_id = e.listing_id and d.status = 'final'
      left join app.roster_entries o on o.id = e.replaces_id left join app.users p on p.id = o.user_id
      where e.ward_id = $1 and e.is_active and e.duty_date >= $2::date and e.duty_date < $2::date + interval '1 month' order by lower(e.period)`, [ward, first]),
  }));
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`เวร ${month}`, { views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }], pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToHeight: 0 } });
  ws.columns = [{ header: 'รหัสพนักงาน', width: 13 }, { header: 'ชื่อ-สกุล', width: 26 }, ...Array.from({ length: days }, (_, i) => ({ header: String(i + 1), width: 5 }))];
  ws.getRow(1).font = { bold: true };
  const rowOf = new Map<string, number>();
  for (const p of people) { const r = ws.addRow([safe(p.employee_no), safe(p.full_name)]); rowOf.set(p.id, r.number); }
  const cells = new Map<string, Row[]>();
  for (const e of entries) { const k = `${e.user_id}:${e.d}`; cells.set(k, [...(cells.get(k) ?? []), e]); }
  for (const [k, list] of cells) {
    const [u, d] = k.split(':'), r = rowOf.get(u);
    if (!r) continue;
    const c = ws.getCell(r, Number(d) + 2);
    c.value = list.map((e) => e.code + (e.is_incharge ? '*' : '')).join('/');
    c.alignment = { horizontal: 'center' };
    if (list.some((e) => e.duty_status === 'absent')) c.font = { strike: true, color: { argb: 'FFB3261E' } };
    const ch = list.filter((e) => e.source === 'swap' || e.source === 'cover');
    if (ch.length) {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE9A8' } };
      c.note = ch.map((e) => `แทน ${e.old_name} ${e.doc_no ?? 'รออนุมัติย้อนหลัง'}`).join('\n');
    }
  }
  if (!blank) {
    const ref = wb.addWorksheet('อ้างอิงการแลกเวร');
    ref.columns = [{ header: 'เลขที่เอกสาร', width: 24 }, { header: 'วันที่เวร', width: 14 }, { header: 'ผลัด', width: 8 }, { header: 'ผู้ขึ้นจริง', width: 26 }, { header: 'แทน', width: 26 }, { header: 'อนุมัติเมื่อ', width: 20 }];
    ref.getRow(1).font = { bold: true };
    const name = new Map(people.map((p) => [p.id, p.full_name]));
    for (const e of entries.filter((x) => x.source === 'swap' || x.source === 'cover'))
      ref.addRow([e.doc_no ?? 'รออนุมัติย้อนหลัง', dMed(e.duty_date), e.code, safe(name.get(e.user_id)), safe(e.old_name), e.approved_at ? stamp(e.approved_at) : '']);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export type PayRow = { user_id: string; employee_no: string; full_name: string; employment_type: string; funding_source: string | null; position: string;
  by: Record<string, { n: number; hours: number; amount: number; missing: boolean }>; worked: number; absent: number; scheduled: number; hours: number; holidays: number; total: number; estimate: number; missing: boolean };

/** รวมยอดรายคน นับเงินเฉพาะเวรที่ยืนยันว่าขึ้นจริง ยกเว้น estimate = true */
export function sumPay(lines: Row[], people: Row[], estimate = false): PayRow[] {
  const map = new Map<string, PayRow>();
  for (const p of people) map.set(p.id, { ...(p as any), user_id: p.id, by: {}, worked: 0, absent: 0, scheduled: 0, hours: 0, holidays: 0, total: 0, estimate: 0, missing: false });
  for (const l of lines) {
    const r = map.get(l.user_id);
    if (!r) continue;
    r[l.duty_status as 'worked' | 'absent' | 'scheduled']++;
    if (l.duty_status !== 'absent') r.estimate += (l.rate ?? 0) + (l.incharge_rate ?? 0) + (l.holiday_rate ?? 0) + (l.ot_rate ?? 0);
    if (l.duty_status === 'absent' || (l.duty_status === 'scheduled' && !estimate)) continue;
    r.hours += l.hours; if (l.is_holiday) r.holidays++;
    const add = (cat: string, rate: number | null, hours: number) => {
      const b = (r.by[cat] ??= { n: 0, hours: 0, amount: 0, missing: false });
      b.n++; b.hours += hours;
      if (rate == null) { b.missing = true; r.missing = true; } else { b.amount += rate; r.total += rate; }
    };
    add(l.pay_category, l.rate, l.hours);
    if (l.is_incharge) add('incharge', l.incharge_rate, 0);
    if (l.holiday_rate != null) add('holiday', l.holiday_rate, 0);
    if (l.ot_rate != null) add('ot', l.ot_rate, 0);
  }
  return [...map.values()].filter((r) => r.worked + r.absent + r.scheduled > 0);
}

export function payrollCsv(rows: PayRow[]) {
  const q = (v: unknown) => `"${safe(v).replace(/"/g, '""')}"`;
  const out = [['employee_no', 'full_name', 'employment_type', 'funding_source', 'pay_category', 'shift_count', 'hours', 'amount'].join(',')];
  for (const r of rows) for (const [cat, b] of Object.entries(r.by))
    out.push([q(r.employee_no), q(r.full_name), q(EMPLOYMENT[r.employment_type]), q(r.funding_source), q(PAY[cat]), b.n, b.hours, b.missing ? '' : b.amount.toFixed(2)].join(','));
  return '\uFEFF' + out.join('\r\n') + '\r\n';
}
