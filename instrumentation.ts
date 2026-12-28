export async function register() {
  // เซิร์ฟเวอร์ที่รันต่อเนื่องเดินงานตามเวลาเอง ส่วน Vercel หยุดเครื่องระหว่างคำขอ ใช้ schedules ใน vercel.json เรียก /api/cron แทน
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.DATABASE_URL || process.env.VERCEL || process.env.DISABLE_TICKER === '1') return;
  const g = globalThis as { __ticker?: NodeJS.Timeout };
  if (g.__ticker) return;
  const { tick } = await import('./lib/push');
  g.__ticker = setInterval(() => tick().catch((e) => console.error('ticker', e.message)), 60_000);
}
