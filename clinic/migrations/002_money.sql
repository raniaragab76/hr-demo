-- Stage 2: money. Invoices, payments, expenses, doctor share, cash close.
create sequence if not exists invoice_no_seq start 1000;

alter table users add column if not exists default_fee numeric(10,2) not null default 0;

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  number text not null,
  patient_id uuid not null references patients(id) on delete cascade,
  visit_id uuid references visits(id) on delete set null,
  issued_at timestamptz not null default now(),
  subtotal numeric(10,2) not null default 0,
  discount numeric(10,2) not null default 0,
  total numeric(10,2) not null default 0,
  status text not null default 'unpaid' check (status in ('unpaid','partial','paid','void')),
  notes text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (tenant_id, number)
);
create index if not exists invoices_tenant_date_idx on invoices (tenant_id, issued_at desc);
create index if not exists invoices_patient_idx on invoices (tenant_id, patient_id);

create table if not exists invoice_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  invoice_id uuid not null references invoices(id) on delete cascade,
  doctor_id uuid references users(id),
  kind text not null default 'consultation' check (kind in ('consultation','procedure','lab','imaging','other')),
  description text not null,
  qty numeric(8,2) not null default 1,
  unit_price numeric(10,2) not null default 0,
  line_total numeric(10,2) not null default 0,
  position int not null default 0
);
create index if not exists invoice_items_invoice_idx on invoice_items (tenant_id, invoice_id);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  invoice_id uuid not null references invoices(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  method text not null default 'cash' check (method in ('cash','card','wallet','transfer')),
  reference text,
  note text,
  paid_at timestamptz not null default now(),
  received_by uuid references users(id)
);
create index if not exists payments_tenant_date_idx on payments (tenant_id, paid_at desc);
create index if not exists payments_invoice_idx on payments (tenant_id, invoice_id);

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  category text not null default 'other',
  description text not null,
  amount numeric(10,2) not null check (amount > 0),
  method text not null default 'cash' check (method in ('cash','card','wallet','transfer')),
  spent_at timestamptz not null default now(),
  paid_by uuid references users(id),
  note text
);
create index if not exists expenses_tenant_date_idx on expenses (tenant_id, spent_at desc);

create table if not exists cash_closes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  close_date date not null,
  cash_in numeric(10,2) not null default 0,
  card_in numeric(10,2) not null default 0,
  wallet_in numeric(10,2) not null default 0,
  transfer_in numeric(10,2) not null default 0,
  expenses_out numeric(10,2) not null default 0,
  expected_cash numeric(10,2) not null default 0,
  counted_cash numeric(10,2) not null default 0,
  difference numeric(10,2) not null default 0,
  note text,
  closed_by uuid references users(id),
  closed_at timestamptz not null default now(),
  unique (tenant_id, close_date)
);

do $$
declare t text;
begin
  foreach t in array array['invoices','invoice_items','payments','expenses','cash_closes']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($f$create policy tenant_isolation on %I
      using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$f$, t);
  end loop;
end $$;
