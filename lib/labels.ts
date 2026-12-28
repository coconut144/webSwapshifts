export const POSITION: Record<string, string> = { RN: 'พยาบาลวิชาชีพ', PN: 'ผู้ช่วยพยาบาล (PN)', NA: 'พนักงานช่วยเหลือคนไข้' };
export const EMPLOYMENT: Record<string, string> = {
  civil_servant: 'ข้าราชการ', moph_employee: 'พนักงานกระทรวงสาธารณสุข', gov_employee: 'พนักงานราชการ',
  permanent: 'ลูกจ้างประจำ', temporary: 'ลูกจ้างชั่วคราว', contract: 'จ้างเหมาบริการ',
};
export const REASON: Record<string, string> = { personal: 'ธุระส่วนตัว', family: 'ครอบครัว', study: 'อบรม/ศึกษา', sick: 'ลาป่วย', other: 'อื่น ๆ' };
export const LEAVE: Record<string, string> = { sick: 'ลาป่วย', personal: 'ลากิจ', vacation: 'ลาพักผ่อน', training: 'อบรม/ไปราชการ', other: 'อื่น ๆ' };
export const PAY: Record<string, string> = { day: 'เช้า', evening: 'บ่าย', night: 'ดึก', incharge: 'หัวหน้าเวร', holiday: 'วันหยุด', ot: 'OT' };
export const ROLE: Record<string, string> = { ward_head: 'หัวหน้าหอ', scheduler: 'ผู้จัดตารางเวร', finance: 'ฝ่ายการเงิน' };
export const KIND: Record<string, string> = { swap: 'ขอแลกเวร', cover: 'หาคนอยู่แทน' };
/** หัวหน้า การเงิน และเอกสารใช้คำทางการ */
export const kindLabel = (l: { kind: string }, formal = false) => (formal ? DOC_KIND[l.kind] : KIND[l.kind]);
export const DOC_KIND: Record<string, string> = { swap: 'ขอแลกเวร', cover: 'ขออยู่เวรแทน' };

export const STATUS: Record<string, { label: string; tone: 'go' | 'wait' | 'ok' | 'off' | 'bad' }> = {
  open: { label: 'กำลังหาคน', tone: 'go' },
  matched: { label: 'รอผู้ประกาศลงนาม', tone: 'wait' },
  pending_approval: { label: 'รอหัวหน้าหออนุมัติ', tone: 'wait' },
  provisional: { label: 'หัวหน้าเวรรับรองแล้ว', tone: 'ok' },
  approved: { label: 'อนุมัติแล้ว', tone: 'ok' },
  cancel_requested: { label: 'ขอยกเลิก', tone: 'wait' },
  rejected: { label: 'ไม่อนุมัติ', tone: 'bad' },
  cancelled: { label: 'ยกเลิกแล้ว', tone: 'off' },
  expired: { label: 'หมดเวลา', tone: 'off' },
  reversed: { label: 'ไม่รับรองย้อนหลัง', tone: 'bad' },
};
export const EVENT: Record<string, string> = {
  publish: 'ลงประกาศ', accept: 'รับเวรและลงนาม', both_signed: 'ผู้ประกาศลงนาม ส่งหัวหน้าหอ', decline_taker: 'ผู้ประกาศไม่รับคู่นี้',
  withdraw: 'ผู้รับถอนตัว', late_withdraw: 'ผู้รับถอนตัวใกล้เวลาเวร', cancel: 'ผู้ประกาศยกเลิก', late_cancel: 'ผู้ประกาศยกเลิกใกล้เวลาเวร',
  approve: 'หัวหน้าหออนุมัติ', approve_override: 'หัวหน้าหออนุมัติ แม้เกินเกณฑ์ชั่วโมง', reject: 'หัวหน้าหอไม่อนุมัติ', provisional_approve: 'หัวหน้าเวรรับรองฉุกเฉิน', request_cancel: 'ขอยกเลิก',
  cancel_approved: 'หัวหน้าหอให้ยกเลิก', cancel_denied: 'หัวหน้าหอไม่ให้ยกเลิก', sign_timeout: 'ลงนามไม่ทันเวลา เปิดประกาศใหม่',
  shift_started: 'ถึงเวลาเวรก่อนเสร็จขั้นตอน', roster_changed: 'ตารางเวรถูกแก้', member_left: 'สมาชิกพ้นสภาพ',
};
export type Issue = { code: string; level: 'block' | 'override' | 'warn' | 'info'; short?: string; message: string };
export const RULE: Record<string, string> = {
  'N-01': 'ชั่วโมงต่อวัน', 'N-02': 'ชั่วโมงต่อ 7 วัน', 'N-03': 'พักระหว่างเวร', 'N-04': 'ล่วงเวลาต่อครั้ง', 'N-05': 'เวร 12 ชม. ติดกัน',
  'W-01': 'ดึกต่อเช้า', 'W-02': 'บ่ายต่อเช้า', 'W-03': 'ควง 24 ชม.', 'W-04': 'เวรควง', 'W-05': 'ดึกติดกัน', 'W-06': 'พักหลังลงดึก', 'W-07': 'ทำงานติดกันหลายวัน',
  'W-08': 'วันหยุดต่อเดือน', 'W-09': 'ควงต่อเดือน', 'W-10': 'เวรต่อเดือน', 'W-11': 'ปฐมนิเทศควง', 'W-12': 'ปฐมนิเทศรับดึก', 'W-13': 'คุณสมบัติหัวหน้าเวร',
  'W-14': 'อาวุโสในผลัด', 'W-15': 'ตรงวันลา', 'W-16': 'เวลาทับกัน',
  R05: 'competency', R08: 'ไม่ใช่คนขึ้นเวรในหอ', R09: 'เวรเริ่มแล้ว', R11: 'ปฐมนิเทศไม่มีพี่เลี้ยง', R12: 'ตำแหน่งหรือประเภทการจ้าง', R13: 'เดือนล็อกแล้ว', R14: 'ผู้อนุมัติรับเอง',
};
export const LEVEL: Record<string, string> = { info: 'ข้อมูล', warn: 'เตือน', override: 'ต้องมีเหตุผล', block: 'ห้าม' };
/** กฎของหอที่ตั้งได้ ค่าเริ่มต้นตามแนวปฏิบัติหน้างาน ตรวจกับระเบียบของโรงพยาบาลก่อนใช้ */
export const SHIFT_RULES: { code: string; label: string; params?: [string, string][]; note?: string; fixed?: boolean }[] = [
  { code: 'W-01', label: 'ห้ามดึกต่อเช้า' },
  { code: 'W-02', label: 'ห้ามบ่ายต่อเช้า เมื่อพักน้อยกว่า', params: [['under_hours', 'ชม.']] },
  { code: 'W-03', label: 'ห้ามทำงานต่อเนื่องตั้งแต่', params: [['hours', 'ชม.']] },
  { code: 'W-04', label: 'อนุญาตควงเช้าบ่ายหรือบ่ายดึก', note: 'ปิด = ห้ามควงทุกแบบ' },
  { code: 'W-05', label: 'เวรดึกติดกันไม่เกิน', params: [['max_nights', 'คืน']] },
  { code: 'W-06', label: 'ลงดึกติดกันตั้งแต่', params: [['min_run', 'คืน ต้องหยุดอย่างน้อย'], ['free_days', 'วันเต็ม']] },
  { code: 'W-07', label: 'ทำงานติดกันไม่เกิน', params: [['max_days', 'วัน']] },
  { code: 'W-08', label: 'วันหยุดต่อเดือนอย่างน้อย', params: [['min_off', 'วัน']] },
  { code: 'W-09', label: 'ควงต่อเดือนไม่เกิน', params: [['max_doubles', 'ครั้ง']] },
  { code: 'W-10', label: 'เวรต่อเดือนไม่เกิน รวมที่รับเพิ่ม', params: [['max_shifts', 'เวร']] },
  { code: 'W-11', label: 'ปฐมนิเทศห้ามควงทุกแบบ' },
  { code: 'W-12', label: 'ปฐมนิเทศรับเวรดึกจากคนอื่นต่อสัปดาห์ไม่เกิน', params: [['max_nights', 'เวร']] },
  { code: 'W-13', label: 'เวรหัวหน้าเวรต้องให้ผู้มีคุณสมบัติรับ' },
  { code: 'W-14', label: 'พยาบาลอาวุโสต่อผลัดอย่างน้อย', params: [['min_senior', 'คน']] },
  { code: 'W-15', label: 'ห้ามรับเวรตรงวันลา' },
  { code: 'W-16', label: 'ห้ามรับเวรที่เวลาทับเวรตัวเอง', fixed: true },
];
export const SCOPE: Record<string, string> = { eligible: 'ทุกเวรที่ฉันรับได้', urgent: 'เฉพาะเวรด่วนที่รับได้', daily: 'สรุปวันละครั้งตอนเย็น', off: 'ไม่ต้องแจ้งประกาศใหม่' };
export type Tone = 'day' | 'evening' | 'night';
