-- โครงสร้างข้อมูลระบบแลกเวร
-- ทุกอย่างอยู่ใน schema "app" ไม่ใช่ public เพื่อไม่ให้ Data API ของ Supabase เปิดตารางออกไปโดยอัตโนมัติ
create extension if not exists btree_gist;
create schema if not exists app;

create table app.hospitals (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table app.wards (
  id uuid primary key default gen_random_uuid(),
  hospital_id uuid not null references app.hospitals,
  code text not null,
  name text not null,
  is_specialty boolean not null default false,
  -- กฎที่ต่างกันตามหอ (R02, R07, R09, R10, R12)
  allow_double_shift boolean not null default true,
  min_notice_hours int not null default 72 check (min_notice_hours between 0 and 720),
  sign_timeout_hours int not null default 24 check (sign_timeout_hours between 1 and 168),
  provisional_days int not null default 3 check (provisional_days between 1 and 30),
  min_senior int not null default 1 check (min_senior between 0 and 20),
  monthly_shift_cap int check (monthly_shift_cap between 1 and 62),
  blocked_employment_types text[] not null default '{}',
  -- เวรดึกที่เริ่มเที่ยงคืนของวันที่ 5 เขียนในตารางเป็นวันที่ 5 (same_day) หรือวันที่ 4 (previous_day)
  night_rule text not null default 'same_day' check (night_rule in ('same_day','previous_day')),
  created_at timestamptz not null default now(),
  unique (hospital_id, code)
);

create table app.ward_invites (
  ward_id uuid primary key references app.wards,
  code text not null unique,
  expires_at timestamptz not null
);

create table app.users (
  id uuid primary key default gen_random_uuid(),
  hospital_id uuid not null references app.hospitals,
  ward_id uuid not null references app.wards,
  employee_no text not null,
  full_name text not null,
  nickname text,
  position text not null default 'RN' check (position in ('RN','PN','NA')),
  employment_type text not null default 'civil_servant'
    check (employment_type in ('civil_servant','moph_employee','gov_employee','permanent','temporary','contract')),
  funding_source text,
  can_be_incharge boolean not null default false,
  is_senior boolean not null default false,
  is_orientation boolean not null default false,
  status text not null default 'invited' check (status in ('invited','pending','active','suspended','left')),
  privacy_ack_at timestamptz,
  created_at timestamptz not null default now(),
  unique (hospital_id, employee_no)
);
create index on app.users (ward_id, status);

-- แยกตารางรหัสผ่านออก: บทบาทที่ใช้อ่านข้อมูลทั่วไป (app_user) ไม่มีสิทธิ์แตะตารางนี้เลย
create table app.user_credentials (
  user_id uuid primary key references app.users on delete cascade,
  password_hash text not null,
  pin_hash text not null,
  failed_logins int not null default 0,
  login_locked_until timestamptz,
  failed_pins int not null default 0,
  pin_locked_until timestamptz,
  updated_at timestamptz not null default now()
);

create table app.sessions (
  token_hash text primary key,
  user_id uuid not null references app.users on delete cascade,
  shared_device boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on app.sessions (user_id);

create table app.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.users on delete cascade,
  ward_id uuid not null references app.wards,
  role text not null check (role in ('ward_head','scheduler','finance')),
  valid_from date not null default current_date,
  valid_to date,
  granted_by uuid references app.users,
  check (valid_to is null or valid_to >= valid_from)
);
create index on app.user_roles (user_id, ward_id);

create table app.user_competencies (
  user_id uuid not null references app.users on delete cascade,
  ward_id uuid not null references app.wards,
  verified_by uuid references app.users,
  verified_at timestamptz not null default now(),
  primary key (user_id, ward_id)
);

create table app.shift_templates (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  code text not null,
  name text not null,
  start_time time not null,
  end_time time not null,
  pay_category text not null check (pay_category in ('day','evening','night')),
  sort int not null default 0,
  is_active boolean not null default true,
  unique (ward_id, code)
);

-- กฎชั่วโมงทำงาน (R03) มีวันที่มีผล เพราะประกาศสภาการพยาบาลยังเปลี่ยนอยู่
create table app.work_hour_policies (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  effective_from date not null,
  max_hours_day numeric(4,1) not null check (max_hours_day between 1 and 24),
  max_hours_week numeric(5,1) not null check (max_hours_week between 1 and 168),
  min_rest_hours numeric(4,1) not null check (min_rest_hours between 0 and 24),
  mode text not null check (mode in ('warn','block')),
  unique (ward_id, effective_from)
);

create table app.holidays (
  hospital_id uuid not null references app.hospitals,
  day date not null,
  name text not null,
  primary key (hospital_id, day)
);

create table app.pay_rates (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  employment_type text not null,
  pay_category text not null check (pay_category in ('day','evening','night','incharge')),
  amount numeric(10,2) not null check (amount >= 0),
  effective_from date not null,
  unique (ward_id, employment_type, pay_category, effective_from)
);

create table app.roster_months (
  ward_id uuid not null references app.wards,
  month date not null check (extract(day from month) = 1),
  locked_at timestamptz,
  locked_by uuid references app.users,
  primary key (ward_id, month)
);

create table app.listings (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  poster_id uuid not null references app.users,
  roster_entry_id uuid not null,
  kind text not null check (kind in ('swap','cover')),
  status text not null default 'open' check (status in
    ('open','matched','pending_approval','provisional','approved','cancel_requested',
     'rejected','cancelled','expired','reversed')),
  reason text not null check (reason in ('personal','family','study','sick','other')),
  is_urgent boolean not null default false,
  wanted_dates date[],
  taker_id uuid references app.users,
  offered_entry_id uuid,
  poster_signed_at timestamptz,
  taker_signed_at timestamptz,
  sign_deadline timestamptz,
  starts_at timestamptz not null,
  decided_by uuid references app.users,
  decided_at timestamptz,
  decision_reason text,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (taker_id is null or taker_id <> poster_id),
  check (kind = 'swap' or offered_entry_id is null)
);
create index on app.listings (ward_id, status, starts_at);
create index on app.listings (poster_id);
create index on app.listings (taker_id);

create table app.roster_entries (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  user_id uuid not null references app.users,
  duty_date date not null,
  shift_template_id uuid not null references app.shift_templates,
  period tstzrange not null,
  is_incharge boolean not null default false,
  source text not null check (source in ('master','swap','cover','admin_edit','revert')),
  listing_id uuid references app.listings,
  replaces_id uuid references app.roster_entries,
  is_active boolean not null default true,
  -- สถานะขึ้นเวรจริงเก็บรายผลัด แยกจากสถานะอนุมัติของประกาศ
  duty_status text not null default 'scheduled' check (duty_status in ('scheduled','worked','absent')),
  duty_marked_by uuid references app.users,
  duty_marked_at timestamptz,
  created_by uuid references app.users,
  created_at timestamptz not null default now(),
  constraint roster_no_overlap exclude using gist (user_id with =, period with &&) where (is_active)
);
create index on app.roster_entries (ward_id, duty_date) where is_active;
create index on app.roster_entries (user_id, duty_date) where is_active;
create index on app.roster_entries (listing_id);

alter table app.listings add foreign key (roster_entry_id) references app.roster_entries;
alter table app.listings add foreign key (offered_entry_id) references app.roster_entries;

-- เวรหนึ่งผลัดผูกกับประกาศที่ยังเดินเรื่องอยู่ได้ครั้งละหนึ่งรายการ ทั้งในฐานะเวรที่ปล่อยและเวรที่เสนอแลก
create table app.entry_claims (
  roster_entry_id uuid primary key references app.roster_entries,
  listing_id uuid not null references app.listings on delete cascade
);
create index on app.entry_claims (listing_id);

-- จองช่วงเวลาตั้งแต่กดรับ กันการรับสองประกาศที่เวลาชนกันระหว่างรออนุมัติ (E03)
create table app.shift_holds (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references app.listings on delete cascade,
  user_id uuid not null references app.users,
  period tstzrange not null,
  duty_date date not null,
  constraint hold_no_overlap exclude using gist (user_id with =, period with &&)
);
create index on app.shift_holds (listing_id);

create table app.leave_records (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  user_id uuid not null references app.users,
  leave_type text not null check (leave_type in ('sick','personal','vacation','training','other')),
  starts_on date not null,
  ends_on date not null,
  created_by uuid references app.users,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index on app.leave_records (user_id);

create table app.approval_logs (
  id bigserial primary key,
  listing_id uuid not null references app.listings,
  from_status text,
  to_status text not null,
  event text not null,
  actor_id uuid references app.users,
  reason text,
  snapshot jsonb,
  created_at timestamptz not null default now()
);
create index on app.approval_logs (listing_id, id);

create table app.doc_counters (
  ward_id uuid not null references app.wards,
  fiscal_year int not null,
  last_no int not null,
  primary key (ward_id, fiscal_year)
);

create table app.documents (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  listing_id uuid not null references app.listings,
  doc_no text not null unique,
  status text not null default 'final' check (status in ('final','void')),
  verify_token text not null unique,
  snapshot jsonb not null,
  snapshot_hash text not null,
  pdf bytea,
  pdf_sha256 text,
  approved_at timestamptz not null default now(),
  voided_at timestamptz,
  void_reason text
);
create index on app.documents (listing_id);

create table app.roster_amendments (
  id uuid primary key default gen_random_uuid(),
  ward_id uuid not null references app.wards,
  month date not null,
  ref_no text not null unique,
  user_id uuid not null references app.users,
  duty_date date not null,
  reason text not null,
  old_value jsonb,
  new_value jsonb,
  created_by uuid not null references app.users,
  created_at timestamptz not null default now()
);

create table app.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.users on delete cascade,
  title text not null,
  body text not null default '',
  url text not null default '/',
  is_urgent boolean not null default false,
  read_at timestamptz,
  push_status text not null default 'queued' check (push_status in ('queued','sent','failed','skipped')),
  attempts int not null default 0,
  dedupe_key text unique,
  created_at timestamptz not null default now()
);
create index on app.notifications (user_id, created_at desc);
create index on app.notifications (created_at) where push_status = 'queued';

create table app.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table app.idempotency_keys (
  user_id uuid not null references app.users on delete cascade,
  key text not null check (length(key) between 8 and 100),
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

create table app.audit_log (
  id bigserial primary key,
  table_name text not null,
  row_id text,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  actor_id uuid,
  created_at timestamptz not null default now()
);
create index on app.audit_log (table_name, row_id);
