import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';

/** รันไฟล์ใน db/migrations ที่ยังไม่เคยรัน ตามลำดับชื่อ */
export async function migrate(url: string) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('create table if not exists public.app_migrations (name text primary key, applied_at timestamptz not null default now())');
    await c.query('alter table public.app_migrations enable row level security');
    await c.query("select pg_advisory_lock(hashtext('app_migrations'))");
    const done = new Set((await c.query('select name from public.app_migrations')).rows.map((r) => r.name));
    const dir = path.resolve('db/migrations');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('begin');
      try {
        await c.query(readFileSync(path.join(dir, f), 'utf8'));
        await c.query('insert into public.app_migrations (name) values ($1)', [f]);
        await c.query('commit');
        console.log('migrated', f);
      } catch (e) { await c.query('rollback'); throw new Error(`${f}: ${(e as Error).message} (pos ${(e as any).position ?? '-'}) ${(e as any).where ?? ''}`); }
    }
  } finally { await c.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('ตั้ง DATABASE_URL ก่อน');
  await migrate(process.env.DATABASE_URL);
}
