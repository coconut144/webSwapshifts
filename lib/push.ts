import 'server-only';
import * as webpush from 'web-push';
import { asSystem } from './db';

/** ส่งแจ้งเตือนที่ค้างในคิว แยกจากคำขอหลัก ถ้าส่งไม่ได้การรับเวรไม่ล้มตาม */
export async function flushPush() {
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: sub } = process.env;
  if (!pub || !priv) { await asSystem((q) => q(`update app.notifications set push_status = 'skipped' where push_status = 'queued'`)); return 0; }
  const items = await asSystem((q) => q(`update app.notifications n set attempts = attempts + 1, push_status = case when attempts >= 2 then 'failed' else 'queued' end
    where id in (select id from app.notifications where push_status = 'queued' and created_at > now() - interval '1 day' order by created_at limit 100 for update skip locked)
    returning n.id, n.title, n.body, n.url, n.is_urgent,
      (select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'keys', jsonb_build_object('p256dh', s.p256dh, 'auth', s.auth))) from app.push_subscriptions s where s.user_id = n.user_id) subs`));
  for (const n of items) {
    if (!n.subs) { await mark(n.id, 'skipped'); continue; }
    const results = await Promise.all(n.subs.map(async (s: webpush.PushSubscription) => {
      try {
        await webpush.sendNotification(s, JSON.stringify({ title: n.title, body: n.body, url: n.url, urgent: n.is_urgent }), {
          vapidDetails: { subject: sub || 'mailto:admin@example.invalid', publicKey: pub, privateKey: priv }, TTL: 6 * 3600, urgency: n.is_urgent ? 'high' : 'normal', timeout: 8000,
        });
        return true;
      } catch (e: any) {
        if (e.statusCode === 404 || e.statusCode === 410) await asSystem((q) => q('delete from app.push_subscriptions where endpoint = $1', [s.endpoint]));
        return false;
      }
    }));
    if (results.some(Boolean)) await mark(n.id, 'sent');
  }
  return items.length;
}
const mark = (id: string, s: string) => asSystem((q) => q('update app.notifications set push_status = $2 where id = $1', [id, s]));

export async function tick() {
  const changed = await asSystem(async (q) => (await q('select app.run_due() + app._daily_digest() n'))[0].n as number);
  return { changed, pushed: await flushPush() };
}
