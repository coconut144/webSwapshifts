import { asSystem } from '@/lib/db';
import { stamp } from '@/lib/format';
export const metadata = { title: 'ตรวจเอกสาร' };
// หน้าสาธารณะจาก QR แสดงเฉพาะสถานะและ hash ไม่มีชื่อบุคคล
export default async function Verify({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [d] = /^[0-9a-f]{32}$/.test(token) ? await asSystem((q) => q('select doc_no, status, approved_at, voided_at, snapshot_hash, pdf_sha256 from app.documents where verify_token = $1', [token])) : [];
  return <div className="auth"><div className="card stack">{!d ? <><h1>ไม่พบเอกสารนี้</h1><p>QR อาจไม่ครบ หรือเอกสารไม่ได้ออกจากระบบนี้</p></> : <>
    <h1>{d.doc_no}</h1>{d.status === 'final' ? <p className="note ok b">เอกสารมีผล อนุมัติเมื่อ {stamp(d.approved_at)} น.</p> : <p className="note bad b">VOID ยกเลิกเมื่อ {stamp(d.voided_at)} น.</p>}
    <p className="small">เทียบรหัสนี้กับท้ายเอกสารที่ถืออยู่ ต้องตรงกันทุกตัว</p><code className="small" style={{ wordBreak: 'break-all' }}>{d.snapshot_hash}</code>
    {d.pdf_sha256 && <details className="small"><summary>SHA-256 ของไฟล์ PDF</summary><code style={{ wordBreak: 'break-all' }}>{d.pdf_sha256}</code></details>}</>}</div></div>;
}
