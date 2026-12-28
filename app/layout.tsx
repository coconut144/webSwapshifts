import type { Metadata, Viewport } from 'next';
import '@fontsource/sarabun/thai-400.css';
import '@fontsource/sarabun/thai-500.css';
import '@fontsource/sarabun/thai-600.css';
import '@fontsource/sarabun/latin-400.css';
import '@fontsource/sarabun/latin-500.css';
import '@fontsource/sarabun/latin-600.css';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'แลกเวร', template: '%s — แลกเวร' }, description: 'แลกเวรและหาคนอยู่เวรแทนในหอผู้ป่วย พร้อมใบขออนุมัติและตารางที่อัปเดตเอง',
  manifest: '/manifest.webmanifest', icons: { icon: '/icon.svg', apple: '/icon-180.png' }, appleWebApp: { capable: true, title: 'แลกเวร' }, robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: [{ media: '(prefers-color-scheme: light)', color: '#ffffff' }, { media: '(prefers-color-scheme: dark)', color: '#111315' }] };

export default function Root({ children }: { children: React.ReactNode }) {
  return <html lang="th"><body>{children}</body></html>;
}
