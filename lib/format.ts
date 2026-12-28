// วันที่ทั้งหมดแสดงตามเวลาไทยและปี พ.ศ. ค่า date จากฐานข้อมูลเป็นข้อความ YYYY-MM-DD
const TZ = 'Asia/Bangkok';
const fmt = (o: Intl.DateTimeFormatOptions, tz = TZ) => new Intl.DateTimeFormat('th-TH-u-ca-buddhist', { timeZone: tz, ...o });
const day = (d: string) => new Date(d + 'T00:00:00Z');

const fShort = fmt({ day: 'numeric', month: 'short' }, 'UTC');
const fLong = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, 'UTC');
const fMed = fmt({ day: 'numeric', month: 'short', year: 'numeric' }, 'UTC');
const fMonth = fmt({ month: 'long', year: 'numeric' }, 'UTC');
const fTime = fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fStamp = fmt({ day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const noEra = (s: string) => s.replace('พ.ศ. ', '').replace('พุทธศักราช ', '');

export const WD = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
export const weekday = (d: string) => day(d).getUTCDay();
export const dShort = (d: string) => fShort.format(day(d));
export const dMed = (d: string) => noEra(fMed.format(day(d)));
export const dLong = (d: string) => noEra(fLong.format(day(d)));
export const mLong = (m: string) => noEra(fMonth.format(day(m.slice(0, 7) + '-01')));
export const time = (t: Date | string) => fTime.format(new Date(t)).replace('24:', '00:');
export const stamp = (t: Date | string) => noEra(fStamp.format(new Date(t)));
export const range = (a: Date | string, b: Date | string) => `${time(a)}–${time(b)}`;

const iso = (d: Date) => d.toISOString().slice(0, 10);
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
export const addDays = (d: string, n: number) => iso(new Date(day(d).getTime() + n * 86400000));
export const addMonths = (m: string, n: number) => iso(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1))).slice(0, 7);
export const daysIn = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
export const parseMonth = (m: unknown) => (typeof m === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(m) ? m : today().slice(0, 7));
export const money = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const baht = (n: number) => `${n.toLocaleString('th-TH')} บาท`;

/** "อีก 5 ชม." */
export function until(t: Date | string, from = Date.now()) {
  const min = Math.round((new Date(t).getTime() - from) / 60000);
  if (min <= 0) return 'เริ่มแล้ว';
  if (min < 60) return `อีก ${min} นาที`;
  if (min < 48 * 60) return `อีก ${Math.floor(min / 60)} ชม.`;
  return `อีก ${Math.floor(min / 1440)} วัน`;
}
