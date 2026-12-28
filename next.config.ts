import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV === 'development';
const csp = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  `connect-src 'self'${dev ? ' ws:' : ''}`, "font-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
].join('; ');

const config: NextConfig = {
  // build ชุดทดสอบแยกโฟลเดอร์ได้ ไม่ทับเว็บที่เปิดแชร์อยู่
  distDir: process.env.NEXT_DIST_DIR || '.next',
  serverExternalPackages: ['pg', 'playwright-core', '@sparticuz/chromium', 'exceljs', 'web-push'],
  // key เป็น glob จึงต้อง escape วงเล็บและจุด ไม่งั้นไม่ตรงเส้นทางไหนเลย
  outputFileTracingIncludes: { '/api/\\[\\.\\.\\.path\\]': [
    './node_modules/@fontsource/sarabun/files/sarabun-{thai,latin}-{400,700}-normal.woff2',
    './node_modules/playwright-core/browsers.json', './node_modules/@sparticuz/chromium/bin/*.br',
  ] },
  poweredByHeader: false,
  headers: async () => [{
    source: '/:path*',
    headers: [
      { key: 'Content-Security-Policy', value: csp }, { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'same-origin' }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ...(process.env.APP_URL?.startsWith('https:') ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] : []),
    ],
  }],
};
export default config;
