import { RatesForm, ShiftRulesForm, WardForm } from '@/components/ward-settings';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { dMed, today } from '@/lib/format';
import { LEVEL } from '@/lib/labels';

export const metadata = { title: 'กฎและอัตราของหอ' };
export default async function Settings() {
  const u = await requireUser('ward_head');
  const d = await asUser(u.id, async (q) => ({
    w: (await q('select * from app.wards where id = $1', [u.ward_id]))[0],
    templates: await q(`select code, name, to_char(start_time,'HH24:MI') s, to_char(end_time,'HH24:MI') e from app.shift_templates where ward_id = $1 and is_active order by sort`, [u.ward_id]),
    national: await q('select * from app.national_policies order by effective_from'),
    rules: await q('select rule_code, enabled, severity, params from app.ward_shift_rules where ward_id = $1 order by rule_code', [u.ward_id]),
    rates: await q(`select distinct on (employment_type, pay_category) employment_type, pay_category, amount, effective_from from app.pay_rates where ward_id = $1 order by employment_type, pay_category, effective_from desc`, [u.ward_id]),
  }));
  const now = d.national.filter((p) => p.effective_from <= today()).at(-1);
  return <main className="stack" style={{ gap: 24 }}><h1>กฎและอัตราของหอ</h1>
    <WardForm w={d.w as any} />
    <details className="fold group" open><summary>เกณฑ์ระดับประเทศ</summary><div className="stack">
      <p className="small muted">ประกาศสภาการพยาบาลเรื่องชั่วโมงการทำงานเพื่อความปลอดภัย ทุกหอใช้เหมือนกัน แก้ที่นี่ไม่ได้ ตรวจกับราชกิจจานุเบกษาฉบับล่าสุดก่อนใช้จริง</p>
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}><li>N-01 ทำงานต่อเนื่องไม่เกิน {now?.max_hours_day ?? 12} ชม.</li><li>N-02 รวม 7 วันไม่เกิน {now?.max_hours_week ?? 52} ชม.</li><li>N-03 พักระหว่างเวรอย่างน้อย {now?.min_rest_hours ?? 11} ชม.</li><li>N-04 ทำงานเกินเวรปกติต่อครั้งไม่เกิน {now?.max_ot_hours ?? 4} ชม.</li><li>N-05 เวร 12 ชม. ติดกันไม่เกิน {now?.max_12h_days ?? 3} วัน</li></ul>
      <div className="scroll"><table className="tbl"><thead><tr><th>เริ่มมีผล</th><th>ระดับ</th><th>ที่มา</th></tr></thead><tbody>{d.national.map((p) => <tr key={p.id}><td>{dMed(p.effective_from)}</td><td>{p.severity === 'warn' ? `${LEVEL[d.w.national_level]} (ตั้งได้ด้านบน)` : LEVEL[p.severity]}</td><td style={{ whiteSpace: 'normal' }}>{p.source_note}</td></tr>)}</tbody></table></div>
      <p className="note">ตั้งแต่ 16 มี.ค. 2570 เป็นระดับห้าม ถ้ากฎของหอด้านล่างอ่อนกว่า ระบบใช้เกณฑ์ระดับประเทศแทน เช่น เปิดให้ควงได้ แต่ควง 16 ชม. ยังเกินเกณฑ์ 12 ชม.</p></div></details>
    <details className="fold group" open><summary>ลำดับเวรที่ห้ามและกฎของหอ</summary><div className="stack">
      <p className="small muted">ค่าเริ่มต้นเป็นแนวปฏิบัติที่หอผู้ป่วยไทยใช้บ่อย ไม่ใช่ข้อบังคับ ปรับให้ตรงกับระเบียบของโรงพยาบาล ทุกการเปลี่ยนแปลงบันทึกในประวัติ</p>
      <ShiftRulesForm rules={d.rules as any} /></div></details>
    <details className="fold group"><summary>อัตราค่าตอบแทนต่อเวร</summary><div className="stack"><div><p className="small muted">ใส่ตามคำสั่งของโรงพยาบาล เว้นว่างถ้ายังไม่มีอัตรา ช่องวันหยุดและ OT คือส่วนที่เพิ่มต่อเวร</p></div><RatesForm rates={d.rates as any} from={today()} /></div></details>
    <details className="fold group"><summary>ผลัดของหอ</summary><ul style={{ margin: 0, paddingLeft: 18 }}>{d.templates.map((t) => <li key={t.code}>{t.code} {t.name} {t.s}–{t.e}</li>)}</ul></details></main>;
}
