import Link from 'next/link';
import { Credentials } from '@/components/credentials';
import { Logout } from '@/components/logout';
import { PushToggle } from '@/components/push-toggle';
import { NotifyScope } from '@/components/notices';
import { requireUser } from '@/lib/auth';
import { POSITION, ROLE } from '@/lib/labels';

export const metadata = { title: 'เมนู' };
export default async function Menu() {
  const u = await requireUser(), head = u.roles.includes('ward_head'), sched = head || u.roles.includes('scheduler'), fin = head || u.roles.includes('finance');
  const links = [...(u.takes_shifts ? [...(head ? [['/requests', 'รายการแลกเวรของฉัน']] : []), ['/summary', 'สรุปเวรและค่าตอบแทนของฉัน']] : []), ['/ward', 'ตารางเวรทั้งหอ'], ...(sched || fin ? [['/ward/summary', 'สรุปจำนวนเวรต่อคนรายเดือน']] : []), ...(sched ? [['/ward/members', 'สมาชิกและวันลา'], ['/ward/import', 'นำเข้าตารางเวร']] : []), ...(fin ? [['/ward/payroll', 'สรุปเบิกทั้งหอ']] : []), ...(head ? [['/ward/sales', 'ภาพรวมการโอนเวร'], ['/ward/settings', 'กฎและอัตราของหอ']] : []), ['/privacy', 'ประกาศความเป็นส่วนตัว']];
  return <main className="stack-l"><section><h1>{u.full_name}</h1><p className="muted">{u.takes_shifts ? POSITION[u.position] : 'ผู้ใช้ระบบ ไม่ขึ้นเวร'} รหัส {u.employee_no}{u.roles.length > 0 && ` · ${u.roles.map((r) => ROLE[r]).join(', ')}`}<br />{u.ward_name} {u.hospital_name}</p></section>
    <nav className="list" aria-label="เมนูทั้งหมด">{links.map(([h, l]) => <Link key={h} href={h}>{l}</Link>)}</nav>
    {u.takes_shifts && !head && <NotifyScope value={u.notify_scope} />}
    <PushToggle publicKey={process.env.VAPID_PUBLIC_KEY ?? ''} shared={u.shared_device} />{!u.shared_device && <Credentials />}<Logout /></main>;
}
