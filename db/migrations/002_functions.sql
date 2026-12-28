-- ทุกการเปลี่ยนสถานะเกิดในฟังก์ชันเหล่านี้ ภายใน transaction เดียว
-- รหัสผิดพลาด SW4xx ถูกแปลงเป็น HTTP status โดยฝั่งเว็บ และข้อความแสดงให้ผู้ใช้เห็นได้เลย
-- ฟังก์ชันที่ชื่อขึ้นต้นด้วย _ เป็นของภายใน ไม่เปิดให้ app_user เรียก

------------------------------------------------------------ ตัวช่วยพื้นฐาน
create function app.uid() returns uuid language sql stable as
$$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create function app.today() returns date language sql stable as
$$ select (now() at time zone 'Asia/Bangkok')::date $$;

create function app.month_of(d date) returns date language sql immutable as
$$ select date_trunc('month', d::timestamp)::date $$;

create function app.is_member(p_ward uuid) returns boolean
language sql stable security definer set search_path = app, pg_temp as $$
  select exists (select 1 from users u where u.id = uid() and u.status = 'active' and u.ward_id = p_ward)
$$;

create function app.has_role(p_ward uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = app, pg_temp as $$
  select exists (
    select 1 from user_roles r join users u on u.id = r.user_id
    where r.user_id = uid() and u.status = 'active' and r.ward_id = p_ward and r.role = any(p_roles)
      and today() >= r.valid_from and (r.valid_to is null or today() <= r.valid_to))
$$;

create function app.my_hospital() returns uuid
language sql stable security definer set search_path = app, pg_temp as
$$ select hospital_id from users where id = uid() $$;

create function app._fail(p_code int, p_msg text, p_detail text default '') returns void
language plpgsql as $$
begin
  raise exception using errcode = 'SW' || p_code, message = p_msg, detail = p_detail;
end $$;

create function app._require_role(p_ward uuid, p_roles text[]) returns void
language plpgsql stable security definer set search_path = app, pg_temp as $$
begin
  if not has_role(p_ward, p_roles) then perform _fail(403, 'คุณไม่มีสิทธิ์ทำรายการนี้'); end if;
end $$;

create function app._shift_period(t app.shift_templates, p_date date, p_night_rule text) returns tstzrange
language sql immutable as $$
  with s as (
    select case when p_night_rule = 'previous_day' and t.start_time < time '06:00'
                then p_date + 1 else p_date end as d)
  select tstzrange(
    (s.d + t.start_time) at time zone 'Asia/Bangkok',
    ((case when t.end_time <= t.start_time then s.d + 1 else s.d end) + t.end_time) at time zone 'Asia/Bangkok')
  from s
$$;

create function app._th_date(d date) returns text language sql immutable as $$
  select extract(day from d)::int || ' ' ||
    (array['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'])[extract(month from d)::int]
$$;

create function app._entry_label(p_entry uuid) returns text
language sql stable security definer set search_path = app, pg_temp as $$
  select 'เวร' || t.name || ' ' || _th_date(e.duty_date)
  from roster_entries e join shift_templates t on t.id = e.shift_template_id where e.id = p_entry
$$;

create function app._name(p_user uuid) returns text
language sql stable security definer set search_path = app, pg_temp as
$$ select coalesce(nickname, full_name) from users where id = p_user $$;

-- ล็อกรายคนตามลำดับ id เพื่อให้การตรวจกฎกับการเขียนตารางของคนเดียวกันไม่แทรกกัน
create function app._lock_users(p_users uuid[]) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare u uuid;
begin
  for u in select distinct x from unnest(p_users) x where x is not null order by x loop
    perform pg_advisory_xact_lock(hashtextextended('user:' || u, 0));
  end loop;
end $$;

------------------------------------------------------------ แจ้งเตือนและบันทึก
create function app._notify(p_user uuid, p_title text, p_body text, p_url text,
                            p_urgent boolean default false, p_dedupe text default null) returns void
language sql security definer set search_path = app, pg_temp as $$
  insert into notifications (user_id, title, body, url, is_urgent, dedupe_key)
  select p_user, p_title, p_body, p_url, p_urgent, p_dedupe where p_user is not null
  on conflict (dedupe_key) do nothing
$$;

create function app._notify_heads(p_ward uuid, p_title text, p_body text, p_url text,
                                  p_urgent boolean default false, p_dedupe text default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare h uuid;
begin
  for h in select distinct r.user_id from user_roles r join users u on u.id = r.user_id
           where r.ward_id = p_ward and r.role = 'ward_head' and u.status = 'active'
             and today() >= r.valid_from and (r.valid_to is null or today() <= r.valid_to) loop
    perform _notify(h, p_title, p_body, p_url, p_urgent, case when p_dedupe is null then null else p_dedupe || ':' || h end);
  end loop;
end $$;

create function app._set_status(l app.listings, p_to text, p_event text, p_reason text default null,
                                p_snapshot jsonb default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  update listings set status = p_to, version = version + 1, updated_at = now() where id = l.id;
  insert into approval_logs (listing_id, from_status, to_status, event, actor_id, reason, snapshot)
  values (l.id, l.status, p_to, p_event, uid(), p_reason, p_snapshot);
end $$;

create function app._audit() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
declare o jsonb; n jsonb;
begin
  if tg_op <> 'INSERT' then o := to_jsonb(old) - 'pdf'; end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new) - 'pdf'; end if;
  if tg_op = 'UPDATE' and o = n then return null; end if;
  insert into audit_log (table_name, row_id, action, old_data, new_data, actor_id)
  values (tg_table_name, coalesce(n, o) ->> 'id', tg_op, o, n, uid());
  return null;
end $$;

create function app._append_only() returns trigger language plpgsql as $$
begin raise exception 'ตาราง % เพิ่มได้อย่างเดียว ห้ามแก้หรือลบ', tg_table_name using errcode = 'SW403'; end $$;

do $$
declare t text;
begin
  foreach t in array array['wards','users','user_roles','shift_templates','work_hour_policies','pay_rates',
    'roster_months','roster_entries','listings','leave_records','documents'] loop
    execute format('create trigger audit after insert or update or delete on app.%I for each row execute function app._audit()', t);
  end loop;
  foreach t in array array['audit_log','approval_logs','roster_amendments'] loop
    execute format('create trigger append_only before update or delete on app.%I for each row execute function app._append_only()', t);
    execute format('create trigger append_only_truncate before truncate on app.%I for each statement execute function app._append_only()', t);
  end loop;
end $$;

------------------------------------------------------------ กฎ R02–R13
create function app._month_locked(p_ward uuid, p_date date) returns boolean
language sql stable security definer set search_path = app, pg_temp as $$
  select exists (select 1 from roster_months where ward_id = p_ward and month = month_of(p_date) and locked_at is not null)
$$;

-- ตรวจว่า p_user รับเวร p_entry ได้ไหม โดยถือว่าสละ p_give ไปแล้ว (กรณีแลก)
-- คืนรายการ [{code, level: block|warn, message}]
create function app._check_rules(p_user uuid, p_entry uuid, p_give uuid, p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare
  e roster_entries; u users; owner users; w wards; pol work_hour_policies;
  out jsonb := '[]'; shifts tstzrange[]; s tstzrange; lvl text;
  run_lo timestamptz; run_hi timestamptz; changed boolean; hrs numeric; gap numeric; n int; d timestamptz;
begin
  select * into strict e from roster_entries where id = p_entry;
  select * into strict u from users where id = p_user;
  select * into strict owner from users where id = e.user_id;
  select * into strict w from wards where id = e.ward_id;

  if u.status <> 'active' or u.ward_id <> e.ward_id then
    return jsonb_build_array(jsonb_build_object('code','R08','level','block','message','รับได้เฉพาะคนในหอเดียวกัน'));
  end if;
  if lower(e.period) <= now() then
    out := out || jsonb_build_object('code','R09','level','block','message','เวรนี้เริ่มไปแล้ว');
  end if;
  if _month_locked(e.ward_id, e.duty_date) then
    out := out || jsonb_build_object('code','R13','level','block','message','ตารางเดือนนี้ล็อกแล้ว');
  end if;

  -- R12 ตำแหน่งและประเภทการจ้าง
  if u.position <> owner.position then
    out := out || jsonb_build_object('code','R12','level','block','message','ตำแหน่งไม่ตรงกัน จึงขึ้นแทนกันไม่ได้');
  end if;
  if u.employment_type = any(w.blocked_employment_types) then
    out := out || jsonb_build_object('code','R12','level','block','message','หอนี้ไม่ให้ประเภทการจ้างนี้รับเวรเพิ่ม');
  elsif u.employment_type <> owner.employment_type then
    out := out || jsonb_build_object('code','R12','level','warn','message','ประเภทการจ้างต่างกัน ยอดเบิกรวมของหออาจเปลี่ยน');
  end if;

  if w.is_specialty and not exists (select 1 from user_competencies where user_id = u.id and ward_id = w.id) then
    out := out || jsonb_build_object('code','R05','level','block','message','ยังไม่ผ่าน competency ของหอนี้');
  end if;
  if e.is_incharge and (not u.can_be_incharge or u.is_orientation) then
    out := out || jsonb_build_object('code','R06','level','block','message','เวรหัวหน้าเวรต้องให้ผู้มีคุณสมบัติรับ');
  elsif u.is_orientation then
    out := out || jsonb_build_object('code','R11','level','warn','message','ผู้รับอยู่ในช่วงปฐมนิเทศ ต้องมีพี่เลี้ยงในผลัด');
  end if;

  -- R04 เวลาชน
  if exists (select 1 from roster_entries r where r.user_id = u.id and r.is_active and r.id is distinct from p_give
             and r.id <> e.id and r.period && e.period) then
    out := out || jsonb_build_object('code','R04','level','block','message','ชนกับเวรที่มีอยู่แล้ว');
  elsif exists (select 1 from shift_holds h where h.user_id = u.id and h.listing_id is distinct from p_listing and h.period && e.period)
     or exists (select 1 from leave_records l where l.user_id = u.id and e.period &&
                tstzrange(l.starts_on::timestamp at time zone 'Asia/Bangkok', (l.ends_on + 1)::timestamp at time zone 'Asia/Bangkok')) then
    out := out || jsonb_build_object('code','R04','level','block','message','ชนกับวันลาหรือเวรที่รับไว้แล้ว');
  end if;

  -- ตารางของผู้รับรอบ ๆ เวรนี้ ถ้ารับแล้ว
  select array_agg(p) into shifts from (
    select r.period p from roster_entries r where r.user_id = u.id and r.is_active and r.id is distinct from p_give and r.id <> e.id
      and r.period && tstzrange(lower(e.period) - interval '9 days', upper(e.period) + interval '9 days')
    union all
    select h.period from shift_holds h where h.user_id = u.id and h.listing_id is distinct from p_listing
      and h.period && tstzrange(lower(e.period) - interval '9 days', upper(e.period) + interval '9 days')
    union all select e.period) x;

  -- R02 เวรควง = ต่อกันโดยไม่มีช่วงพัก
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
  if run_lo < lower(e.period) or run_hi > upper(e.period) then
    out := out || jsonb_build_object('code','R02','level', case when w.allow_double_shift then 'warn' else 'block' end,
      'message', 'เป็นเวรควง รวมทำงานต่อเนื่อง ' || trim_scale(hrs) || ' ชม.');
  end if;

  -- R03 ชั่วโมงทำงาน
  select * into pol from work_hour_policies where ward_id = w.id and effective_from <= e.duty_date
  order by effective_from desc limit 1;
  if found then
    lvl := pol.mode;
    -- ชั่วโมงต่อวัน: นับทั้งช่วงที่ทำต่อเนื่องและยอดรวมในวันปฏิทิน ใช้ค่าที่มากกว่า
    for d in select generate_series(date_trunc('day', lower(e.period) at time zone 'Asia/Bangkok'),
                                    (upper(e.period) - interval '1 second') at time zone 'Asia/Bangkok', interval '1 day') at time zone 'Asia/Bangkok' loop
      select greatest(hrs, sum(extract(epoch from upper(x * tstzrange(d, d + interval '1 day')) - lower(x * tstzrange(d, d + interval '1 day')))) / 3600)
        into hrs from unnest(shifts) x where x && tstzrange(d, d + interval '1 day');
    end loop;
    if hrs > pol.max_hours_day then
      out := out || jsonb_build_object('code','R03','level',lvl,'message',
        'ทำงาน ' || trim_scale(round(hrs,1)) || ' ชม.ในวันเดียว เกินเกณฑ์ ' || trim_scale(pol.max_hours_day) || ' ชม.');
    end if;

    select min(extract(epoch from g) / 3600) into gap from (
      select lower(e.period) - upper(x) g from unnest(shifts) x where upper(x) < lower(e.period)
      union all select lower(x) - upper(e.period) from unnest(shifts) x where lower(x) > upper(e.period)) y;
    if gap < pol.min_rest_hours then
      out := out || jsonb_build_object('code','R03','level',lvl,'message',
        'พักระหว่างเวรเหลือ ' || trim_scale(round(gap,1)) || ' ชม. ต่ำกว่าเกณฑ์ ' || trim_scale(pol.min_rest_hours) || ' ชม.');
    end if;

    select max(h) into hrs from (
      select sum(extract(epoch from upper(x * wk) - lower(x * wk))) / 3600 h
      from (select distinct tstzrange(m at time zone 'Asia/Bangkok', (m + interval '7 days') at time zone 'Asia/Bangkok') wk
            from unnest(array[date_trunc('week', lower(e.period) at time zone 'Asia/Bangkok'),
                              date_trunc('week', (upper(e.period) - interval '1 second') at time zone 'Asia/Bangkok')]) m) ws
      join unnest(shifts) x on x && wk group by wk) z;
    if hrs > pol.max_hours_week then
      out := out || jsonb_build_object('code','R03','level',lvl,'message',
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
      out := out || jsonb_build_object('code','R10','level','block','message', 'เดือนนี้จะครบ ' || n || ' เวร เกินเพดาน ' || w.monthly_shift_cap);
    elsif n >= w.monthly_shift_cap - 1 then
      out := out || jsonb_build_object('code','R10','level','warn','message', 'เดือนนี้จะครบ ' || n || ' เวร ใกล้เพดาน ' || w.monthly_shift_cap);
    end if;
  end if;

  -- R07 ตำแหน่งเท่ากันเสมอ (R12) สัดส่วน RN:PN จึงไม่เปลี่ยน ตรวจเฉพาะจำนวนพยาบาลอาวุโส
  if owner.is_senior and not u.is_senior then
    select count(*) into n from roster_entries r join users x on x.id = r.user_id
    where r.ward_id = e.ward_id and r.is_active and r.duty_date = e.duty_date and r.shift_template_id = e.shift_template_id
      and r.id <> e.id and x.is_senior;
    if n < w.min_senior then
      out := out || jsonb_build_object('code','R07','level','warn','message',
        'ผลัดนี้จะเหลือพยาบาลอาวุโส ' || n || ' คน ต่ำกว่าเกณฑ์ ' || w.min_senior || ' คน');
    end if;
  end if;
  return out;
end $$;

create function app._has_block(j jsonb) returns boolean language sql immutable as
$$ select jsonb_path_exists(j, '$[*] ? (@.level == "block")') $$;

create function app._first_block(j jsonb) returns text language sql immutable as
$$ select x ->> 'message' from jsonb_array_elements(j) x where x ->> 'level' = 'block' limit 1 $$;

-- ฉันรับประกาศแบบอยู่เวรแทนนี้ได้ไหม
create function app.rules_for_me(p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  select * into l from listings where id = p_listing;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  return _check_rules(uid(), l.roster_entry_id, null, l.id);
end $$;

-- เวรของฉันที่เสนอแลกกลับได้ พร้อมผลตรวจกฎของทั้งสองฝั่ง
create function app.swap_options(p_listing uuid)
returns table (entry_id uuid, mine jsonb, theirs jsonb)
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  select * into l from listings where id = p_listing;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  return query
    select r.id, _check_rules(uid(), l.roster_entry_id, r.id, l.id), _check_rules(l.poster_id, r.id, l.roster_entry_id, l.id)
    from roster_entries r
    where r.user_id = uid() and r.is_active and r.duty_status = 'scheduled' and lower(r.period) > now()
      and (l.wanted_dates is null or r.duty_date = any(l.wanted_dates))
      and not exists (select 1 from entry_claims c where c.roster_entry_id = r.id)
      and not _month_locked(r.ward_id, r.duty_date)
    order by r.period;
end $$;

-- คำเตือนที่หัวหน้าหอ คู่กรณี และหัวหน้าเวรเห็น
create function app.rules_for_listing(p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare l listings; a jsonb; b jsonb := '[]';
begin
  select * into l from listings where id = p_listing;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  -- ผลตรวจบอกเป็นนัยถึงวันลาและชั่วโมงงาน จึงให้เห็นเฉพาะคนที่เกี่ยวข้อง
  if l.taker_id is null or l.status not in ('matched','pending_approval')
     or not (uid() in (l.poster_id, l.taker_id) or has_role(l.ward_id, array['ward_head']) or is_incharge_for(l.id)) then return jsonb_build_object('taker','[]'::jsonb,'poster','[]'::jsonb); end if;
  a := _check_rules(l.taker_id, l.roster_entry_id, l.offered_entry_id, l.id);
  if l.offered_entry_id is not null then b := _check_rules(l.poster_id, l.offered_entry_id, l.roster_entry_id, l.id); end if;
  return jsonb_build_object('taker', a, 'poster', b);
end $$;

------------------------------------------------------------ วงจรของประกาศ
create function app._release(p_listing uuid, p_keep_entry uuid default null) returns void
language sql security definer set search_path = app, pg_temp as $$
  delete from shift_holds where listing_id = p_listing;
  delete from entry_claims where listing_id = p_listing and roster_entry_id is distinct from p_keep_entry;
$$;

create function app._get_listing(p_listing uuid) returns app.listings
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  select * into l from listings where id = p_listing for update;
  if not found or not is_member(l.ward_id) then perform _fail(404, 'ไม่พบประกาศนี้'); end if;
  return l;
end $$;

-- คืนผลเดิมเมื่อ client ส่งซ้ำด้วยคีย์เดิม (E02)
create function app._idem_begin(p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb;
begin
  if p_key is null then perform _fail(400, 'ขาด Idempotency-Key'); end if;
  perform pg_advisory_xact_lock(hashtextextended('idem:' || uid() || p_key, 0));
  select response into r from idempotency_keys where user_id = uid() and key = p_key;
  return r;
end $$;

create function app._idem_end(p_key text, p_response jsonb) returns jsonb
language sql security definer set search_path = app, pg_temp as $$
  insert into idempotency_keys (user_id, key, response) values (uid(), p_key, p_response) returning response
$$;

create function app.publish_listing(p_entry uuid, p_kind text, p_reason text, p_wanted date[], p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; e roster_entries; w wards; l listings; c record; lbl text;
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

  lbl := _entry_label(e.id);
  for c in select u.id from users u where u.ward_id = e.ward_id and u.status = 'active' and u.id <> uid() and u.position =
             (select position from users where id = uid()) loop
    if p_kind = 'swap' or not _has_block(_check_rules(c.id, e.id, null, l.id)) then
      perform _notify(c.id, case when l.is_urgent then 'ด่วน: ' else '' end ||
        case p_kind when 'swap' then 'มีคนขอแลก' else 'หาคนอยู่แทน ' end || lbl, 'แตะเพื่อดูรายละเอียด', '/listing/' || l.id, l.is_urgent);
    end if;
  end loop;
  if l.is_urgent then
    for c in select r2.user_id id from roster_entries r2 where r2.ward_id = e.ward_id and r2.is_active and r2.is_incharge
               and r2.period && e.period and r2.user_id <> uid() loop
      perform _notify(c.id, 'ด่วน: ผลัดของคุณกำลังหาคนแทน', lbl, '/listing/' || l.id, true);
    end loop;
  end if;
  return _idem_end(p_key, jsonb_build_object('id', l.id, 'status', 'open', 'urgent', l.is_urgent));
end $$;

-- ผู้รับกดรับ = ลงนามฝั่งผู้รับไปพร้อมกัน (เว็บตรวจ PIN ก่อนเรียก)
create function app.accept_listing(p_listing uuid, p_offered uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; l listings; e roster_entries; o roster_entries; w wards; j jsonb;
begin
  r := _idem_begin(p_key); if r is not null then return r; end if;
  l := _get_listing(p_listing);
  if l.poster_id = uid() then perform _fail(422, 'รับประกาศของตัวเองไม่ได้'); end if;
  if l.status <> 'open' then perform _fail(409, 'มีผู้รับแล้ว หรือประกาศนี้ปิดไปแล้ว'); end if;
  perform _lock_users(array[l.poster_id, uid()]);
  select * into e from roster_entries where id = l.roster_entry_id;
  if not e.is_active then perform _fail(409, 'เวรนี้ถูกเปลี่ยนไปแล้ว'); end if;
  select * into w from wards where id = l.ward_id;

  if l.kind = 'swap' then
    select * into o from roster_entries where id = p_offered for update;
    if not found or o.user_id <> uid() or not o.is_active or o.duty_status <> 'scheduled' or lower(o.period) <= now() then
      perform _fail(422, 'เลือกเวรของคุณที่จะแลกกลับก่อน'); end if;
    if l.wanted_dates is not null and not o.duty_date = any(l.wanted_dates) then
      perform _fail(422, 'ผู้ประกาศไม่ได้เปิดรับวันที่นี้'); end if;
    if _month_locked(o.ward_id, o.duty_date) then perform _fail(422, 'ตารางเดือนของเวรที่เสนอล็อกแล้ว'); end if;
  elsif p_offered is not null then perform _fail(422, 'ประกาศนี้ไม่ต้องแลกเวรกลับ');
  end if;

  j := _check_rules(uid(), e.id, o.id, l.id);
  if _has_block(j) then perform _fail(422, _first_block(j), j::text); end if;
  if o.id is not null then
    j := _check_rules(l.poster_id, o.id, e.id, l.id);
    if _has_block(j) then perform _fail(422, 'ผู้ประกาศรับเวรนี้ไม่ได้: ' || _first_block(j), j::text); end if;
  end if;

  begin
    insert into shift_holds (listing_id, user_id, period, duty_date) values (l.id, uid(), e.period, e.duty_date);
    if o.id is not null then
      insert into shift_holds (listing_id, user_id, period, duty_date) values (l.id, l.poster_id, o.period, o.duty_date);
      insert into entry_claims values (o.id, l.id);
    end if;
  exception
    when exclusion_violation then perform _fail(409, 'ชนกับเวรอื่นที่รับไว้แล้ว');
    when unique_violation then perform _fail(409, 'เวรที่เสนอแลกผูกกับประกาศอื่นอยู่');
  end;
  update listings set taker_id = uid(), offered_entry_id = o.id, taker_signed_at = now(), poster_signed_at = null,
    sign_deadline = least(now() + make_interval(hours => w.sign_timeout_hours), l.starts_at) where id = l.id;
  perform _set_status(l, 'matched', 'accept');
  perform _notify(l.poster_id, _name(uid()) || ' รับ' || _entry_label(e.id) || 'แล้ว', 'ตรวจแล้วลงนามเพื่อส่งให้หัวหน้าหอ',
    '/listing/' || l.id, l.is_urgent);
  return _idem_end(p_key, jsonb_build_object('id', l.id, 'status', 'matched'));
end $$;

create function app.sign_listing(p_listing uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  l := _get_listing(p_listing);
  if l.poster_id <> uid() then perform _fail(403, 'เฉพาะผู้ประกาศลงนามขั้นนี้ได้'); end if;
  if l.status <> 'matched' then perform _fail(409, 'สถานะเปลี่ยนไปแล้ว รีเฟรชแล้วลองใหม่'); end if;
  update listings set poster_signed_at = now(), sign_deadline = null where id = l.id;
  perform _set_status(l, 'pending_approval', 'both_signed');
  perform _notify_heads(l.ward_id, 'รออนุมัติ: ' || _entry_label(l.roster_entry_id),
    _name(l.poster_id) || ' → ' || _name(l.taker_id), '/listing/' || l.id, l.is_urgent);
  perform _notify(l.taker_id, _name(l.poster_id) || ' ลงนามแล้ว', 'ส่งให้หัวหน้าหออนุมัติแล้ว', '/listing/' || l.id);
  return jsonb_build_object('id', l.id, 'status', 'pending_approval');
end $$;

create function app._reopen(l app.listings, p_event text, p_reason text default null) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _release(l.id, l.roster_entry_id);
  update listings set taker_id = null, offered_entry_id = null, taker_signed_at = null, poster_signed_at = null, sign_deadline = null
  where id = l.id;
  perform _set_status(l, 'open', p_event, p_reason, jsonb_build_object('taker_id', l.taker_id, 'offered_entry_id', l.offered_entry_id));
end $$;

-- ผู้ประกาศไม่เอาผู้รับคนนี้
create function app.decline_taker(p_listing uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  l := _get_listing(p_listing);
  if l.poster_id <> uid() then perform _fail(403, 'เฉพาะผู้ประกาศทำได้'); end if;
  if l.status <> 'matched' then perform _fail(409, 'สถานะเปลี่ยนไปแล้ว รีเฟรชแล้วลองใหม่'); end if;
  perform _reopen(l, 'decline_taker');
  perform _notify(l.taker_id, 'ผู้ประกาศไม่ได้ลงนามรับคู่นี้', _entry_label(l.roster_entry_id) || ' คุณไม่ต้องขึ้นเวรนี้', '/listing/' || l.id);
  return jsonb_build_object('id', l.id, 'status', 'open');
end $$;

-- ถอนตัวหรือยกเลิกก่อนมีผล (E04) ผู้รับถอน = ประกาศเปิดใหม่, ผู้ประกาศถอน = ยกเลิก
create function app.withdraw_listing(p_listing uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; late boolean;
begin
  l := _get_listing(p_listing);
  if uid() not in (l.poster_id, coalesce(l.taker_id, l.poster_id)) then perform _fail(403, 'คุณไม่ใช่คู่ของรายการนี้'); end if;
  if l.status not in ('open','matched','pending_approval') then
    perform _fail(409, case when l.status in ('approved','provisional') then 'มีผลแล้ว ต้องขอยกเลิกผ่านหัวหน้าหอ' else 'รายการนี้ปิดไปแล้ว' end);
  end if;
  late := l.is_urgent or l.starts_at - now() < (select make_interval(hours => min_notice_hours) from wards where id = l.ward_id);
  if uid() = l.taker_id then
    perform _reopen(l, case when late then 'late_withdraw' else 'withdraw' end);
    perform _notify(l.poster_id, _name(uid()) || ' ถอนตัว', _entry_label(l.roster_entry_id) || ' กลับไปเปิดหาคนใหม่ คุณยังเป็นเจ้าของเวร', '/listing/' || l.id, late);
    return jsonb_build_object('id', l.id, 'status', 'open');
  end if;
  perform _release(l.id);
  perform _set_status(l, 'cancelled', case when late and l.taker_id is not null then 'late_cancel' else 'cancel' end);
  perform _notify(l.taker_id, 'ผู้ประกาศยกเลิกแล้ว', _entry_label(l.roster_entry_id) || ' คุณไม่ต้องขึ้นเวรนี้', '/listing/' || l.id, late);
  return jsonb_build_object('id', l.id, 'status', 'cancelled');
end $$;

-- สลับเวรในตารางจริง
create function app._apply_roster(l app.listings) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare n int;
begin
  perform _lock_users(array[l.poster_id, l.taker_id]);
  update roster_entries set is_active = false where id in (l.roster_entry_id, l.offered_entry_id) and is_active;
  get diagnostics n = row_count;
  if n <> (case when l.offered_entry_id is null then 1 else 2 end) then perform _fail(409, 'ตารางเวรถูกแก้ระหว่างทาง ให้ประกาศใหม่'); end if;
  perform _release(l.id);
  begin
    insert into roster_entries (ward_id, user_id, duty_date, shift_template_id, period, is_incharge, source, listing_id, replaces_id, created_by)
    select ward_id, case when id = l.roster_entry_id then l.taker_id else l.poster_id end, duty_date, shift_template_id, period,
           is_incharge, l.kind, l.id, id, uid()
    from roster_entries where id in (l.roster_entry_id, l.offered_entry_id);
  exception when exclusion_violation then perform _fail(409, 'มีเวรชนกันในตารางจริง');
  end;
end $$;

create function app._revert_roster(l app.listings) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare n int; want int := case when l.offered_entry_id is null then 1 else 2 end;
begin
  perform _lock_users(array[l.poster_id, l.taker_id]);
  if exists (select 1 from roster_entries r join entry_claims c on c.roster_entry_id = r.id where r.listing_id = l.id and r.is_active) then
    perform _fail(409, 'เวรนี้ถูกนำไปประกาศต่อ ให้ยกเลิกประกาศนั้นก่อน'); end if;
  if exists (select 1 from roster_entries r where r.listing_id = l.id and _month_locked(r.ward_id, r.duty_date)) then
    perform _fail(422, 'ตารางเดือนนี้ล็อกแล้ว ต้องใช้ใบแก้ไขเพิ่มเติม'); end if;
  update roster_entries set is_active = false where listing_id = l.id and is_active and lower(period) > now();
  get diagnostics n = row_count;
  if n <> want then perform _fail(409, 'มีเวรที่เริ่มแล้วหรือถูกเปลี่ยนต่อ ให้แก้ในตารางเวรโดยตรง'); end if;
  begin
    insert into roster_entries (ward_id, user_id, duty_date, shift_template_id, period, is_incharge, source, replaces_id, created_by)
    select o.ward_id, o.user_id, o.duty_date, o.shift_template_id, o.period, o.is_incharge, 'revert', r.id, uid()
    from roster_entries r join roster_entries o on o.id = r.replaces_id where r.listing_id = l.id;
  exception when exclusion_violation then perform _fail(409, 'เจ้าของเดิมมีเวรอื่นชนแล้ว ให้แก้ในตารางเวรโดยตรง');
  end;
end $$;

-- ออกเลขและเก็บข้อมูลหน้าเอกสาร ณ เวลาอนุมัติ
create function app._issue_document(p_listing uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; w wards; h hospitals; fy int; n int; snap jsonb;
begin
  select * into l from listings where id = p_listing;
  select * into w from wards where id = l.ward_id;
  select * into h from hospitals where id = w.hospital_id;
  fy := extract(year from today() + interval '3 months')::int + 543;  -- ปีงบประมาณเริ่ม 1 ต.ค.
  insert into doc_counters values (w.id, fy, 1) on conflict (ward_id, fiscal_year) do update set last_no = doc_counters.last_no + 1
  returning last_no into n;
  select jsonb_build_object(
    'hospital', h.name, 'ward', w.name, 'kind', l.kind, 'reason', l.reason, 'urgent', l.is_urgent,
    'submitted_at', l.poster_signed_at, 'approved_at', now(),
    'poster', (select jsonb_build_object('name', full_name, 'position', position, 'employment_type', employment_type, 'employee_no', employee_no, 'signed_at', l.poster_signed_at) from users where id = l.poster_id),
    'taker', (select jsonb_build_object('name', full_name, 'position', position, 'employment_type', employment_type, 'employee_no', employee_no, 'signed_at', l.taker_signed_at) from users where id = l.taker_id),
    'incharge', (select jsonb_build_object('name', u.full_name, 'position', u.position, 'signed_at', g.created_at) from approval_logs g join users u on u.id = g.actor_id
                 where g.listing_id = l.id and g.event = 'provisional_approve' order by g.id desc limit 1),
    'approver', (select jsonb_build_object('name', full_name, 'position', position, 'signed_at', now(), 'acting',
                   not exists (select 1 from user_roles r where r.user_id = uid() and r.ward_id = w.id and r.role = 'ward_head' and r.valid_to is null)) from users where id = uid()),
    'shift', _entry_json(l.roster_entry_id), 'return_shift', case when l.offered_entry_id is not null then _entry_json(l.offered_entry_id) end)
  into snap;
  insert into documents (ward_id, listing_id, doc_no, verify_token, snapshot, snapshot_hash)
  values (w.id, l.id, h.code || '-' || w.code || '-' || fy || '-' || lpad(n::text, 4, '0'),
          replace(gen_random_uuid()::text, '-', ''), snap, encode(sha256(convert_to(snap::text, 'UTF8')), 'hex'));
end $$;

create function app._entry_json(p_entry uuid) returns jsonb
language sql stable security definer set search_path = app, pg_temp as $$
  select jsonb_build_object('duty_date', e.duty_date, 'code', t.code, 'name', t.name, 'starts_at', lower(e.period), 'ends_at', upper(e.period), 'is_incharge', e.is_incharge)
  from roster_entries e join shift_templates t on t.id = e.shift_template_id where e.id = p_entry
$$;

create function app._notify_effective(l app.listings, p_title text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare c uuid; lbl text := _entry_label(l.roster_entry_id);
begin
  perform _notify(l.taker_id, p_title, 'คุณต้องขึ้น' || lbl, '/listing/' || l.id, l.is_urgent);
  perform _notify(l.poster_id, p_title, case when l.offered_entry_id is null then lbl || ' ไม่ใช่เวรของคุณแล้ว'
    else 'คุณขึ้น' || _entry_label(l.offered_entry_id) || ' แทน' end, '/listing/' || l.id, l.is_urgent);
  for c in select distinct r.user_id from roster_entries r join roster_entries e on e.id in (l.roster_entry_id, l.offered_entry_id)
           where r.ward_id = l.ward_id and r.is_active and r.is_incharge and r.duty_date = e.duty_date and r.shift_template_id = e.shift_template_id
             and r.user_id not in (l.poster_id, l.taker_id) loop
    perform _notify(c, 'คนในผลัดของคุณเปลี่ยน', _name(l.taker_id) || ' ขึ้นแทน ' || _name(l.poster_id) || ' ' || lbl, '/listing/' || l.id);
  end loop;
end $$;

create function app.decide_listing(p_listing uuid, p_approve boolean, p_reason text) returns jsonb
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
      perform _apply_roster(l);
    end if;
    st := 'approved';
  elsif l.status = 'pending_approval' then
    perform _release(l.id); st := 'rejected';
  else
    -- รับรองฉุกเฉินไปแล้ว: ถ้ายังไม่เริ่มเวรคืนตารางเดิม ถ้าเริ่มแล้วตารางคงตามคนที่ขึ้นจริง
    if not exists (select 1 from roster_entries where listing_id = l.id and is_active and lower(period) <= now()) then perform _revert_roster(l); end if;
    st := 'reversed';
  end if;
  update listings set decided_by = uid(), decided_at = now(), decision_reason = nullif(trim(p_reason), '') where id = l.id;
  perform _set_status(l, st, case when p_approve then 'approve' else 'reject' end, nullif(trim(p_reason), ''), j);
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

-- หัวหน้าเวรของผลัดนั้น หรือของผลัดที่กำลังขึ้นอยู่ตอนนี้
create function app.is_incharge_for(p_listing uuid) returns boolean
language sql stable security definer set search_path = app, pg_temp as $$
  select exists (
    select 1 from listings l join roster_entries e on e.id = l.roster_entry_id
    join roster_entries r on r.ward_id = l.ward_id and r.is_active and r.is_incharge and r.user_id = uid()
    where l.id = p_listing and uid() not in (l.poster_id, coalesce(l.taker_id, l.poster_id))
      and ((r.duty_date = e.duty_date and r.shift_template_id = e.shift_template_id) or r.period @> now()))
$$;

create function app.provisional_approve(p_listing uuid) returns jsonb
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
  perform _apply_roster(l);
  perform _set_status(l, 'provisional', 'provisional_approve', null, j);
  perform _notify_effective(l, 'หัวหน้าเวรรับรองแล้ว');
  perform _notify_heads(l.ward_id, 'รออนุมัติย้อนหลัง: ' || _entry_label(l.roster_entry_id),
    _name(uid()) || ' รับรองหน้างานแล้ว อนุมัติภายใน ' || w.provisional_days || ' วัน', '/listing/' || l.id, true);
  return jsonb_build_object('id', l.id, 'status', 'provisional');
end $$;

create function app.request_cancel(p_listing uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  l := _get_listing(p_listing);
  if uid() not in (l.poster_id, l.taker_id) then perform _fail(403, 'คุณไม่ใช่คู่ของรายการนี้'); end if;
  if l.status <> 'approved' then perform _fail(409, 'ขอยกเลิกได้เฉพาะรายการที่อนุมัติแล้ว'); end if;
  if coalesce(trim(p_reason), '') = '' then perform _fail(422, 'ใส่เหตุผลที่ขอยกเลิก'); end if;
  if exists (select 1 from roster_entries where listing_id = l.id and lower(period) <= now()) then perform _fail(422, 'มีเวรที่เริ่มไปแล้ว ยกเลิกไม่ได้'); end if;
  perform _set_status(l, 'cancel_requested', 'request_cancel', trim(p_reason));
  perform _notify_heads(l.ward_id, 'ขอยกเลิกรายการที่อนุมัติแล้ว', _entry_label(l.roster_entry_id) || ' โดย ' || _name(uid()), '/listing/' || l.id, true);
  perform _notify(case when uid() = l.poster_id then l.taker_id else l.poster_id end, _name(uid()) || ' ขอยกเลิก',
    'ยังต้องขึ้นเวรตามเดิมจนกว่าหัวหน้าหอจะอนุมัติ', '/listing/' || l.id, true);
  return jsonb_build_object('id', l.id, 'status', 'cancel_requested');
end $$;

create function app.decide_cancel(p_listing uuid, p_approve boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; st text := case when p_approve then 'cancelled' else 'approved' end; x uuid;
begin
  l := _get_listing(p_listing);
  perform _require_role(l.ward_id, array['ward_head']);
  if uid() in (l.poster_id, l.taker_id) then perform _fail(403, 'ตัดสินรายการของตัวเองไม่ได้'); end if;
  if l.status <> 'cancel_requested' then perform _fail(409, 'รายการนี้ถูกตัดสินไปแล้ว'); end if;
  if p_approve then
    perform _revert_roster(l);
    update documents set status = 'void', voided_at = now(), void_reason = coalesce(nullif(trim(p_reason), ''), 'ยกเลิกตามคำขอ'), pdf = null, pdf_sha256 = null
    where listing_id = l.id and status = 'final';
  end if;
  perform _set_status(l, st, case when p_approve then 'cancel_approved' else 'cancel_denied' end, nullif(trim(p_reason), ''));
  foreach x in array array[l.poster_id, l.taker_id] loop
    perform _notify(x, case when p_approve then 'ยกเลิกแล้ว กลับไปใช้เวรเดิม' else 'ไม่อนุมัติให้ยกเลิก ขึ้นเวรตามที่ตกลงไว้' end,
      _entry_label(l.roster_entry_id), '/listing/' || l.id, true);
  end loop;
  return jsonb_build_object('id', l.id, 'status', st);
end $$;

-- ปิดประกาศเมื่อเวรต้นทางถูกแก้ (E08) หรือคนพ้นสภาพ (E10)
create function app._cancel_for_entry(p_entry uuid, p_event text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  select x.* into l from listings x join entry_claims c on c.listing_id = x.id where c.roster_entry_id = p_entry for update of x;
  if not found then return; end if;
  if p_entry = l.offered_entry_id then
    perform _reopen(l, p_event);
  else
    perform _release(l.id);
    perform _set_status(l, 'cancelled', p_event);
  end if;
  perform _notify(l.poster_id, 'ประกาศมีการเปลี่ยนแปลงเพราะตารางเวรถูกแก้', _entry_label(l.roster_entry_id), '/listing/' || l.id, true);
  perform _notify(l.taker_id, 'รายการที่คุณรับไว้ถูกปลดเพราะตารางเวรถูกแก้', _entry_label(l.roster_entry_id), '/listing/' || l.id, true);
end $$;

------------------------------------------------------------ งานตามเวลา (เรียกโดยเซิร์ฟเวอร์ทุกนาที)
create function app.run_due() returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; n int := 0; r record;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('run_due', 0)) then return 0; end if;
  for l in select * from listings where status in ('open','matched','pending_approval') and starts_at <= now() for update skip locked loop
    perform _release(l.id);
    perform _set_status(l, 'expired', 'shift_started');
    perform _notify(l.poster_id, 'หมดเวลาหาคนแทน คุณยังเป็นเจ้าของเวร', _entry_label(l.roster_entry_id), '/listing/' || l.id, true);
    if l.taker_id is not null then
      perform _notify(l.taker_id, 'รายการหมดอายุก่อนอนุมัติ', _entry_label(l.roster_entry_id) || ' คุณไม่ต้องขึ้นเวรนี้', '/listing/' || l.id, true);
      perform _notify_heads(l.ward_id, 'คำขอหมดอายุก่อนอนุมัติ', _entry_label(l.roster_entry_id), '/listing/' || l.id);
    end if;
    n := n + 1;
  end loop;
  for l in select * from listings where status = 'matched' and sign_deadline <= now() for update skip locked loop
    perform _reopen(l, 'sign_timeout');
    perform _notify(l.poster_id, 'ไม่ได้ลงนามทันเวลา ประกาศเปิดใหม่แล้ว', _entry_label(l.roster_entry_id), '/listing/' || l.id);
    perform _notify(l.taker_id, 'ผู้ประกาศไม่ได้ลงนามทันเวลา', _entry_label(l.roster_entry_id) || ' คุณไม่ต้องขึ้นเวรนี้', '/listing/' || l.id);
    n := n + 1;
  end loop;
  for l in select * from listings where status = 'pending_approval' and starts_at < now() + interval '24 hours' loop
    perform _notify_heads(l.ward_id, 'ใกล้ถึงเวลาเวรแล้วยังไม่อนุมัติ', _entry_label(l.roster_entry_id), '/listing/' || l.id, true, 'pend24:' || l.id || ':' || l.version);
  end loop;
  for r in select e.id, e.user_id, e.listing_id, h.hrs from roster_entries e, (values (12),(2)) h(hrs)
           where e.is_active and e.listing_id is not null and e.duty_status = 'scheduled'
             and lower(e.period) > now() and lower(e.period) <= now() + make_interval(hours => h.hrs) loop
    perform _notify(r.user_id, 'อีกไม่เกิน ' || r.hrs || ' ชม. ถึงเวรที่แลกมา', _entry_label(r.id), '/listing/' || r.listing_id, false, 'rem' || r.hrs || ':' || r.id);
  end loop;
  for l in select x.* from listings x join wards w on w.id = x.ward_id
           where x.status = 'provisional' and x.updated_at + make_interval(days => w.provisional_days) < now() loop
    perform _notify_heads(l.ward_id, 'เลยกำหนดอนุมัติย้อนหลัง', _entry_label(l.roster_entry_id), '/listing/' || l.id, true, 'prov:' || l.id || ':' || today());
  end loop;
  delete from sessions where expires_at < now();
  delete from idempotency_keys where created_at < now() - interval '7 days';
  return n;
end $$;

------------------------------------------------------------ ตารางเวร
-- p_codes: [{"code":"บ","incharge":true}, ...] คือสิ่งที่ต้องการให้อยู่ในช่องนั้น คืน true ถ้ามีการเปลี่ยน
create function app._set_day(p_ward uuid, p_user uuid, p_date date, p_codes jsonb, p_source text, p_status text default 'scheduled') returns boolean
language plpgsql security definer set search_path = app, pg_temp as $$
declare w wards; e record; t shift_templates; c jsonb; changed boolean := false; keep text[] := '{}';
begin
  select * into w from wards where id = p_ward;
  for e in select r.*, st.code from roster_entries r join shift_templates st on st.id = r.shift_template_id
           where r.ward_id = p_ward and r.user_id = p_user and r.duty_date = p_date and r.is_active loop
    select x into c from jsonb_array_elements(p_codes) x where x ->> 'code' = e.code;
    if c is not null and coalesce((c ->> 'incharge')::boolean, false) = e.is_incharge then
      keep := keep || e.code;
    else
      perform _cancel_for_entry(e.id, 'roster_changed');
      update roster_entries set is_active = false where id = e.id;
      changed := true;
    end if;
  end loop;
  for c in select x from jsonb_array_elements(p_codes) x loop
    if c ->> 'code' = any(keep) then continue; end if;
    select * into t from shift_templates where ward_id = p_ward and code = c ->> 'code' and is_active;
    if not found then perform _fail(422, 'ไม่รู้จักรหัสผลัด "' || (c ->> 'code') || '"'); end if;
    begin
      insert into roster_entries (ward_id, user_id, duty_date, shift_template_id, period, is_incharge, source, duty_status, created_by)
      values (p_ward, p_user, p_date, t.id, _shift_period(t, p_date, w.night_rule), coalesce((c ->> 'incharge')::boolean, false), p_source, p_status, uid());
    exception when exclusion_violation then
      perform _fail(422, _name(p_user) || ' วันที่ ' || _th_date(p_date) || ': เวร' || t.name || 'ชนกับเวรอื่น');
    end;
    changed := true;
  end loop;
  return changed;
end $$;

create function app.edit_roster(p_user uuid, p_date date, p_codes jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users; locked boolean; old jsonb; ref text; changed boolean;
begin
  select * into u from users where id = p_user;
  if not found or not has_role(u.ward_id, array['ward_head','scheduler']) then perform _fail(403, 'คุณไม่มีสิทธิ์แก้ตารางนี้'); end if;
  locked := _month_locked(u.ward_id, p_date);
  if locked then
    perform _require_role(u.ward_id, array['ward_head']);
    if coalesce(trim(p_reason), '') = '' then perform _fail(422, 'เดือนนี้ล็อกแล้ว ต้องใส่เหตุผลเพื่อออกใบแก้ไขเพิ่มเติม'); end if;
  end if;
  perform _lock_users(array[p_user]);
  select coalesce(jsonb_agg(_entry_json(id) order by period), '[]') into old from roster_entries where user_id = p_user and duty_date = p_date and is_active;
  changed := _set_day(u.ward_id, p_user, p_date, p_codes, 'admin_edit', case when locked then 'worked' else 'scheduled' end);
  if changed and locked then
    select 'AM-' || to_char(month_of(p_date), 'YYYYMM') || '-' || lpad((count(*) + 1)::text, 3, '0') || '-' || substr(gen_random_uuid()::text, 1, 4) into ref
      from roster_amendments where ward_id = u.ward_id and month = month_of(p_date);
    insert into roster_amendments (ward_id, month, ref_no, user_id, duty_date, reason, old_value, new_value, created_by)
    select u.ward_id, month_of(p_date), ref, p_user, p_date, trim(p_reason), old,
      coalesce((select jsonb_agg(_entry_json(id) order by period) from roster_entries where user_id = p_user and duty_date = p_date and is_active), '[]'), uid();
  end if;
  if changed then perform _notify(p_user, 'ตารางเวรของคุณเปลี่ยน', 'วันที่ ' || _th_date(p_date), '/', p_date <= today() + 2); end if;
  return jsonb_build_object('changed', changed, 'amendment', ref);
end $$;

-- นำเข้าทั้งเดือนแบบทั้งหมดหรือไม่เลย p_rows: [{"user_id":..., "days": {"1":[{"code":"ช"}], ...}}]
create function app.import_roster(p_ward uuid, p_month date, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare row jsonb; d int; n int := 0; days int; uid_ uuid;
begin
  perform _require_role(p_ward, array['ward_head','scheduler']);
  if _month_locked(p_ward, p_month) then perform _fail(422, 'เดือนนี้ล็อกแล้ว นำเข้าทับไม่ได้'); end if;
  if exists (select 1 from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month and source in ('swap','cover')) then
    perform _fail(422, 'เดือนนี้มีเวรที่แลกและอนุมัติแล้ว การนำเข้าจะเขียนทับ ให้แก้ทีละช่องในตารางแทน'); end if;
  days := extract(day from (p_month + interval '1 month - 1 day'))::int;
  perform _lock_users((select array_agg((x ->> 'user_id')::uuid) from jsonb_array_elements(p_rows) x));
  for row in select x from jsonb_array_elements(p_rows) x loop
    uid_ := (row ->> 'user_id')::uuid;
    if not exists (select 1 from users where id = uid_ and ward_id = p_ward) then perform _fail(422, 'มีรายชื่อที่ไม่อยู่ในหอนี้'); end if;
    -- ล้างช่องที่เปลี่ยนก่อนทั้งเดือน แล้วค่อยใส่ใหม่ กันเวรข้ามวันชนกันชั่วคราว
    for d in 1..days loop
      if exists (select 1 from roster_entries r join shift_templates t on t.id = r.shift_template_id
                 where r.user_id = uid_ and r.is_active and r.duty_date = p_month + (d - 1)
                   and not coalesce(row -> 'days' -> d::text, '[]') @> jsonb_build_array(jsonb_build_object('code', t.code))) then
        perform _set_day(p_ward, uid_, p_month + (d - 1), '[]', 'master');
        n := n + 1;
      end if;
    end loop;
    for d in 1..days loop
      if _set_day(p_ward, uid_, p_month + (d - 1), coalesce(row -> 'days' -> d::text, '[]'), 'master') then n := n + 1; end if;
    end loop;
  end loop;
  insert into roster_months (ward_id, month) values (p_ward, p_month) on conflict do nothing;
  return jsonb_build_object('changed', n);
end $$;

create function app.mark_attendance(p_entry uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare e roster_entries;
begin
  select * into e from roster_entries where id = p_entry and is_active for update;
  if not found or not is_member(e.ward_id) then perform _fail(404, 'ไม่พบเวรนี้'); end if;
  if p_status not in ('scheduled','worked','absent') then perform _fail(422, 'สถานะไม่ถูกต้อง'); end if;
  if not has_role(e.ward_id, array['ward_head']) and not exists (
    select 1 from roster_entries r where r.user_id = uid() and r.user_id <> e.user_id and r.is_active and r.is_incharge and r.duty_date = e.duty_date and r.shift_template_id = e.shift_template_id) then
    perform _fail(403, 'เฉพาะหัวหน้าหอหรือหัวหน้าเวรของผลัดนี้'); end if;
  if lower(e.period) > now() then perform _fail(422, 'ยังไม่ถึงเวลาเวร'); end if;
  if _month_locked(e.ward_id, e.duty_date) then perform _fail(422, 'เดือนนี้ล็อกแล้ว'); end if;
  update roster_entries set duty_status = p_status, duty_marked_by = uid(), duty_marked_at = now() where id = e.id;
  if p_status = 'absent' then
    perform _notify_heads(e.ward_id, _name(e.user_id) || ' ไม่มาขึ้นเวร', _entry_label(e.id), '/ward?month=' || to_char(e.duty_date, 'YYYY-MM'), true);
  end if;
  return jsonb_build_object('id', e.id, 'duty_status', p_status);
end $$;

create function app.lock_month(p_ward uuid, p_month date, p_confirm_rest boolean) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare n int;
begin
  perform _require_role(p_ward, array['ward_head']);
  if _month_locked(p_ward, p_month) then perform _fail(409, 'เดือนนี้ล็อกแล้ว'); end if;
  if not exists (select 1 from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month) then perform _fail(422, 'เดือนนี้ยังไม่มีตารางเวร'); end if;
  if exists (select 1 from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month and upper(period) > now()) then
    perform _fail(422, 'ล็อกได้หลังเวรสุดท้ายของเดือนจบแล้ว'); end if;
  select count(*) into n from listings l join roster_entries e on e.id in (l.roster_entry_id, l.offered_entry_id)
  where l.ward_id = p_ward and l.status in ('pending_approval','provisional','cancel_requested') and month_of(e.duty_date) = p_month;
  if n > 0 then perform _fail(422, 'ยังมีคำขอของเดือนนี้ค้างอนุมัติ'); end if;
  select count(*) into n from roster_entries where ward_id = p_ward and is_active and month_of(duty_date) = p_month and duty_status = 'scheduled';
  if n > 0 and not p_confirm_rest then perform _fail(422, 'ยังมี ' || n || ' เวรที่ไม่ได้ยืนยันว่าขึ้นจริง'); end if;
  update roster_entries set duty_status = 'worked', duty_marked_by = uid(), duty_marked_at = now()
  where ward_id = p_ward and is_active and month_of(duty_date) = p_month and duty_status = 'scheduled';
  insert into roster_months values (p_ward, p_month, now(), uid())
  on conflict (ward_id, month) do update set locked_at = now(), locked_by = uid();
  return jsonb_build_object('locked', true, 'confirmed', n);
end $$;

------------------------------------------------------------ วันลา
create function app.add_leave(p_user uuid, p_type text, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users; n int; lid uuid;
begin
  select * into u from users where id = p_user;
  if not found or not has_role(u.ward_id, array['ward_head','scheduler']) then perform _fail(403, 'คุณไม่มีสิทธิ์บันทึกวันลา'); end if;
  if p_to < p_from or p_to - p_from > 200 then perform _fail(422, 'ช่วงวันลาไม่ถูกต้อง'); end if;
  insert into leave_records (ward_id, user_id, leave_type, starts_on, ends_on, created_by) values (u.ward_id, p_user, p_type, p_from, p_to, uid()) returning id into lid;
  select count(*) into n from roster_entries where user_id = p_user and is_active and lower(period) > now() and duty_date between p_from and p_to;
  if n > 0 then
    perform _notify_heads(u.ward_id, _name(p_user) || ' ลาชนกับเวร ' || n || ' ผลัด', _th_date(p_from) || ' – ' || _th_date(p_to) || ' ต้องจัดคนแทน',
      '/ward?month=' || to_char(p_from, 'YYYY-MM'), true);
  end if;
  return jsonb_build_object('id', lid, 'collisions', n);
end $$;

create function app.delete_leave(p_id uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l leave_records;
begin
  select * into l from leave_records where id = p_id;
  if not found or not has_role(l.ward_id, array['ward_head','scheduler']) then perform _fail(403, 'คุณไม่มีสิทธิ์ลบวันลานี้'); end if;
  delete from leave_records where id = p_id;
  return '{"ok":true}';
end $$;

------------------------------------------------------------ สมาชิกและตั้งค่า
create function app.decide_member(p_user uuid, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users;
begin
  select * into u from users where id = p_user for update;
  if not found or not has_role(u.ward_id, array['ward_head','scheduler']) then perform _fail(403, 'คุณไม่มีสิทธิ์ยืนยันสมาชิก'); end if;
  if u.status <> 'pending' then perform _fail(409, 'รายการนี้ถูกตัดสินไปแล้ว'); end if;
  if p_approve then
    update users set status = 'active' where id = p_user;
    perform _notify(p_user, 'ยืนยันตัวตนแล้ว', 'เริ่มใช้งานได้เลย', '/');
  else
    -- คืนเป็นรายชื่อที่ยังไม่มีบัญชี เพื่อให้เจ้าตัวจริงสมัครใหม่ได้
    delete from user_credentials where user_id = p_user;
    delete from sessions where user_id = p_user;
    update users set status = 'invited' where id = p_user;
  end if;
  return '{"ok":true}';
end $$;

create function app.save_member(p_ward uuid, p_user uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users; e record; h uuid;
begin
  perform _require_role(p_ward, array['ward_head']);
  select hospital_id into h from wards where id = p_ward;
  if p_user is null then
    if coalesce(trim(p ->> 'employee_no'), '') = '' or coalesce(trim(p ->> 'full_name'), '') = '' then perform _fail(422, 'ใส่รหัสพนักงานและชื่อ'); end if;
    begin
      insert into users (hospital_id, ward_id, employee_no, full_name) values (h, p_ward, trim(p ->> 'employee_no'), trim(p ->> 'full_name')) returning * into u;
    exception when unique_violation then perform _fail(409, 'มีรหัสพนักงานนี้อยู่แล้ว');
    end;
  else
    select * into u from users where id = p_user and ward_id = p_ward for update;
    if not found then perform _fail(404, 'ไม่พบสมาชิก'); end if;
  end if;
  update users set
    full_name = coalesce(nullif(trim(p ->> 'full_name'), ''), full_name),
    nickname = case when p ? 'nickname' then nullif(trim(p ->> 'nickname'), '') else nickname end,
    position = coalesce(p ->> 'position', position),
    employment_type = coalesce(p ->> 'employment_type', employment_type),
    funding_source = case when p ? 'funding_source' then nullif(trim(p ->> 'funding_source'), '') else funding_source end,
    can_be_incharge = coalesce((p ->> 'can_be_incharge')::boolean, can_be_incharge),
    is_senior = coalesce((p ->> 'is_senior')::boolean, is_senior),
    is_orientation = coalesce((p ->> 'is_orientation')::boolean, is_orientation)
  where id = u.id;
  -- พ้นสภาพหรือพักใช้: ปลดประกาศที่ยังไม่มีผล (E10)
  if p ->> 'status' in ('active','suspended','left') and p ->> 'status' <> u.status and u.status in ('active','suspended','left') then
    if u.id = uid() then perform _fail(422, 'เปลี่ยนสถานะของตัวเองไม่ได้'); end if;
    update users set status = p ->> 'status' where id = u.id;
    if p ->> 'status' <> 'active' then
      delete from sessions where user_id = u.id;
      for e in select c.roster_entry_id from entry_claims c join roster_entries r on r.id = c.roster_entry_id where r.user_id = u.id loop
        perform _cancel_for_entry(e.roster_entry_id, 'member_left');
      end loop;
      for e in select l.* from listings l where l.taker_id = u.id and l.status in ('matched','pending_approval') for update loop
        perform _reopen((select x from listings x where x.id = e.id), 'member_left');
        perform _notify(e.poster_id, 'ผู้รับเวรพ้นสภาพ ประกาศเปิดใหม่แล้ว', _entry_label(e.roster_entry_id), '/listing/' || e.id, true);
      end loop;
    end if;
  end if;
  return jsonb_build_object('id', u.id);
end $$;

-- ลืมรหัสผ่านหรือ PIN: ล้างบัญชีให้สมัครใหม่ด้วยรหัสเชิญ แล้วต้องยืนยันตัวอีกครั้ง ตารางและประวัติคงเดิม
create function app.reset_account(p_user uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users;
begin
  select * into u from users where id = p_user for update;
  if not found then perform _fail(404, 'ไม่พบสมาชิก'); end if;
  perform _require_role(u.ward_id, array['ward_head']);
  if u.id = uid() or exists (select 1 from user_roles where user_id = u.id and role = 'ward_head' and valid_to is null) then
    perform _fail(422, 'บัญชีหัวหน้าหอต้องรีเซ็ตโดยผู้ดูแลระบบ'); end if;
  delete from user_credentials where user_id = u.id;
  delete from sessions where user_id = u.id;
  insert into audit_log (table_name, row_id, action, new_data, actor_id) values ('users', u.id::text, 'RESET_ACCOUNT', jsonb_build_object('ward_id', u.ward_id), uid());
  return '{"ok":true}';
end $$;

create function app.grant_role(p_user uuid, p_role text, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare u users;
begin
  select * into u from users where id = p_user;
  if not found then perform _fail(404, 'ไม่พบสมาชิก'); end if;
  perform _require_role(u.ward_id, array['ward_head']);
  if u.status <> 'active' then perform _fail(422, 'ให้สิทธิ์ได้เฉพาะสมาชิกที่ใช้งานอยู่'); end if;
  -- ผู้รักษาการต้องมีวันสิ้นสุด และผู้รักษาการเองต่ออายุหรือแต่งตั้งคนอื่นไม่ได้
  if p_role = 'ward_head' then
    if p_to is null then perform _fail(422, 'ผู้รักษาการต้องระบุวันสิ้นสุด'); end if;
    if not exists (select 1 from user_roles where user_id = uid() and ward_id = u.ward_id and role = 'ward_head' and valid_to is null) then
      perform _fail(403, 'ผู้รักษาการแต่งตั้งผู้รักษาการต่อไม่ได้'); end if;
  end if;
  insert into user_roles (user_id, ward_id, role, valid_from, valid_to, granted_by) values (p_user, u.ward_id, p_role, coalesce(p_from, today()), p_to, uid());
  perform _notify(p_user, 'คุณได้รับสิทธิ์ใหม่', case p_role when 'ward_head' then 'รักษาการหัวหน้าหอ ถึง ' || _th_date(p_to) when 'scheduler' then 'ผู้จัดตารางเวร' else 'ฝ่ายการเงิน' end, '/menu');
  return '{"ok":true}';
end $$;

create function app.revoke_role(p_id uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r user_roles;
begin
  select * into r from user_roles where id = p_id;
  if not found then perform _fail(404, 'ไม่พบสิทธิ์นี้'); end if;
  perform _require_role(r.ward_id, array['ward_head']);
  if r.role = 'ward_head' and r.valid_to is null then perform _fail(422, 'ถอนสิทธิ์หัวหน้าหอตัวจริงจากหน้านี้ไม่ได้'); end if;
  delete from user_roles where id = p_id;
  return '{"ok":true}';
end $$;

create function app.rotate_invite(p_ward uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare c text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
begin
  perform _require_role(p_ward, array['ward_head','scheduler']);
  insert into ward_invites values (p_ward, c, now() + interval '14 days')
  on conflict (ward_id) do update set code = excluded.code, expires_at = excluded.expires_at;
  return jsonb_build_object('code', c);
end $$;

create function app.save_ward(p_ward uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head']);
  if p ? 'night_rule' and p ->> 'night_rule' <> (select night_rule from wards where id = p_ward)
     and exists (select 1 from roster_entries where ward_id = p_ward) then
    perform _fail(422, 'มีตารางเวรอยู่แล้ว เปลี่ยนวิธีนับวันของเวรดึกไม่ได้'); end if;
  update wards set
    allow_double_shift = coalesce((p ->> 'allow_double_shift')::boolean, allow_double_shift),
    min_notice_hours = coalesce((p ->> 'min_notice_hours')::int, min_notice_hours),
    sign_timeout_hours = coalesce((p ->> 'sign_timeout_hours')::int, sign_timeout_hours),
    provisional_days = coalesce((p ->> 'provisional_days')::int, provisional_days),
    min_senior = coalesce((p ->> 'min_senior')::int, min_senior),
    monthly_shift_cap = case when p ? 'monthly_shift_cap' then nullif(p ->> 'monthly_shift_cap', '')::int else monthly_shift_cap end,
    night_rule = coalesce(p ->> 'night_rule', night_rule),
    blocked_employment_types = case when p ? 'blocked_employment_types'
      then array(select jsonb_array_elements_text(p -> 'blocked_employment_types')) else blocked_employment_types end
  where id = p_ward;
  return '{"ok":true}';
end $$;

create function app.save_policy(p_ward uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head']);
  insert into work_hour_policies (ward_id, effective_from, max_hours_day, max_hours_week, min_rest_hours, mode)
  values (p_ward, (p ->> 'effective_from')::date, (p ->> 'max_hours_day')::numeric, (p ->> 'max_hours_week')::numeric, (p ->> 'min_rest_hours')::numeric, p ->> 'mode')
  on conflict (ward_id, effective_from) do update set max_hours_day = excluded.max_hours_day, max_hours_week = excluded.max_hours_week,
    min_rest_hours = excluded.min_rest_hours, mode = excluded.mode;
  return '{"ok":true}';
end $$;

create function app.save_rates(p_ward uuid, p_from date, p_rates jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head']);
  if exists (select 1 from roster_months where ward_id = p_ward and locked_at is not null and month >= month_of(p_from)) then
    perform _fail(422, 'วันที่มีผลอยู่ในเดือนที่ล็อกแล้ว ให้ใช้วันที่หลังจากนั้น'); end if;
  insert into pay_rates (ward_id, employment_type, pay_category, amount, effective_from)
  select p_ward, x ->> 'employment_type', x ->> 'pay_category', (x ->> 'amount')::numeric, p_from from jsonb_array_elements(p_rates) x
  on conflict (ward_id, employment_type, pay_category, effective_from) do update set amount = excluded.amount;
  return '{"ok":true}';
end $$;

------------------------------------------------------------ สรุปเบิก (นับเฉพาะเวรที่ยืนยันว่าขึ้นจริง)
create function app._pay_lines(p_ward uuid, p_month date, p_user uuid)
returns table (user_id uuid, duty_date date, code text, pay_category text, is_incharge boolean, hours numeric, is_holiday boolean,
               duty_status text, rate numeric, incharge_rate numeric)
language sql stable security definer set search_path = app, pg_temp as $$
  select e.user_id, e.duty_date, t.code, t.pay_category, e.is_incharge,
    round((extract(epoch from upper(e.period) - lower(e.period)) / 3600)::numeric, 1),
    exists (select 1 from holidays h where h.hospital_id = u.hospital_id and h.day = e.duty_date),
    e.duty_status,
    (select amount from pay_rates r where r.ward_id = e.ward_id and r.employment_type = u.employment_type and r.pay_category = t.pay_category
       and r.effective_from <= e.duty_date order by effective_from desc limit 1),
    case when e.is_incharge then (select amount from pay_rates r where r.ward_id = e.ward_id and r.employment_type = u.employment_type and r.pay_category = 'incharge'
       and r.effective_from <= e.duty_date order by effective_from desc limit 1) end
  from roster_entries e join shift_templates t on t.id = e.shift_template_id join users u on u.id = e.user_id
  where e.ward_id = p_ward and e.is_active and month_of(e.duty_date) = p_month and (p_user is null or e.user_id = p_user)
$$;

create function app.my_pay_lines(p_month date)
returns table (user_id uuid, duty_date date, code text, pay_category text, is_incharge boolean, hours numeric, is_holiday boolean,
               duty_status text, rate numeric, incharge_rate numeric)
language sql stable security definer set search_path = app, pg_temp as
$$ select p.* from users u, _pay_lines(u.ward_id, p_month, u.id) p where u.id = uid() $$;

create function app.ward_pay_lines(p_ward uuid, p_month date)
returns table (user_id uuid, duty_date date, code text, pay_category text, is_incharge boolean, hours numeric, is_holiday boolean,
               duty_status text, rate numeric, incharge_rate numeric)
language plpgsql stable security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head','finance']);
  return query select * from _pay_lines(p_ward, p_month, null);
end $$;

------------------------------------------------------------ แจ้งเตือนของฉัน
create function app.mark_notifications_read() returns void
language sql security definer set search_path = app, pg_temp as
$$ update notifications set read_at = now() where user_id = uid() and read_at is null $$;

create function app.save_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language sql security definer set search_path = app, pg_temp as $$
  insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth
$$;

create function app.delete_push(p_endpoint text) returns void
language sql security definer set search_path = app, pg_temp as
$$ delete from push_subscriptions where endpoint = p_endpoint and user_id = uid() $$;
