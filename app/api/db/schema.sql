-- HR system - Postgres schema (v2). Mirrors the SQLite model 1:1.
CREATE TABLE IF NOT EXISTS companies (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  name_en text NOT NULL DEFAULT '',
  tax_id text NOT NULL DEFAULT '',
  crn text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  code_prefix text NOT NULL DEFAULT 'EMP',
  probation_months integer NOT NULL DEFAULT 3,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS departments (
  id serial PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  name_en text NOT NULL DEFAULT '',
  manager text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
CREATE TABLE IF NOT EXISTS employees (
  id serial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  company_id integer NOT NULL REFERENCES companies(id),
  department_id integer NOT NULL REFERENCES departments(id),
  full_name text NOT NULL,
  full_name_en text NOT NULL DEFAULT '',
  national_id text NOT NULL UNIQUE,
  gender text NOT NULL DEFAULT '',
  birth_date date,
  marital_status text NOT NULL DEFAULT '',
  nationality text NOT NULL DEFAULT 'مصري',
  phone text NOT NULL,
  email text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  job_title text NOT NULL,
  hire_date date NOT NULL,
  contract_type text NOT NULL DEFAULT 'دائم',
  status text NOT NULL DEFAULT 'active',
  basic_salary numeric(12,2) NOT NULL DEFAULT 0,
  housing_allowance numeric(12,2) NOT NULL DEFAULT 0,
  transport_allowance numeric(12,2) NOT NULL DEFAULT 0,
  other_allowance numeric(12,2) NOT NULL DEFAULT 0,
  insurance_deduction numeric(12,2) NOT NULL DEFAULT 0,
  other_deduction numeric(12,2) NOT NULL DEFAULT 0,
  bank_account text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  experience_years numeric(6,2) NOT NULL DEFAULT 0,
  leave_days_override integer,
  job_title_en text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leave_policies (
  id serial PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  min_years numeric(6,2) NOT NULL,
  days integer NOT NULL
);
CREATE TABLE IF NOT EXISTS leave_types (
  id serial PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  days_source text NOT NULL DEFAULT 'fixed',
  annual_days numeric(6,2) NOT NULL DEFAULT 0,
  paid boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS leave_requests (
  id serial PRIMARY KEY,
  employee_id integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type_id integer NOT NULL REFERENCES leave_types(id),
  from_date date NOT NULL,
  to_date date NOT NULL,
  days numeric(6,2) NOT NULL,
  status text NOT NULL DEFAULT 'approved',
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS deduction_rules (
  id serial PRIMARY KEY,
  company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  label text NOT NULL,
  trigger text NOT NULL DEFAULT 'lateness',
  min_minutes integer NOT NULL DEFAULT 0,
  max_minutes integer,
  occurrence_from integer NOT NULL DEFAULT 1,
  occurrence_to integer,
  amount_type text NOT NULL DEFAULT 'day_fraction',
  amount numeric(12,2) NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_employees_company ON employees(company_id);
CREATE INDEX IF NOT EXISTS idx_employees_department ON employees(department_id);
CREATE INDEX IF NOT EXISTS idx_leave_requests_employee ON leave_requests(employee_id);

-- ---------- accounts, sessions, audit (milestone 2) ----------
CREATE TABLE IF NOT EXISTS users (
  id            serial PRIMARY KEY,
  username      text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  full_name     text NOT NULL DEFAULT '',
  role          text NOT NULL CHECK (role IN ('owner','hr_admin','manager','employee')),
  company_id    integer REFERENCES companies(id) ON DELETE SET NULL,
  employee_id   integer REFERENCES employees(id) ON DELETE SET NULL,
  lang          text NOT NULL DEFAULT 'ar' CHECK (lang IN ('ar','en')),
  theme         text NOT NULL DEFAULT 'theme-clean',
  active        boolean NOT NULL DEFAULT true,
  must_change   boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE TABLE IF NOT EXISTS sessions (
  token      text PRIMARY KEY,
  user_id    integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ip         text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS audit_log (
  id        bigserial PRIMARY KEY,
  ts        timestamptz NOT NULL DEFAULT now(),
  user_id   integer REFERENCES users(id) ON DELETE SET NULL,
  username  text NOT NULL DEFAULT '',
  action    text NOT NULL,
  entity    text NOT NULL DEFAULT '',
  entity_id integer,
  detail    text NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts DESC);

-- ---------- attendance (milestone 3): work schedule per company, one row per employee per day ----------
CREATE TABLE IF NOT EXISTS work_schedules (
  company_id    integer PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  work_start    time NOT NULL DEFAULT '09:00',
  work_end      time NOT NULL DEFAULT '17:00',
  grace_minutes integer NOT NULL DEFAULT 0,
  work_days     text NOT NULL DEFAULT '0,1,2,3,4',   -- 0=Sunday .. 6=Saturday, Egypt works Sunday-Thursday
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS attendance (
  id                  bigserial PRIMARY KEY,
  company_id          integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id         integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date           date NOT NULL,
  check_in_at         timestamptz,
  check_out_at        timestamptz,
  check_in_min        integer,                       -- minutes from midnight, company wall clock
  check_out_min       integer,
  worked_minutes      integer NOT NULL DEFAULT 0,
  late_minutes        integer NOT NULL DEFAULT 0,
  early_leave_minutes integer NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'present',  -- present | late | absent | half_day | leave
  deduction_amount    numeric(12,2) NOT NULL DEFAULT 0,
  deduction_note      text NOT NULL DEFAULT '',
  note                text NOT NULL DEFAULT '',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_attendance_company_date ON attendance(company_id, work_date);
CREATE INDEX IF NOT EXISTS idx_attendance_employee ON attendance(employee_id, work_date);

-- the rule that produced each charge, kept with the day so the screen can say why
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS deduction_rule_id integer;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS deduction_rule_json text NOT NULL DEFAULT '';
ALTER TABLE leave_types ADD COLUMN IF NOT EXISTS name_en text NOT NULL DEFAULT '';

-- ---------- employee self-service: support tickets to HR or IT ----------
CREATE TABLE IF NOT EXISTS tickets (
  id               bigserial PRIMARY KEY,
  company_id       integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id      integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  target           text NOT NULL DEFAULT 'hr' CHECK (target IN ('hr','it')),
  subject          text NOT NULL,
  category         text NOT NULL DEFAULT '',
  priority         text NOT NULL DEFAULT 'normal',
  status           text NOT NULL DEFAULT 'open',
  assigned_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id          bigserial PRIMARY KEY,
  ticket_id   bigint NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  author_name text NOT NULL DEFAULT '',
  author_role text NOT NULL DEFAULT 'employee',
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tickets_company ON tickets(company_id, status);
CREATE INDEX IF NOT EXISTS idx_tickets_employee ON tickets(employee_id);
CREATE INDEX IF NOT EXISTS idx_ticket_messages ON ticket_messages(ticket_id);

-- IT staff get their own role so an IT ticket goes to IT, not to HR
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner','hr_admin','manager','employee','it'));

-- ---------- month-end close: payroll run per company per month ----------
ALTER TABLE employees ADD COLUMN IF NOT EXISTS bank_name text NOT NULL DEFAULT '';
ALTER TABLE employees ADD COLUMN IF NOT EXISTS iban text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS payroll_closes (
  id             bigserial PRIMARY KEY,
  company_id     integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  month          text NOT NULL,
  closed_at      timestamptz NOT NULL DEFAULT now(),
  closed_by      text NOT NULL DEFAULT '',
  total_net      numeric(12,2) NOT NULL DEFAULT 0,
  employee_count integer NOT NULL DEFAULT 0,
  UNIQUE (company_id, month)
);

-- ---------- demo tenants: a company that can be handed to a prospect, capped ----------
ALTER TABLE companies ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS max_employees integer;

-- ---------- self sign-up: 14-day trial per company ----------
ALTER TABLE companies ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;
