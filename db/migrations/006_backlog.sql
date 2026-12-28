-- ปรับตามรายการทดสอบ 20 ธ.ค. 2569 (รหัส B-xx อ้างถึงรายการนั้น)

alter table app.wards
  add column max_run_hours int not null default 16 check (max_run_hours between 8 and 36),
  add column allow_head_take boolean not null default false,
  add column orient_night_cap int default 2 check (orient_night_cap between 0 and 7),
  add column ot_after_shifts int check (ot_after_shifts between 1 and 62),
  -- direct = จ่ายกันเองแล้วแนบสลิป ระบบไม่แตะเงิน / simulated = กระเป๋าเงินสมมติ
  add column pay_mode text not null default 'direct' check (pay_mode in ('direct','simulated'));
update app.wards set pay_mode = 'simulated' where sell_enabled;

alter table app.users
  add column takes_shifts boolean not null default true,
  add column notify_scope text not null default 'eligible' check (notify_scope in ('eligible','urgent','daily','off'));

alter table app.leave_records add column deleted_at timestamptz, add column deleted_by uuid references app.users;
drop policy r on app.leave_records;
create policy r on app.leave_records for select to app_user using (deleted_at is null and (user_id = app.uid() or app.has_role(ward_id, array['ward_head','scheduler'])));

alter table app.pay_rates drop constraint pay_rates_pay_category_check;
alter table app.pay_rates add constraint pay_rates_pay_category_check check (pay_category in ('day','evening','night','incharge','holiday','ot'));

------------------------------------------------------------ แจ้งเตือน (B-04, B-05, B-13)
alter table app.notifications add column listing_id uuid references app.listings on delete cascade, add column event text;
update app.notifications n set listing_id = l.id from app.listings l where n.url = '/listing/' || l.id;
update app.notifications n set event = 'publish' where listing_id is not null and title ~ '(มีคนขอแลก|หาคนอยู่แทน|ขายเวร|กำลังหาคนแทน)'
  and not exists (select 1 from app.notifications o where o.user_id = n.user_id and o.listing_id = n.listing_id and o.id < n.id and o.title ~ '(มีคนขอแลก|หาคนอยู่แทน|ขายเวร|กำลังหาคนแทน)');
create unique index notifications_once on app.notifications (user_id, listing_id, event) where event is not null;
create index on app.notifications (listing_id) where event is not null;

create function app._notice_listing() returns trigger language plpgsql as $$
begin
  if new.url ~ '^/listing/[0-9a-f]{8}-[0-9a-f-]{27}$' then new.listing_id := substr(new.url, 10)::uuid; end if;
  return new;
end $$;
create trigger link before insert on app.notifications for each row execute function app._notice_listing();

-- หนึ่งเหตุการณ์ (transaction) ต่อหนึ่งหัวข้อต่อคนต่อรายการ แจ้งครั้งเดียว
create or replace function app._notify(p_user uuid, p_title text, p_body text, p_url text,
                                       p_urgent boolean default false, p_dedupe text default null) returns void
language sql security definer set search_path = app, pg_temp as $$
  insert into notifications (user_id, title, body, url, is_urgent, dedupe_key)
  select p_user, p_title, p_body, p_url, p_urgent, coalesce(p_dedupe, md5(concat_ws('|', p_user, p_url, p_title, p_body, txid_current()))) where p_user is not null
  on conflict do nothing
$$;

-- ไม่ส่งให้หัวหน้าที่เป็นคู่ของรายการนั้นเอง ยกเว้นไม่มีหัวหน้าคนอื่นเลย
create or replace function app._notify_heads(p_ward uuid, p_title text, p_body text, p_url text,
                                             p_urgent boolean default false, p_dedupe text default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare h uuid; hs uuid[]; others uuid[];
begin
  select array_agg(distinct r.user_id) into hs from user_roles r join users u on u.id = r.user_id
  where r.ward_id = p_ward and r.role = 'ward_head' and u.status = 'active' and today() >= r.valid_from and (r.valid_to is null or today() <= r.valid_to);
  select array_agg(x) into others from unnest(hs) x where not exists (select 1 from listings l where p_url = '/listing/' || l.id and x in (l.poster_id, l.taker_id));
  foreach h in array coalesce(others, hs, '{}') loop
    perform _notify(h, p_title, p_body, p_url, p_urgent, case when p_dedupe is null then null else p_dedupe || ':' || h end);
  end loop;
end $$;

-- ประกาศไม่ว่างแล้ว: คนที่ยังไม่ได้เปิดดูไม่ต้องเห็นเป็นของใหม่อีก
create function app._close_notices() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  update notifications set read_at = coalesce(read_at, now()), push_status = case when push_status = 'queued' then 'skipped' else push_status end
  where listing_id = new.id and event = 'publish' and (read_at is null or push_status = 'queued');
  return null;
end $$;
create trigger notices after update of status on app.listings for each row when (old.status = 'open' and new.status <> 'open') execute function app._close_notices();
update app.notifications n set read_at = now() from app.listings l where l.id = n.listing_id and n.event = 'publish' and l.status <> 'open' and n.read_at is null;

create function app.set_notify_scope(p_scope text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if p_scope not in ('eligible','urgent','daily','off') then perform _fail(422, 'ตัวเลือกไม่ถูกต้อง'); end if;
  update users set notify_scope = p_scope where id = uid();
end $$;

create function app.mark_notification_read(p_id uuid) returns void
language sql security definer set search_path = app, pg_temp as
$$ update notifications set read_at = now() where id = p_id and user_id = uid() and read_at is null $$;

------------------------------------------------------------ กฎชุดเดียว ใช้ตอนแสดงกระดาน กดรับ และอนุมัติ (B-01, B-02, B-03, B-11, B-14)
-- level: block ห้าม / override อนุมัติได้เมื่อพิมพ์เหตุผล / warn เตือน / info เฉพาะผู้อนุมัติเห็น
create function app._rule(p_code text, p_level text, p_short text, p_message text) returns jsonb language sql immutable as
$$ select jsonb_build_object('code', p_code, 'level', p_level, 'short', p_short, 'message', p_message) $$;

create function app._is_head(p_user uuid, p_ward uuid) returns boolean
language sql stable security definer set search_path = app, pg_temp as $$
  select exists (select 1 from user_roles where user_id = p_user and ward_id = p_ward and role = 'ward_head' and today() >= valid_from and (valid_to is null or today() <= valid_to))
$$;

create or replace function app._check_rules(p_user uuid, p_entry uuid, p_give uuid, p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare
  e roster_entries; u users; owner users; w wards; pol work_hour_policies;
  out jsonb := '[]'; shifts tstzrange[]; s tstzrange; lvl text;
  run_lo timestamptz; run_hi timestamptz; changed boolean; hrs numeric; gap numeric; n int; d timestamptz; mentor text;
begin
  select * into strict e from roster_entries where id = p_entry;
  select * into strict u from users where id = p_user;
  select * into strict owner from users where id = e.user_id;
  select * into strict w from wards where id = e.ward_id;

  if u.status <> 'active' or u.ward_id <> e.ward_id then
    return jsonb_build_array(_rule('R08', 'block', 'คนละหอ', 'รับได้เฉพาะคนในหอเดียวกัน'));
  end if;
  if not u.takes_shifts then
    return jsonb_build_array(_rule('R08', 'block', 'ไม่ขึ้นเวร', 'บัญชีนี้ไม่ได้ขึ้นเวรในหอ'));
  end if;
  -- ผู้อนุมัติรับเวรในหอตัวเอง ตรวจเฉพาะตอนจะรับ ไม่ย้อนไปล้มรายการที่รับไว้ก่อนได้รับแต่งตั้ง
  if _is_head(u.id, w.id) and not exists (select 1 from listings l where l.id = p_listing and u.id in (l.poster_id, l.taker_id)) then
    if not w.allow_head_take then
      out := out || _rule('R14', 'block', 'ผู้อนุมัติ', 'คุณเป็นผู้อนุมัติของหอนี้');
    elsif not exists (select 1 from users x where x.ward_id = w.id and x.status = 'active' and x.id <> u.id and _is_head(x.id, w.id)) then
      out := out || _rule('R14', 'block', 'ผู้อนุมัติ', 'ยังไม่มีผู้รักษาการอนุมัติแทนคุณ');
    end if;
  end if;
  if lower(e.period) <= now() then out := out || _rule('R09', 'block', 'เริ่มแล้ว', 'เวรนี้เริ่มไปแล้ว'); end if;
  if _month_locked(e.ward_id, e.duty_date) then out := out || _rule('R13', 'block', 'ล็อกแล้ว', 'ตารางเดือนนี้ล็อกแล้ว'); end if;

  if u.position <> owner.position then out := out || _rule('R12', 'block', 'คนละตำแหน่ง', 'ตำแหน่งไม่ตรงกัน จึงขึ้นแทนกันไม่ได้'); end if;
  if u.employment_type = any(w.blocked_employment_types) then
    out := out || _rule('R12', 'block', 'ประเภทจ้าง', 'หอนี้ไม่ให้ประเภทการจ้างนี้รับเวรเพิ่ม');
  elsif u.employment_type <> owner.employment_type then
    out := out || _rule('R12', 'info', 'ต่างประเภทจ้าง', 'ประเภทการจ้างต่างกัน ยอดเบิกรวมของหออาจเปลี่ยน');
  end if;

  if w.is_specialty and not exists (select 1 from user_competencies where user_id = u.id and ward_id = w.id) then
    out := out || _rule('R05', 'block', 'competency', 'ยังไม่ผ่าน competency ของหอนี้');
  end if;
  if e.is_incharge and (not u.can_be_incharge or u.is_orientation) then
    out := out || _rule('R06', 'block', 'หัวหน้าเวร', 'เวรหัวหน้าเวรต้องให้ผู้มีคุณสมบัติรับ');
  elsif u.is_orientation then
    select coalesce(x.nickname, x.full_name) into mentor from roster_entries r join users x on x.id = r.user_id
    where r.ward_id = e.ward_id and r.is_active and r.id <> e.id and r.id is distinct from p_give and r.user_id <> u.id and r.period && e.period
      and x.position = u.position and not x.is_orientation and (x.is_senior or x.can_be_incharge) order by r.is_incharge desc, x.employee_no limit 1;
    if mentor is null then
      out := out || _rule('R11', 'block', 'ไม่มีพี่เลี้ยง', 'อยู่ในช่วงปฐมนิเทศ และผลัดนี้ไม่มีพี่เลี้ยง');
    else
      out := out || _rule('R11', 'warn', 'ปฐมนิเทศ', 'อยู่ในช่วงปฐมนิเทศ พี่เลี้ยงในผลัดคือ ' || mentor);
    end if;
    if w.orient_night_cap is not null and (select pay_category from shift_templates where id = e.shift_template_id) = 'night' then
      select 1 + (select count(*) from roster_entries r join shift_templates t on t.id = r.shift_template_id where r.user_id = u.id and r.is_active and r.source in ('swap','cover')
                    and t.pay_category = 'night' and r.id is distinct from p_give and r.id <> e.id and date_trunc('week', r.duty_date::timestamp) = date_trunc('week', e.duty_date::timestamp))
               + (select count(*) from shift_holds h join listings l on l.id = h.listing_id
                    join roster_entries r on r.id = case when h.user_id = l.taker_id then l.roster_entry_id else l.offered_entry_id end join shift_templates t on t.id = r.shift_template_id
                  where h.user_id = u.id and h.listing_id is distinct from p_listing and t.pay_category = 'night' and date_trunc('week', h.duty_date::timestamp) = date_trunc('week', e.duty_date::timestamp)) into n;
      if n > w.orient_night_cap then
        out := out || _rule('R15', 'block', 'ดึก ' || n || ' เวร', 'ปฐมนิเทศรับเวรดึกจากคนอื่นได้ไม่เกิน ' || w.orient_night_cap || ' เวรต่อสัปดาห์');
      end if;
    end if;
  end if;

  -- R04 เวลาชน
  if exists (select 1 from roster_entries r where r.user_id = u.id and r.is_active and r.id is distinct from p_give
             and r.id <> e.id and r.period && e.period) then
    out := out || _rule('R04', 'block', 'เวรชน', 'ชนกับเวรที่มีอยู่แล้ว');
  elsif exists (select 1 from shift_holds h where h.user_id = u.id and h.listing_id is distinct from p_listing and h.period && e.period)
     or exists (select 1 from leave_records l where l.user_id = u.id and l.deleted_at is null and e.period &&
                tstzrange(l.starts_on::timestamp at time zone 'Asia/Bangkok', (l.ends_on + 1)::timestamp at time zone 'Asia/Bangkok')) then
    out := out || _rule('R04', 'block', 'ลาหรือจองไว้', 'ชนกับวันลาหรือเวรที่รับไว้แล้ว');
  end if;

  -- เวรรอบ ๆ ถ้ารับแล้ว รวมเวรที่รับไว้แต่ยังรออนุมัติ
  select array_agg(p) into shifts from (
    select r.period p from roster_entries r where r.user_id = u.id and r.is_active and r.id is distinct from p_give and r.id <> e.id
      and r.period && tstzrange(lower(e.period) - interval '9 days', upper(e.period) + interval '9 days')
    union all
    select h.period from shift_holds h where h.user_id = u.id and h.listing_id is distinct from p_listing
      and h.period && tstzrange(lower(e.period) - interval '9 days', upper(e.period) + interval '9 days')
    union all select e.period) x;

  -- R02 ทำงานต่อเนื่องโดยไม่มีช่วงพัก เพดานนี้ห้ามเสมอ ไม่ขึ้นกับโหมดเตือนหรือห้ามของเกณฑ์ชั่วโมง
  run_lo := lower(e.period); run_hi := upper(e.period);
  loop
    changed := false;
    foreach s in array shifts loop
      if upper(s) = run_lo then run_lo := lower(s); changed := true; end if;
      if lower(s) = run_hi then run_hi := upper(s); changed := true; end if;
    end loop;
    exit when not changed;
  end loop;
  hrs := extract(epoch from run_hi - run_lo) / 3600;
  if hrs > w.max_run_hours then
    out := out || _rule('R02', 'block', 'ต่อเนื่อง ' || trim_scale(hrs) || ' ชม.', 'ทำงานต่อเนื่อง ' || trim_scale(hrs) || ' ชม. เกินเพดาน ' || w.max_run_hours || ' ชม.');
  elsif run_lo < lower(e.period) or run_hi > upper(e.period) then
    out := out || _rule('R02', case when w.allow_double_shift then 'warn' else 'block' end, 'ควง ' || trim_scale(hrs) || ' ชม.',
      'เป็นเวรควง รวมทำงานต่อเนื่อง ' || trim_scale(hrs) || ' ชม.');
  end if;

  -- R03 ชั่วโมงทำงาน
  select * into pol from work_hour_policies where ward_id = w.id and effective_from <= e.duty_date
  order by effective_from desc limit 1;
  if found then
    lvl := case pol.mode when 'block' then 'block' else 'override' end;
    for d in select generate_series(date_trunc('day', lower(e.period) at time zone 'Asia/Bangkok'),
                                    (upper(e.period) - interval '1 second') at time zone 'Asia/Bangkok', interval '1 day') at time zone 'Asia/Bangkok' loop
      select greatest(hrs, sum(extract(epoch from upper(x * tstzrange(d, d + interval '1 day')) - lower(x * tstzrange(d, d + interval '1 day')))) / 3600)
        into hrs from unnest(shifts) x where x && tstzrange(d, d + interval '1 day');
    end loop;
    if hrs > pol.max_hours_day then
      out := out || _rule('R03', lvl, trim_scale(round(hrs,1)) || ' ชม./วัน',
        'ทำงาน ' || trim_scale(round(hrs,1)) || ' ชม.ในวันเดียว เกินเกณฑ์ ' || trim_scale(pol.max_hours_day) || ' ชม.');
    end if;

    select min(extract(epoch from g) / 3600) into gap from (
      select lower(e.period) - upper(x) g from unnest(shifts) x where upper(x) < lower(e.period)
      union all select lower(x) - upper(e.period) from unnest(shifts) x where lower(x) > upper(e.period)) y;
    if gap < pol.min_rest_hours then
      out := out || _rule('R03', lvl, 'พัก ' || trim_scale(round(gap,1)) || ' ชม.',
        'พักระหว่างเวรเหลือ ' || trim_scale(round(gap,1)) || ' ชม. ต่ำกว่าเกณฑ์ ' || trim_scale(pol.min_rest_hours) || ' ชม.');
    end if;

    select max(h) into hrs from (
      select sum(extract(epoch from upper(x * wk) - lower(x * wk))) / 3600 h
      from (select distinct tstzrange(m at time zone 'Asia/Bangkok', (m + interval '7 days') at time zone 'Asia/Bangkok') wk
            from unnest(array[date_trunc('week', lower(e.period) at time zone 'Asia/Bangkok'),
                              date_trunc('week', (upper(e.period) - interval '1 second') at time zone 'Asia/Bangkok')]) m) ws
      join unnest(shifts) x on x && wk group by wk) z;
    if hrs > pol.max_hours_week then
      out := out || _rule('R03', lvl, trim_scale(round(hrs,1)) || ' ชม./สัปดาห์',
        'สัปดาห์นั้นรวม ' || trim_scale(round(hrs,1)) || ' ชม. เกินเกณฑ์ ' || trim_scale(pol.max_hours_week) || ' ชม.');
    end if;
  end if;

  -- R10 เพดานเวรต่อเดือน
  if w.monthly_shift_cap is not null then
    select 1 + (select count(*) from roster_entries r where r.user_id = u.id and r.is_active and r.id is distinct from p_give
                  and r.id <> e.id and month_of(r.duty_date) = month_of(e.duty_date))
             + (select count(*) from shift_holds h where h.user_id = u.id and h.listing_id is distinct from p_listing
                  and month_of(h.duty_date) = month_of(e.duty_date)) into n;
    if n > w.monthly_shift_cap then
      out := out || _rule('R10', 'block', n || ' เวร/เดือน', 'เดือนนี้จะครบ ' || n || ' เวร เกินเพดาน ' || w.monthly_shift_cap);
    elsif n >= w.monthly_shift_cap - 1 then
      out := out || _rule('R10', 'warn', n || ' เวร/เดือน', 'เดือนนี้จะครบ ' || n || ' เวร ใกล้เพดาน ' || w.monthly_shift_cap);
    end if;
  end if;

  if owner.is_senior and not u.is_senior then
    select count(*) into n from roster_entries r join users x on x.id = r.user_id
    where r.ward_id = e.ward_id and r.is_active and r.duty_date = e.duty_date and r.shift_template_id = e.shift_template_id
      and r.id <> e.id and x.is_senior;
    if n < w.min_senior then
      out := out || _rule('R07', 'warn', 'อาวุโสเหลือ ' || n, 'ผลัดนี้จะเหลือพยาบาลอาวุโส ' || n || ' คน ต่ำกว่าเกณฑ์ ' || w.min_senior || ' คน');
    end if;
  end if;
  return out;
end $$;

-- เรื่องยอดเบิกเป็นเรื่องของผู้อนุมัติ ผู้รับไม่ต้องเห็น
create function app._for_taker(j jsonb) returns jsonb language sql immutable as
$$ select jsonb_path_query_array(j, '$[*] ? (@.level != "info")') $$;
create function app._has_override(j jsonb) returns boolean language sql immutable as
$$ select jsonb_path_exists(j, '$.*[*] ? (@.level == "override")') $$;

create or replace function app.rules_for_me(p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  select * into l from listings where id = p_listing;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  return _for_taker(_check_rules(uid(), l.roster_entry_id, null, l.id));
end $$;

create function app._swap_options(p_user uuid, l app.listings)
returns table (entry_id uuid, mine jsonb, theirs jsonb)
language sql stable security definer set search_path = app, pg_temp as $$
  select r.id, _for_taker(_check_rules(p_user, l.roster_entry_id, r.id, l.id)), _for_taker(_check_rules(l.poster_id, r.id, l.roster_entry_id, l.id))
  from roster_entries r
  where r.user_id = p_user and r.is_active and r.duty_status = 'scheduled' and lower(r.period) > now()
    and (l.wanted_dates is null or r.duty_date = any(l.wanted_dates))
    and not exists (select 1 from entry_claims c where c.roster_entry_id = r.id)
    and not _month_locked(r.ward_id, r.duty_date)
  order by r.period
$$;

create or replace function app.swap_options(p_listing uuid)
returns table (entry_id uuid, mine jsonb, theirs jsonb)
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  select * into l from listings where id = p_listing;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  return query select * from _swap_options(uid(), l);
end $$;

create or replace function app.rules_for_listing(p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings; a jsonb; b jsonb := '[]'; approver boolean;
begin
  select * into l from listings where id = p_listing;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  approver := has_role(l.ward_id, array['ward_head']) or is_incharge_for(l.id);
  if l.taker_id is null or l.status not in ('matched','pending_approval') or not (approver or uid() in (l.poster_id, l.taker_id)) then
    return jsonb_build_object('taker','[]'::jsonb,'poster','[]'::jsonb); end if;
  a := _check_rules(l.taker_id, l.roster_entry_id, l.offered_entry_id, l.id);
  if l.offered_entry_id is not null then b := _check_rules(l.poster_id, l.offered_entry_id, l.roster_entry_id, l.id); end if;
  if not approver then a := _for_taker(a); b := _for_taker(b); end if;
  return jsonb_build_object('taker', a, 'poster', b);
end $$;

-- ภาระของผู้รับในสัปดาห์ของเวรนี้ (จันทร์–อาทิตย์) รวมเวรที่กำลังจะรับ (B-14)
create function app.taker_load(p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings; wk tstzrange; s timestamp;
begin
  select * into l from listings where id = p_listing;
  if not found or l.taker_id is null or not (has_role(l.ward_id, array['ward_head']) or is_incharge_for(l.id)) then return null; end if;
  s := date_trunc('week', l.starts_at at time zone 'Asia/Bangkok');
  wk := tstzrange(s at time zone 'Asia/Bangkok', (s + interval '7 days') at time zone 'Asia/Bangkok');
  return (with x as (
      select r.period p, t.pay_category c, r.source in ('swap','cover') moved from roster_entries r join shift_templates t on t.id = r.shift_template_id
      where r.user_id = l.taker_id and r.is_active and r.period && wk and not (r.id is not distinct from l.offered_entry_id and l.status in ('matched','pending_approval'))
      union all
      select h.period, t.pay_category, true from shift_holds h join listings z on z.id = h.listing_id
        join roster_entries r on r.id = case when h.user_id = z.taker_id then z.roster_entry_id else z.offered_entry_id end join shift_templates t on t.id = r.shift_template_id
      where h.user_id = l.taker_id and h.period && wk)
    select jsonb_build_object('shifts', count(*), 'nights', count(*) filter (where c = 'night'), 'moved', count(*) filter (where moved),
      'doubles', (select count(*) from x a join x b on upper(a.p) = lower(b.p)),
      'hours', round(coalesce(sum(extract(epoch from upper(p * wk) - lower(p * wk))) / 3600, 0))) from x);
end $$;

------------------------------------------------------------ ลงประกาศ: แจ้งเฉพาะคนที่รับได้จริงและอยากรู้ พร้อมชื่อผู้ประกาศ
create or replace function app.publish_listing(p_entry uuid, p_kind text, p_reason text, p_wanted date[], p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; e roster_entries; w wards; l listings; c record; lbl text; who text;
begin
  r := _idem_begin(p_key); if r is not null then return r; end if;
  select * into e from roster_entries where id = p_entry for update;
  if not found or e.user_id <> uid() or not is_member(e.ward_id) then perform _fail(404, 'ไม่พบเวรนี้ในตารางของคุณ'); end if;
  if not e.is_active then perform _fail(409, 'เวรนี้ถูกเปลี่ยนไปแล้ว รีเฟรชแล้วลองใหม่'); end if;
  if lower(e.period) <= now() or e.duty_status <> 'scheduled' then perform _fail(422, 'ประกาศได้เฉพาะเวรที่ยังไม่เริ่ม'); end if;
  if _month_locked(e.ward_id, e.duty_date) then perform _fail(422, 'ตารางเดือนนี้ล็อกแล้ว'); end if;
  select * into w from wards where id = e.ward_id;
  insert into listings (ward_id, poster_id, roster_entry_id, kind, reason, wanted_dates, is_urgent, starts_at)
  values (e.ward_id, uid(), e.id, p_kind, p_reason,
          case when p_kind = 'swap' and cardinality(p_wanted) > 0 then p_wanted end,
          lower(e.period) - now() < make_interval(hours => w.min_notice_hours), lower(e.period))
  returning * into l;
  begin
    insert into entry_claims values (e.id, l.id);
  exception when unique_violation then perform _fail(409, 'เวรนี้มีประกาศที่ยังเดินเรื่องอยู่');
  end;
  insert into approval_logs (listing_id, to_status, event, actor_id, reason) values (l.id, 'open', 'publish', uid(), p_reason);

  lbl := _entry_label(e.id); who := _name(uid());
  for c in select u.id from users u where u.ward_id = e.ward_id and u.status = 'active' and u.id <> uid() and u.takes_shifts
             and u.position = (select position from users where id = uid()) and (u.notify_scope = 'eligible' or (u.notify_scope = 'urgent' and l.is_urgent)) loop
    if (case p_kind when 'swap' then exists (select 1 from _swap_options(c.id, l) o where not _has_block(o.mine) and not _has_block(o.theirs))
       else not _has_block(_check_rules(c.id, e.id, null, l.id)) end) then
      insert into notifications (user_id, title, body, url, is_urgent, event)
      values (c.id, case when l.is_urgent then 'ด่วน: ' else '' end || who || case p_kind when 'swap' then ' ขอแลก' else ' หาคนอยู่แทน ' end || lbl,
              'คุณรับได้ แตะเพื่อดูรายละเอียด', '/listing/' || l.id, l.is_urgent, 'publish') on conflict do nothing;
    end if;
  end loop;
  if l.is_urgent then
    insert into notifications (user_id, title, body, url, is_urgent, event)
    select distinct r2.user_id, 'ด่วน: ผลัดของคุณกำลังหาคนแทน ' || who, lbl, '/listing/' || l.id, true, 'publish' from roster_entries r2
    where r2.ward_id = e.ward_id and r2.is_active and r2.is_incharge and r2.period && e.period and r2.user_id <> uid() on conflict do nothing;
  end if;
  return _idem_end(p_key, jsonb_build_object('id', l.id, 'status', 'open', 'urgent', l.is_urgent));
end $$;

-- สรุปวันละครั้งหลัง 17:00 สำหรับคนที่เลือกแบบนี้
create function app._daily_digest() returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare u record; n int; done int := 0; k text;
begin
  if (now() at time zone 'Asia/Bangkok')::time < time '17:00' then return 0; end if;
  for u in select id, ward_id from users where notify_scope = 'daily' and status = 'active' and takes_shifts loop
    k := 'digest:' || u.id || ':' || today();
    if exists (select 1 from notifications where dedupe_key = k) then continue; end if;
    select count(*) into n from listings l where l.ward_id = u.ward_id and l.status = 'open' and l.starts_at > now() and l.poster_id <> u.id
      and case l.kind when 'swap' then exists (select 1 from _swap_options(u.id, l) o where not _has_block(o.mine) and not _has_block(o.theirs))
          else not _has_block(_check_rules(u.id, l.roster_entry_id, null, l.id)) end;
    if n > 0 then perform _notify(u.id, 'วันนี้มี ' || n || ' เวรที่คุณรับได้', 'แตะเพื่อดูบนกระดานเวร', '/board?f=ok', false, k); done := done + 1; end if;
  end loop;
  return done;
end $$;

------------------------------------------------------------ อนุมัติ: เกินชั่วโมงในช่วงเตือนต้องพิมพ์เหตุผล (B-03)
create function app._need_reason(j jsonb, p_reason text) returns void language plpgsql as $$
begin
  if app._has_override(j) and length(coalesce(trim(p_reason), '')) < 10 then
    perform app._fail(422, 'เกินเกณฑ์ชั่วโมงทำงาน ต้องพิมพ์เหตุผลที่อนุมัติอย่างน้อย 10 ตัวอักษร', j::text); end if;
end $$;

create or replace function app.decide_listing(p_listing uuid, p_approve boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; j jsonb; st text; msg text;
begin
  l := _get_listing(p_listing);
  perform _require_role(l.ward_id, array['ward_head']);
  if uid() in (l.poster_id, l.taker_id) then perform _fail(403, 'อนุมัติรายการของตัวเองไม่ได้ ให้ผู้รักษาการอนุมัติแทน'); end if;
  if l.status not in ('pending_approval','provisional') then perform _fail(409, 'รายการนี้ถูกตัดสินไปแล้ว'); end if;
  if not p_approve and coalesce(trim(p_reason), '') = '' then perform _fail(422, 'ใส่เหตุผลที่ไม่อนุมัติ'); end if;

  if p_approve then
    if l.status = 'pending_approval' then
      if l.starts_at <= now() then perform _fail(422, 'เวรเริ่มไปแล้ว อนุมัติย้อนหลังไม่ได้'); end if;
      perform _lock_users(array[l.poster_id, l.taker_id]);
      j := rules_for_listing(l.id);  -- ตารางอาจเปลี่ยนตั้งแต่ตอนกดรับ
      msg := coalesce(_first_block(j -> 'taker'), _first_block(j -> 'poster'));
      if msg is not null then perform _fail(422, 'อนุมัติไม่ได้: ' || msg, j::text); end if;
      perform _need_reason(j, p_reason);
      perform _apply_roster(l);
    end if;
    st := 'approved';
  elsif l.status = 'pending_approval' then
    perform _release(l.id); st := 'rejected';
  else
    if not exists (select 1 from roster_entries where listing_id = l.id and is_active and lower(period) <= now()) then perform _revert_roster(l); end if;
    st := 'reversed';
  end if;
  update listings set decided_by = uid(), decided_at = now(), decision_reason = nullif(trim(p_reason), '') where id = l.id;
  perform _set_status(l, st, case when p_approve then case when _has_override(j) then 'approve_override' else 'approve' end else 'reject' end, nullif(trim(p_reason), ''), j);
  if p_approve then
    perform _issue_document(l.id);
    if l.status = 'pending_approval' then perform _notify_effective(l, 'หัวหน้าหออนุมัติแล้ว');
    else
      perform _notify(l.taker_id, 'หัวหน้าหออนุมัติย้อนหลังแล้ว', _entry_label(l.roster_entry_id), '/listing/' || l.id);
      perform _notify(l.poster_id, 'หัวหน้าหออนุมัติย้อนหลังแล้ว', _entry_label(l.roster_entry_id), '/listing/' || l.id);
    end if;
  else
    perform _notify(l.poster_id, 'ไม่อนุมัติ' || _entry_label(l.roster_entry_id), 'เหตุผล: ' || trim(p_reason) ||
      case when st = 'rejected' then ' — คุณยังต้องขึ้นเวรเดิม' else '' end, '/listing/' || l.id, true);
    perform _notify(l.taker_id, 'ไม่อนุมัติ' || _entry_label(l.roster_entry_id), 'เหตุผล: ' || trim(p_reason), '/listing/' || l.id, true);
  end if;
  return jsonb_build_object('id', l.id, 'status', st);
end $$;

drop function app.provisional_approve(uuid);
create function app.provisional_approve(p_listing uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; j jsonb; msg text; w wards;
begin
  l := _get_listing(p_listing);
  if not is_incharge_for(l.id) then perform _fail(403, 'เฉพาะหัวหน้าเวรของผลัดนี้หรือผลัดปัจจุบัน'); end if;
  if l.status <> 'pending_approval' then perform _fail(409, 'สถานะเปลี่ยนไปแล้ว รีเฟรชแล้วลองใหม่'); end if;
  select * into w from wards where id = l.ward_id;
  if l.starts_at - now() >= make_interval(hours => w.min_notice_hours) then perform _fail(422, 'ยังมีเวลาพอให้หัวหน้าหออนุมัติตามปกติ'); end if;
  if l.starts_at <= now() then perform _fail(422, 'เวรเริ่มไปแล้ว'); end if;
  perform _lock_users(array[l.poster_id, l.taker_id]);
  j := rules_for_listing(l.id);
  msg := coalesce(_first_block(j -> 'taker'), _first_block(j -> 'poster'));
  if msg is not null then perform _fail(422, 'รับรองไม่ได้: ' || msg, j::text); end if;
  perform _need_reason(j, p_reason);
  perform _apply_roster(l);
  perform _set_status(l, 'provisional', 'provisional_approve', nullif(trim(p_reason), ''), j);
  perform _notify_effective(l, 'หัวหน้าเวรรับรองแล้ว');
  perform _notify_heads(l.ward_id, 'รออนุมัติย้อนหลัง: ' || _entry_label(l.roster_entry_id),
    _name(uid()) || ' รับรองหน้างานแล้ว อนุมัติภายใน ' || w.provisional_days || ' วัน', '/listing/' || l.id, true);
  return jsonb_build_object('id', l.id, 'status', 'provisional');
end $$;

-- ทุกครั้งที่กฎกันการรับหรืออนุมัติ เก็บไว้ให้หัวหน้าดูว่ากฎข้อไหนติดบ่อย
create table app.rule_log (
  id bigint generated always as identity primary key,
  ward_id uuid not null references app.wards,
  listing_id uuid not null references app.listings on delete cascade,
  user_id uuid references app.users,
  stage text not null,
  code text not null,
  created_at timestamptz not null default now()
);
create index on app.rule_log (ward_id, created_at);
create function app._log_rules(p_listing uuid, p_user uuid, p_stage text, j jsonb) returns void
language sql security definer set search_path = app, pg_temp as $$
  insert into rule_log (ward_id, listing_id, user_id, stage, code)
  select l.ward_id, l.id, p_user, p_stage, c from listings l, (select distinct x ->> 'code' c from jsonb_path_query(j, '$.**{0 to 2} ? (@.level == "block" || @.level == "override")') x) y where l.id = p_listing and c is not null
$$;

------------------------------------------------------------ ยืนยันการขึ้นเวรแบบกลุ่ม (B-06)
create function app._on_leave(p_user uuid, p_period tstzrange) returns boolean
language sql stable security definer set search_path = app, pg_temp as $$
  select exists (select 1 from leave_records l where l.user_id = p_user and l.deleted_at is null and p_period &&
    tstzrange(l.starts_on::timestamp at time zone 'Asia/Bangkok', (l.ends_on + 1)::timestamp at time zone 'Asia/Bangkok'))
$$;

-- p_entries ว่าง = ทุกเวรที่จบแล้วในเดือน ข้ามคนที่ทำเครื่องหมายไม่มาและคนที่มีวันลา
create function app.confirm_shifts(p_ward uuid, p_month date, p_entries uuid[]) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare n int; lv int;
begin
  perform _require_role(p_ward, array['ward_head']);
  if _month_locked(p_ward, p_month) then perform _fail(422, 'เดือนนี้ล็อกแล้ว'); end if;
  update roster_entries set duty_status = 'worked', duty_marked_by = uid(), duty_marked_at = now()
  where ward_id = p_ward and is_active and month_of(duty_date) = p_month and duty_status = 'scheduled' and upper(period) <= now()
    and (p_entries is null or id = any(p_entries)) and not _on_leave(user_id, period);
  get diagnostics n = row_count;
  select count(*) into lv from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month and duty_status = 'scheduled' and upper(period) <= now() and _on_leave(user_id, period);
  return jsonb_build_object('confirmed', n, 'on_leave', lv);
end $$;

create or replace function app.lock_month(p_ward uuid, p_month date, p_confirm_rest boolean) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare n int; lv int;
begin
  perform _require_role(p_ward, array['ward_head']);
  if _month_locked(p_ward, p_month) then perform _fail(409, 'เดือนนี้ล็อกแล้ว'); end if;
  if not exists (select 1 from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month) then perform _fail(422, 'เดือนนี้ยังไม่มีตารางเวร'); end if;
  if exists (select 1 from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month and upper(period) > now()) then
    perform _fail(422, 'ล็อกได้หลังเวรสุดท้ายของเดือนจบแล้ว'); end if;
  select count(*) into n from listings l join roster_entries e on e.id in (l.roster_entry_id, l.offered_entry_id)
  where l.ward_id = p_ward and l.status in ('pending_approval','provisional','cancel_requested') and month_of(e.duty_date) = p_month;
  if n > 0 then perform _fail(422, 'ยังมีคำขอของเดือนนี้ค้างอนุมัติ'); end if;
  select count(*), count(*) filter (where _on_leave(user_id, period)) into n, lv from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month and duty_status = 'scheduled';
  if n > 0 and not p_confirm_rest then perform _fail(422, 'ยังมี ' || n || ' เวรที่ไม่ได้ยืนยันว่าขึ้นจริง'); end if;
  if lv > 0 then perform _fail(422, 'มี ' || lv || ' เวรที่ตรงกับวันลา ต้องระบุในตารางก่อนว่ามาหรือไม่มา'); end if;
  update roster_entries set duty_status = 'worked', duty_marked_by = uid(), duty_marked_at = now()
  where ward_id = p_ward and is_active and month_of(duty_date) = p_month and duty_status = 'scheduled';
  insert into roster_months values (p_ward, p_month, now(), uid())
  on conflict (ward_id, month) do update set locked_at = now(), locked_by = uid();
  return jsonb_build_object('locked', true, 'confirmed', n);
end $$;

-- วันลา: เก็บแถวไว้พร้อมผู้ลบ (B-16)
create or replace function app.delete_leave(p_id uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l leave_records;
begin
  select * into l from leave_records where id = p_id and deleted_at is null for update;
  if not found or not has_role(l.ward_id, array['ward_head','scheduler']) then perform _fail(403, 'คุณไม่มีสิทธิ์ลบวันลานี้'); end if;
  update leave_records set deleted_at = now(), deleted_by = uid() where id = p_id;
  return '{"ok":true}';
end $$;

------------------------------------------------------------ สมาชิกที่ไม่ขึ้นเวร และค่าตั้งใหม่ของหอ (B-07)
create function app.set_takes_shifts(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users;
begin
  select * into u from users where id = p_user for update;
  if not found then perform _fail(404, 'ไม่พบสมาชิก'); end if;
  perform _require_role(u.ward_id, array['ward_head']);
  if not p_on and exists (select 1 from roster_entries where user_id = u.id and is_active and upper(period) > now()) then
    perform _fail(422, 'คนนี้ยังมีเวรข้างหน้า เอาออกจากตารางก่อน'); end if;
  update users set takes_shifts = p_on where id = u.id;
end $$;

create function app.save_ward_rules(p_ward uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head']);
  update wards set
    max_run_hours = (p ->> 'max_run_hours')::int, allow_head_take = (p ->> 'allow_head_take')::boolean, pay_mode = p ->> 'pay_mode',
    orient_night_cap = nullif(p ->> 'orient_night_cap', '')::int, ot_after_shifts = nullif(p ->> 'ot_after_shifts', '')::int
  where id = p_ward;
end $$;

------------------------------------------------------------ สรุปเบิก: ส่วนเพิ่มวันหยุดและ OT (B-21) ไม่คิดจนกว่าหอจะใส่อัตรา
drop function app.my_pay_lines(date);
drop function app.ward_pay_lines(uuid, date);
drop function app._pay_lines(uuid, date, uuid);
create function app._rate(p_ward uuid, p_emp text, p_cat text, p_day date) returns numeric
language sql stable security definer set search_path = app, pg_temp as $$
  select amount from pay_rates where ward_id = p_ward and employment_type = p_emp and pay_category = p_cat and effective_from <= p_day order by effective_from desc limit 1
$$;
create type app.pay_line as (user_id uuid, duty_date date, code text, pay_category text, is_incharge boolean, hours numeric, is_holiday boolean,
  duty_status text, rate numeric, incharge_rate numeric, holiday_rate numeric, is_ot boolean, ot_rate numeric);
create function app._pay_lines(p_ward uuid, p_month date, p_user uuid) returns setof app.pay_line
language sql stable security definer set search_path = app, pg_temp as $$
  with x as (
    select e.*, t.code, t.pay_category, u.employment_type, exists (select 1 from holidays h where h.hospital_id = u.hospital_id and h.day = e.duty_date) hol,
      -- เวรที่ไม่ได้มาไม่กินโควตา OT
      case when e.duty_status <> 'absent' then count(*) filter (where e.duty_status <> 'absent') over (partition by e.user_id order by e.period) end nth, w.ot_after_shifts
    from roster_entries e join shift_templates t on t.id = e.shift_template_id join users u on u.id = e.user_id join wards w on w.id = e.ward_id
    where e.ward_id = p_ward and e.is_active and month_of(e.duty_date) = p_month and (p_user is null or e.user_id = p_user))
  select x.user_id, x.duty_date, x.code, x.pay_category, x.is_incharge, round((extract(epoch from upper(x.period) - lower(x.period)) / 3600)::numeric, 1), x.hol, x.duty_status,
    _rate(p_ward, x.employment_type, x.pay_category, x.duty_date), case when x.is_incharge then _rate(p_ward, x.employment_type, 'incharge', x.duty_date) end,
    case when x.hol then _rate(p_ward, x.employment_type, 'holiday', x.duty_date) end, coalesce(x.nth > x.ot_after_shifts, false),
    case when x.nth > x.ot_after_shifts then _rate(p_ward, x.employment_type, 'ot', x.duty_date) end
  from x
$$;
create function app.my_pay_lines(p_month date) returns setof app.pay_line
language sql stable security definer set search_path = app, pg_temp as
$$ select p.* from users u, _pay_lines(u.ward_id, p_month, u.id) p where u.id = uid() $$;
create function app.ward_pay_lines(p_ward uuid, p_month date) returns setof app.pay_line
language plpgsql stable security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head','finance']);
  return query select * from _pay_lines(p_ward, p_month, null);
end $$;

------------------------------------------------------------ จ่ายกันเอง + สลิป (B-22)
alter table app.payments add column mode text not null default 'simulated' check (mode in ('direct','simulated')), add column sent_at timestamptz;
alter table app.payments drop constraint payments_status_check;
-- simulated: held → paid | refunded   direct: due → sent → paid | void
alter table app.payments add constraint payments_status_check check (status in ('held','paid','refunded','due','sent','void'));
create table app.payment_slips (
  payment_id bigint primary key references app.payments on delete cascade,
  mime text not null check (mime in ('image/jpeg','image/png','image/webp')),
  data bytea not null check (octet_length(data) <= 3000000),
  created_at timestamptz not null default now()
);

create or replace function app._hold(p_listing uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; n int; pid bigint; m text;
begin
  select amount into n from listing_prices where listing_id = p_listing;
  if not found then return; end if;
  select * into l from listings where id = p_listing;
  select pay_mode into m from wards where id = l.ward_id;
  insert into payments (ward_id, listing_id, payer_id, payee_id, amount, mode, status)
  values (l.ward_id, l.id, l.poster_id, l.taker_id, n, m, case m when 'direct' then 'due' else 'held' end) returning id into pid;
  if m = 'simulated' and not _wallet_add(l.poster_id, -n, 'hold', pid) then
    perform _fail(422, 'เงินในกระเป๋าไม่พอ ต้องมี ' || _baht(n) || ' เติมเงินก่อนแล้วลงนามใหม่'); end if;
end $$;

create or replace function app._settle(p_listing uuid, p_to text) returns boolean
language plpgsql security definer set search_path = app, pg_temp as $$
declare p payments; lbl text;
begin
  select * into p from payments where listing_id = p_listing order by id desc limit 1 for update;
  if not found or p.status = p_to then return true; end if;
  select _entry_label(roster_entry_id) into lbl from listings where id = p_listing;

  if p.mode = 'direct' then
    -- ระบบไม่แตะเงินจริง แค่เตือนให้จ่ายหรือคืนกันเอง
    if p_to = 'paid' and p.status = 'due' then
      perform _notify(p.payer_id, 'ถึงเวลาจ่ายค่าตอบแทน ' || _baht(p.amount), _name(p.payee_id) || ' ขึ้น' || lbl || 'แล้ว โอนแล้วแนบสลิป', '/listing/' || p_listing);
    elsif p_to = 'refunded' and p.status = 'due' then
      update payments set status = 'void', settled_at = now() where id = p.id;
    elsif p_to = 'refunded' and p.status in ('sent','paid') then
      perform _notify(p.payee_id, 'ต้องคืนเงิน ' || _baht(p.amount), lbl || ' ไม่มีผลแล้ว คืนให้ ' || _name(p.payer_id) || ' โดยตรง', '/listing/' || p_listing, true);
      perform _notify(p.payer_id, 'ขอเงิน ' || _baht(p.amount) || ' คืนได้', lbl || ' ไม่มีผลแล้ว ติดต่อ ' || _name(p.payee_id) || ' โดยตรง', '/listing/' || p_listing, true);
    end if;
    return true;
  end if;

  if p_to = 'paid' then
    if p.status = 'refunded' and not _wallet_add(p.payer_id, -p.amount, 'charge', p.id) then return false; end if;
    perform _wallet_add(p.payee_id, p.amount, 'receive', p.id);
  else
    if p.status = 'paid' and not _wallet_add(p.payee_id, -p.amount, 'clawback', p.id) then return false; end if;
    perform _wallet_add(p.payer_id, p.amount, 'refund', p.id);
  end if;
  update payments set status = p_to, settled_at = now() where id = p.id;
  if p_to = 'paid' then
    perform _notify(p.payee_id, 'ได้รับเงินท็อป ' || _baht(p.amount), lbl || ' จาก ' || _name(p.payer_id) || ' (เงินสมมติ)', '/listing/' || p_listing);
    perform _notify(p.payer_id, 'จ่ายเงินท็อป ' || _baht(p.amount) || 'แล้ว', lbl || ' ให้ ' || _name(p.payee_id) || ' (เงินสมมติ)', '/listing/' || p_listing);
  else
    perform _notify(p.payer_id, 'คืนเงินท็อป ' || _baht(p.amount) || ' เข้ากระเป๋าแล้ว', lbl || ' (เงินสมมติ)', '/listing/' || p_listing);
    if p.status = 'paid' then
      perform _notify(p.payee_id, 'หักเงินท็อป ' || _baht(p.amount) || ' คืนผู้ขาย', lbl || ' (เงินสมมติ)', '/listing/' || p_listing); end if;
  end if;
  return true;
end $$;

create function app._direct_payment(p_listing uuid) returns app.payments
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; p payments;
begin
  l := _get_listing(p_listing);
  select * into p from payments where listing_id = l.id order by id desc limit 1 for update;
  if not found or uid() not in (p.payer_id, p.payee_id) then perform _fail(403, 'คุณไม่ใช่คู่ของรายการนี้'); end if;
  if p.mode <> 'direct' or l.status not in ('approved','provisional') then perform _fail(409, 'รายการนี้บันทึกการจ่ายตอนนี้ไม่ได้'); end if;
  return p;
end $$;

create function app.send_slip(p_listing uuid, p_mime text, p_data bytea) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare p payments := _direct_payment(p_listing);
begin
  if p.payer_id <> uid() then perform _fail(403, 'เฉพาะผู้จ่ายแนบสลิปได้'); end if;
  if p.status not in ('due','sent') then perform _fail(409, 'รายการนี้ปิดไปแล้ว'); end if;
  insert into payment_slips (payment_id, mime, data) values (p.id, p_mime, p_data) on conflict (payment_id) do update set mime = excluded.mime, data = excluded.data, created_at = now();
  update payments set status = 'sent', sent_at = now() where id = p.id;
  perform _notify(p.payee_id, _name(p.payer_id) || ' แนบสลิป ' || _baht(p.amount) || 'แล้ว', 'ตรวจในบัญชีของคุณก่อนกดยืนยันรับเงิน', '/listing/' || p_listing);
  return jsonb_build_object('id', p_listing, 'status', 'sent');
end $$;

create function app.confirm_payment(p_listing uuid, p_received boolean) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare p payments := _direct_payment(p_listing);
begin
  if p.payee_id <> uid() then perform _fail(403, 'เฉพาะผู้รับเงินยืนยันได้'); end if;
  if p.status not in ('due','sent') or (not p_received and p.status <> 'sent') then perform _fail(409, 'รายการนี้ปิดไปแล้ว'); end if;
  update payments set status = case when p_received then 'paid' else 'due' end, settled_at = case when p_received then now() end where id = p.id;
  perform _notify(p.payer_id, _name(p.payee_id) || case when p_received then ' ยืนยันรับเงินแล้ว' else ' แจ้งว่ายังไม่ได้รับเงิน' end, _baht(p.amount), '/listing/' || p_listing, not p_received);
  return jsonb_build_object('id', p_listing, 'status', case when p_received then 'paid' else 'due' end);
end $$;

create or replace function app.wallet_move(p_kind text, p_amount int, p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; w wards; b int;
begin
  r := _idem_begin(p_key); if r is not null then return r; end if;
  select x.* into w from wards x join users u on u.ward_id = x.id where u.id = uid() and u.status = 'active' and u.takes_shifts;
  if not found then perform _fail(403, 'คุณไม่มีสิทธิ์ทำรายการนี้'); end if;
  if p_kind not in ('topup','withdraw') then perform _fail(422, 'ประเภทรายการไม่ถูกต้อง'); end if;
  if p_amount is null or p_amount not between 1 and 20000 then perform _fail(422, 'ใส่จำนวนเงิน 1–20,000 บาท'); end if;
  if p_kind = 'topup' then
    if not w.sell_enabled or w.pay_mode <> 'simulated' then perform _fail(422, 'หอนี้ไม่ได้ใช้กระเป๋าเงินสมมติ'); end if;
    select balance into b from wallets where user_id = uid() for update;
    if coalesce(b, 0) + p_amount > 100000 then perform _fail(422, 'กระเป๋าเก็บได้ไม่เกิน 100,000 บาท'); end if;
  end if;
  if not _wallet_add(uid(), case p_kind when 'topup' then p_amount else -p_amount end, p_kind) then perform _fail(422, 'เงินในกระเป๋าไม่พอ'); end if;
  return _idem_end(p_key, (select jsonb_build_object('balance', balance) from wallets where user_id = uid()));
end $$;

------------------------------------------------------------ สิทธิ์
revoke all on all functions in schema app from public;
grant execute on function app.set_notify_scope(text), app.mark_notification_read(uuid), app.taker_load(uuid), app.provisional_approve(uuid, text), app.confirm_shifts(uuid, date, uuid[]),
  app.set_takes_shifts(uuid, boolean), app.save_ward_rules(uuid, jsonb), app.my_pay_lines(date), app.ward_pay_lines(uuid, date),
  app.send_slip(uuid, text, bytea), app.confirm_payment(uuid, boolean) to app_user;
revoke all on app.rule_log, app.payment_slips from public;
grant select on app.rule_log, app.payment_slips to app_user;
alter table app.rule_log enable row level security;
alter table app.payment_slips enable row level security;
create policy r on app.rule_log for select to app_user using (app.has_role(ward_id, array['ward_head']));
create policy r on app.payment_slips for select to app_user using (exists (select 1 from app.payments p where p.id = payment_id and app.uid() in (p.payer_id, p.payee_id)));
