// ฐานข้อมูล Postgres จริงที่มากับโปรเจกต์ ใช้ตอนพัฒนาและทดสอบเท่านั้น เก็บข้อมูลใน .data/
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

export const LOCAL_PORT = Number(process.env.LOCAL_DB_PORT ?? 54329);
export const localUrl = (db: string) => `postgres://postgres:postgres@127.0.0.1:${LOCAL_PORT}/${db}`;

async function reachable() {
  const c = new Client({ connectionString: localUrl('postgres'), connectionTimeoutMillis: 1500 });
  try { await c.connect(); await c.end(); return true; } catch { return false; }
}

/** เปิดฐานข้อมูลถ้ายังไม่เปิด คืนฟังก์ชันปิด (หรือ null ถ้ามีคนอื่นเปิดอยู่แล้ว) */
export async function startLocalDb(): Promise<(() => Promise<void>) | null> {
  if (await reachable()) return null;
  const dir = path.resolve('.data/pg');
  mkdirSync(path.dirname(dir), { recursive: true });
  const pg = new EmbeddedPostgres({
    databaseDir: dir, user: 'postgres', password: 'postgres', port: LOCAL_PORT, persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
    onLog: () => {}, onError: () => {},
  });
  if (!existsSync(path.join(dir, 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  return () => pg.stop();
}

export async function ensureDatabase(name: string, fresh = false) {
  const c = new Client({ connectionString: localUrl('postgres') });
  await c.connect();
  if (fresh) await c.query(`drop database if exists ${name} with (force)`);
  const { rowCount } = await c.query('select 1 from pg_database where datname = $1', [name]);
  if (!rowCount) await c.query(`create database ${name}`);
  await c.end();
  return !rowCount;
}
