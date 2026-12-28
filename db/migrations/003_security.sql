-- เว็บทำงานทุกคำสั่งของผู้ใช้ด้วยบทบาท app_user: อ่านผ่าน RLS และเขียนได้ผ่านฟังก์ชันเท่านั้น
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then create role app_user nologin; end if;
  execute format('grant app_user to %I', current_user);
end $$;

revoke all on schema app from public;
grant usage on schema app to app_user;
revoke all on all functions in schema app from public;
revoke all on all tables in schema app from public;

do $$
declare f text; t text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.prokind = 'f' and p.proname !~ '^_' and p.proname <> 'run_due' loop
    execute 'grant execute on function ' || f || ' to app_user';
  end loop;
  -- ตารางที่ไม่อยู่ในรายการนี้ (user_credentials, sessions, idempotency_keys, doc_counters, push_subscriptions) app_user อ่านไม่ได้เลย
  foreach t in array array['hospitals','wards','ward_invites','users','user_roles','user_competencies','shift_templates','work_hour_policies',
    'holidays','pay_rates','roster_months','listings','roster_entries','entry_claims','shift_holds','leave_records','approval_logs','documents',
    'roster_amendments','notifications','audit_log'] loop
    execute format('grant select on app.%I to app_user', t);
  end loop;
  for t in select tablename from pg_tables where schemaname = 'app' loop
    execute format('alter table app.%I enable row level security', t);
  end loop;
end $$;

create policy r on app.hospitals for select to app_user using (id = app.my_hospital());
create policy r on app.wards for select to app_user using (app.is_member(id));
create policy r on app.ward_invites for select to app_user using (app.has_role(ward_id, array['ward_head','scheduler']));
create policy r on app.users for select to app_user using (id = app.uid() or app.is_member(ward_id));
create policy r on app.user_roles for select to app_user using (user_id = app.uid() or app.is_member(ward_id));
create policy r on app.user_competencies for select to app_user using (app.is_member(ward_id));
create policy r on app.shift_templates for select to app_user using (app.is_member(ward_id));
create policy r on app.work_hour_policies for select to app_user using (app.is_member(ward_id));
create policy r on app.holidays for select to app_user using (hospital_id = app.my_hospital());
create policy r on app.pay_rates for select to app_user using (app.is_member(ward_id));
create policy r on app.roster_months for select to app_user using (app.is_member(ward_id));
create policy r on app.roster_entries for select to app_user using (app.is_member(ward_id));
create policy r on app.listings for select to app_user using (app.is_member(ward_id));
create policy r on app.entry_claims for select to app_user using (exists (select 1 from app.listings l where l.id = listing_id));
create policy r on app.shift_holds for select to app_user using (user_id = app.uid());
create policy r on app.leave_records for select to app_user using (user_id = app.uid() or app.has_role(ward_id, array['ward_head','scheduler']));
create policy r on app.approval_logs for select to app_user using (exists (
  select 1 from app.listings l where l.id = listing_id and (app.uid() in (l.poster_id, l.taker_id) or app.has_role(l.ward_id, array['ward_head']) or app.is_incharge_for(l.id))));
create policy r on app.documents for select to app_user using (
  app.has_role(ward_id, array['ward_head','finance']) or exists (select 1 from app.listings l where l.id = listing_id and app.uid() in (l.poster_id, l.taker_id)));
create policy r on app.roster_amendments for select to app_user using (app.has_role(ward_id, array['ward_head','scheduler','finance']));
create policy r on app.notifications for select to app_user using (user_id = app.uid());
-- audit_log เปิดเฉพาะหัวหน้าหอ และเฉพาะแถวที่ระบุหอได้
create policy r on app.audit_log for select to app_user using (
  app.has_role(nullif(coalesce(new_data, old_data) ->> 'ward_id', '')::uuid, array['ward_head']));
