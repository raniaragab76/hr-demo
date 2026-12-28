-- Stage 3: platform administration (onboarding clinics), data import, richer audit.

alter table users add column if not exists is_platform_admin boolean not null default false;
alter table tenants add column if not exists plan text not null default 'clinic';
alter table tenants add column if not exists notes text;
alter table audit_log add column if not exists ip text;

create index if not exists audit_actor_idx on audit_log (tenant_id, actor_id, at desc);
create index if not exists audit_action_idx on audit_log (tenant_id, action);

create table if not exists import_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null default 'patients',
  filename text,
  total int not null default 0,
  created int not null default 0,
  skipped int not null default 0,
  failed int not null default 0,
  detail jsonb,
  actor_id uuid references users(id),
  at timestamptz not null default now()
);

alter table import_batches enable row level security;
alter table import_batches force row level security;
drop policy if exists tenant_isolation on import_batches;
create policy tenant_isolation on import_batches
  using (tenant_id = current_setting('app.tenant_id')::uuid)
  with check (tenant_id = current_setting('app.tenant_id')::uuid);

create index if not exists import_batches_tenant_idx on import_batches (tenant_id, at desc);
