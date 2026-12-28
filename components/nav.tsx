'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function Nav({ items }: { items: { href: string; label: string; icon: React.ReactNode; badge?: number; also?: string[]; exact?: boolean }[] }) {
  const path = usePathname();
  return <nav className="nav" aria-label="เมนูหลัก">{items.map((i) => {
    const on = i.href === '/' ? path === '/' || !!i.also?.includes(path) : i.exact ? path === i.href : [i.href, ...(i.also ?? [])].some((h) => path === h || path.startsWith(h + '/'));
    return <Link key={i.href} href={i.href} aria-current={on ? 'page' : undefined}>{i.icon}<span>{i.label}</span>{!!i.badge && <span className="badge num">{i.badge}<span className="sr"> รายการ</span></span>}</Link>;
  })}</nav>;
}
