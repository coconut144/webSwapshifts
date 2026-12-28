import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import { asSystem } from './db';
import { sha256 } from './crypto';
import { dMed, stamp, time } from './format';
import { DOC_KIND, EMPLOYMENT, POSITION, REASON } from './labels';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let fonts: Promise<string> | undefined;
// Sarabun แบบฝังในไฟล์ และเรนเดอร์ด้วย Chromium (HarfBuzz) จึงไม่มีสระลอย
const loadFonts = () => (fonts ??= Promise.all([400, 700].flatMap((w) => ['thai', 'latin'].map(async (s) => {
  const b = await readFile(path.join(process.cwd(), `node_modules/@fontsource/sarabun/files/sarabun-${s}-${w}-normal.woff2`));
  const r = s === 'thai' ? 'U+0E01-0E5B,U+200C-200D,U+25CC' : 'U+0000-00FF,U+2000-206F,U+2190-2193';
  return `@font-face{font-family:Sarabun;font-weight:${w};unicode-range:${r};src:url(data:font/woff2;base64,${b.toString('base64')}) format('woff2')}`;
}))).then((x) => x.join('')));

type Doc = { doc_no: string; status: string; verify_token: string; snapshot: any; snapshot_hash: string; void_reason: string | null };

export async function documentHtml(d: Doc, baseUrl: string) {
  const s = d.snapshot;
  const qr = await QRCode.toString(`${baseUrl}/verify/${d.verify_token}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  const person = (p: any) => `<b>${esc(p.name)}</b> ตำแหน่ง ${esc(POSITION[p.position] ?? p.position)} (${esc(EMPLOYMENT[p.employment_type] ?? '')}) เลขประจำตัวพนักงาน ${esc(p.employee_no)}`;
  const shift = (x: any) => `<tr><td>${esc(dMed(x.duty_date))}</td><td>เวร${esc(x.name)} (${esc(x.code)})</td><td>${time(x.starts_at)}–${time(x.ends_at)} น.</td><td>${x.is_incharge ? 'หัวหน้าเวร' : 'สมาชิกเวร'}</td></tr>`;
  const sign = (title: string, p: any, how: string) => `<div class="sig"><div class="how">${how}</div><div>(${esc(p.name)})</div><div>${title}</div><div class="t">${stamp(p.signed_at)} น.</div></div>`;
  // วาดเอง เพราะ Sarabun ไม่มี ☑ ☐ และบน Vercel ไม่มีฟอนต์ของเครื่องให้ยืม
  const box = (on: boolean) => `<svg class="box" viewBox="0 0 10 10"><path d="M.5.5h9v9h-9z${on ? 'M2 5l2.2 2.5L8 2.5' : ''}"/></svg>`;
  return `<!doctype html><html lang="th"><meta charset="utf-8"><title>${esc(d.doc_no)}</title><style>${await loadFonts()}
    @page{size:A4;margin:25mm 25mm 20mm}*{box-sizing:border-box}body{font:12pt/1.65 Sarabun;color:#000;margin:0}
    h1{font-size:15pt;text-align:center;margin:0 0 2mm}.top{display:flex;justify-content:space-between}.r{text-align:right}p{margin:2.5mm 0}.in{text-indent:12mm}
    table{width:100%;border-collapse:collapse;margin:2mm 0}td,th{border:.3mm solid #000;padding:1mm 2mm;text-align:left;font-size:11.5pt}th{font-weight:700}
    .sigs{display:grid;grid-template-columns:1fr 1fr;gap:7mm 8mm;margin-top:8mm;break-inside:avoid}.sig{text-align:center;line-height:1.5}.how{border-bottom:.2mm dotted #000;margin:0 8mm 1mm}.t{font-size:10pt}
    .foot{display:flex;gap:5mm;align-items:center;margin-top:9mm;padding-top:3mm;border-top:.2mm solid #000;font-size:8.5pt;line-height:1.5;break-inside:avoid}.foot svg{width:22mm;height:22mm;flex:none}.hash{word-break:break-all}
    .box{width:3.6mm;height:3.6mm;vertical-align:-.5mm;fill:none;stroke:#000}
    .void{position:fixed;top:95mm;left:0;right:0;text-align:center;font-size:90pt;font-weight:700;color:rgba(190,0,0,.22);transform:rotate(-24deg)}</style>
  ${d.status === 'void' ? '<div class="void">VOID</div>' : ''}
  <div class="top"><div>${esc(s.hospital)}<br>หอผู้ป่วย${esc(s.ward)}</div><div class="r">เลขที่ ${esc(d.doc_no)}<br>วันที่ ${stamp(s.submitted_at)} น.</div></div>
  <h1>ใบขออนุมัติแลกเวร / อยู่เวรแทน</h1>
  <p>เรียน หัวหน้าหอผู้ป่วย${esc(s.ward)}</p>
  <p>${box(s.kind === 'swap')} ${DOC_KIND.swap} &emsp; ${box(s.kind === 'cover')} ${DOC_KIND.cover}${s.urgent ? ' &emsp; (กรณีเร่งด่วน)' : ''}</p>
  <p class="in">ข้าพเจ้า ${person(s.poster)} มีความประสงค์${s.kind === 'swap' ? 'ขอแลกเวรกับผู้รับ' : 'ขอให้ผู้รับอยู่เวรแทน'} เนื่องจาก${esc(REASON[s.reason] ?? s.reason)} ดังนี้</p>
  <table><tr><th colspan="4">เวรเดิมของผู้ขอ ซึ่งผู้รับจะปฏิบัติงานแทน</th></tr>${shift(s.shift)}
  ${s.return_shift ? `<tr><th colspan="4">เวรที่ผู้ขอจะปฏิบัติงานแลกกลับ</th></tr>${shift(s.return_shift)}` : ''}</table>
  <p>ผู้รับ ${person(s.taker)}</p>
  <p class="in">ข้าพเจ้ายินยอมปฏิบัติงานแทนและรับผิดชอบงานในผลัดดังกล่าว</p>
  <div class="sigs">${sign('ผู้ขอ', s.poster, 'ลงนามอิเล็กทรอนิกส์ด้วย PIN')}${sign('ผู้รับ', s.taker, 'ลงนามอิเล็กทรอนิกส์ด้วย PIN')}
  ${s.incharge ? sign('หัวหน้าเวรผู้รับรองฉุกเฉิน', s.incharge, 'ลงนามอิเล็กทรอนิกส์ด้วย PIN') : ''}
  ${sign(`${s.approver.acting ? 'รักษาการ' : ''}หัวหน้าหอผู้ป่วย — อนุมัติ`, s.approver, 'ลงนามอิเล็กทรอนิกส์ด้วย PIN')}</div>
  <div class="foot">${qr}<div>สแกนเพื่อตรวจสถานะเอกสารล่าสุด<br><span class="hash">SHA-256 ของข้อมูลในเอกสาร: ${d.snapshot_hash}</span>${d.status === 'void' ? `<br>ยกเลิกแล้ว: ${esc(d.void_reason)}` : ''}</div></div></html>`;
}

let bundled: Promise<{ executablePath: string; args: string[] }> | undefined;
// ฟังก์ชันของ Vercel ไม่มีเบราว์เซอร์ จึงแตก Chromium ที่แนบมากับแพ็กเกจลง /tmp ครั้งเดียวต่อเครื่อง
// จำ promise ไว้ เพราะคำขอที่มาพร้อมกันอาจหยิบไฟล์ที่ยังแตกไม่เสร็จไปใช้
const bundledChromium = () => (bundled ??= import('@sparticuz/chromium')
  .then(async ({ default: c }) => ({ executablePath: await c.executablePath(), args: c.args }))
  .catch((e) => { bundled = undefined; throw e; }));

async function launchBrowser() {
  // โหลดเมื่อจะสร้าง PDF เท่านั้น ถ้าเปิด Chromium ไม่ได้ ล็อกอินและ API อื่นต้องไม่ล้มตาม
  const { chromium } = await import('playwright-core');
  const executablePath = process.env.PDF_CHROMIUM_PATH;
  if (process.env.VERCEL && !executablePath) return chromium.launch(await bundledChromium());
  // ใช้ Chromium ของ Playwright ถ้าติดตั้งไว้ ไม่มีก็ใช้ Google Chrome ในเครื่อง
  return chromium.launch(executablePath ? { executablePath } : {}).catch(() => chromium.launch({ channel: 'chrome' }));
}

export async function htmlToPdf(html: string) {
  const browser = await launchBrowser();
  try {
    const page = await (await browser.newContext({ javaScriptEnabled: false, offline: true })).newPage();
    await page.setContent(html, { waitUntil: 'load' });
    return Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  } finally { await browser.close(); }
}

/** คืน PDF ที่เก็บไว้ หรือสร้างครั้งแรกแล้วเก็บ ผู้เรียกต้องตรวจสิทธิ์มาก่อน */
export async function ensurePdf(documentId: string, baseUrl: string): Promise<Buffer> {
  const [d] = await asSystem((q) => q('select doc_no, status, verify_token, snapshot, snapshot_hash, void_reason, pdf from app.documents where id = $1', [documentId]));
  if (d.pdf) return d.pdf;
  const pdf = await htmlToPdf(await documentHtml(d as Doc, baseUrl));
  const [saved] = await asSystem(async (q) => {
    await q('update app.documents set pdf = $2, pdf_sha256 = $3 where id = $1 and pdf is null and status = $4', [documentId, pdf, sha256(pdf), d.status]);
    return q('select pdf from app.documents where id = $1', [documentId]);
  });
  return saved.pdf ?? pdf;
}
