-- Control tables: live in the owner's schema, never inside a demo schema.
CREATE TABLE IF NOT EXISTS tenants (
  id                SERIAL PRIMARY KEY,
  slug              TEXT NOT NULL UNIQUE,
  kind              TEXT NOT NULL CHECK (kind IN ('owner','demo')),
  schema_name       TEXT NOT NULL UNIQUE,
  display_name      TEXT NOT NULL,              -- prospect company name shown in the demo
  contact_name      TEXT,
  contact_phone     TEXT,
  max_employees     INTEGER CHECK (max_employees IS NULL OR max_employees > 0),
  expires_at        TIMESTAMPTZ,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','revoked')),
  purge_after       TIMESTAMPTZ,                -- demo data kept this long after expiry, then dropped
  notes             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at     TIMESTAMPTZ,
  login_count       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tenant_users (
  id                SERIAL PRIMARY KEY,
  tenant_id         INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  username          TEXT NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,
  role              TEXT NOT NULL CHECK (role IN ('owner_admin','hr_admin','manager','employee')),
  employee_id       INTEGER,                    -- set for the employee demo login
  is_demo_primary   BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS tenant_events (
  id                BIGSERIAL PRIMARY KEY,
  tenant_id         INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ts                TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind              TEXT NOT NULL,              -- login, limit_hit, revoked, extended, purge
  detail            TEXT
);

CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_tenant_users_tenant ON tenant_users(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_events_tenant ON tenant_events(tenant_id, ts DESC);
