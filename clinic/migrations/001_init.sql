-- Eyada clinic suite: multi-tenant schema with row level security.
create extension if not exists pgcrypto;

create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name_ar text not null,
  name_en text not null,
  settings jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists drugs (
  id uuid primary key default gen_random_uuid(),
  name_en text not null,
  name_ar text not null,
  generic text,
  form text,
  strength text,
  is_active boolean not null default true
);

create sequence if not exists patient_code_seq start 1000;
create sequence if not exists visit_code_seq start 1000;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  email text not null,
  password_hash text not null,
  full_name_ar text not null,
  full_name_en text,
  role text not null check (role in ('owner','doctor','reception','nurse','accountant')),
  specialty_ar text,
  specialty_en text,
  share_pct numeric(5,2) default 0,
  phone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, email)
);

create table if not exists branches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name_ar text not null,
  name_en text,
  address_ar text,
  phone text,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists patients (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid references branches(id) on delete set null,
  code text,
  full_name text not null,
  phone text,
  alt_phone text,
  gender text check (gender in ('male','female')),
  birth_date date,
  national_id text,
  address text,
  blood_type text,
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (tenant_id, code)
);
create index if not exists patients_tenant_name_idx on patients (tenant_id, full_name);
create index if not exists patients_tenant_phone_idx on patients (tenant_id, phone);

create table if not exists doctor_schedules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid references branches(id) on delete cascade,
  doctor_id uuid not null references users(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  slot_minutes smallint not null default 20 check (slot_minutes between 5 and 120),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (end_time > start_time)
);

create table if not exists schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  doctor_id uuid not null references users(id) on delete cascade,
  on_date date not null,
  is_closed boolean not null default true,
  start_time time,
  end_time time,
  note text,
  created_at timestamptz not null default now(),
  unique (tenant_id, doctor_id, on_date)
);

create table if not exists appointments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  branch_id uuid references branches(id) on delete set null,
  patient_id uuid not null references patients(id) on delete cascade,
  doctor_id uuid not null references users(id) on delete cascade,
  appt_date date not null,
  start_time time not null,
  end_time time not null,
  status text not null default 'booked' check (status in ('booked','arrived','in_progress','done','cancelled','no_show')),
  source text not null default 'booking' check (source in ('booking','walkin')),
  queue_no int,
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_time > start_time)
);
create index if not exists appt_tenant_date_idx on appointments (tenant_id, appt_date, doctor_id);
create unique index if not exists appt_slot_unique on appointments (tenant_id, doctor_id, appt_date, start_time)
  where status in ('booked','arrived','in_progress','done');

create table if not exists visits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  patient_id uuid not null references patients(id) on delete cascade,
  doctor_id uuid references users(id),
  appointment_id uuid references appointments(id) on delete set null,
  code text,
  visit_date timestamptz not null default now(),
  complaint text,
  diagnosis text,
  notes text,
  follow_up_date date,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index if not exists visits_patient_idx on visits (tenant_id, patient_id, visit_date desc);

create table if not exists vitals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  patient_id uuid not null references patients(id) on delete cascade,
  visit_id uuid references visits(id) on delete set null,
  measured_at timestamptz not null default now(),
  temp_c numeric(4,1),
  pulse int,
  bp_sys int,
  bp_dia int,
  spo2 int,
  weight_kg numeric(5,1),
  height_cm numeric(5,1),
  glucose int,
  notes text,
  recorded_by uuid references users(id)
);
create index if not exists vitals_patient_idx on vitals (tenant_id, patient_id, measured_at desc);

create table if not exists allergies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  patient_id uuid not null references patients(id) on delete cascade,
  substance text not null,
  severity text not null default 'moderate' check (severity in ('mild','moderate','severe')),
  reaction text,
  noted_at timestamptz not null default now(),
  recorded_by uuid references users(id)
);

create table if not exists attachments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  patient_id uuid not null references patients(id) on delete cascade,
  visit_id uuid references visits(id) on delete set null,
  kind text not null default 'lab' check (kind in ('lab','imaging','other')),
  filename text not null,
  stored_path text not null,
  mime_type text,
  byte_size int,
  uploaded_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index if not exists attachments_patient_idx on attachments (tenant_id, patient_id, created_at desc);

create table if not exists prescriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  patient_id uuid not null references patients(id) on delete cascade,
  visit_id uuid references visits(id) on delete cascade,
  doctor_id uuid references users(id),
  issued_at timestamptz not null default now(),
  notes text,
  created_by uuid references users(id)
);
create index if not exists prescriptions_visit_idx on prescriptions (tenant_id, visit_id);

create table if not exists prescription_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  prescription_id uuid not null references prescriptions(id) on delete cascade,
  drug_id uuid references drugs(id),
  drug_name text not null,
  dose text,
  frequency text,
  duration text,
  route text,
  notes text,
  position int not null default 0
);

create table if not exists audit_log (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  actor_id uuid references users(id),
  actor_name text,
  action text not null,
  entity text,
  entity_id text,
  detail jsonb,
  at timestamptz not null default now()
);
create index if not exists audit_tenant_idx on audit_log (tenant_id, at desc);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  ip text
);

-- Row level security on every tenant-scoped table.
do $$
declare t text;
begin
  foreach t in array array['users','branches','patients','doctor_schedules','schedule_exceptions',
                            'appointments','visits','vitals','allergies','attachments',
                            'prescriptions','prescription_items','audit_log','sessions']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($f$create policy tenant_isolation on %I
      using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$f$, t);
  end loop;
end $$;
