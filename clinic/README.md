# عيادة — Eyada clinic suite

Multi-tenant clinic management app (stage 0 + stage 1). One Node process, one Postgres
database, every row carries `tenant_id` and Postgres row level security enforces the
isolation. Arabic RTL is the default language, English is one click away.

## Run it locally

```bash
cd /home/sandbox/clinic
node migrate.mjs     # creates the database, schema, RLS policies, app role
node seed.mjs        # two demo clinics with patients, appointments, visits
node server.mjs      # http://localhost:3000
```

`server.mjs` boots the bundled Postgres cluster on port 55432 if nothing is listening.

Open `http://nile.localhost:3000` (or `http://127.0.0.1:3000/login?tenant=nile`).

Demo logins, password `Passw0rd!`:

| clinic | email | role |
| --- | --- | --- |
| nile | mona@nile.eg | owner |
| nile | hala@nile.eg | doctor |
| nile | sara@nile.eg | reception |
| nile | amal@nile.eg | nurse |
| nile | tarek@nile.eg | accountant |
| shifa | sherif@shifa.eg | owner |

## Layout

```
server.mjs              express app, tenant resolution, session, dashboard, waiting screen
routes/scheduling.mjs   appointments grid, drag reschedule, queue, doctor schedules
routes/patients.mjs     patient file, vitals, allergies, attachments, visits, prescriptions, A4 print
routes/admin.mjs        staff, clinic settings, audit log
lib/db.mjs              pools; tenantClient() pins app.tenant_id per request
lib/perms.mjs           role -> permission map, requirePerm()
lib/i18n.mjs            ar/en dictionary
migrations/001_init.sql schema + RLS policies
seed.mjs                demo data (two clinics)
routes/money.mjs        invoices, payments, void, A4 invoice, expenses, daily cash close
routes/reports.mjs      KPIs, revenue per doctor per day, no-shows, method mix
routes/platform.mjs     clinic onboarding, plan and status (operator only, admin pool)
routes/import.mjs       patient import: preview then commit
lib/sheet.mjs           CSV + xlsx reader (no dependencies)
migrations/002_money.sql invoices, invoice_items, payments, expenses, cash_closes, users.default_fee
shot.mjs / shot2.mjs / dragtest.mjs browser checks
```

## Tenancy

* tenant resolved from the subdomain (`nile.localhost`), the `eyada_tenant` cookie, or `?tenant=`
* every request takes one pooled connection and sets `app.tenant_id`
* every tenant table has `ENABLE` + `FORCE ROW LEVEL SECURITY` with a policy on
  `tenant_id = current_setting('app.tenant_id')::uuid`
* the app connects as `clinic_app` (not the table owner, not superuser), so the policy applies
* check: same role, tenant nile -> 14 patients, tenant shifa -> 3, no tenant -> 0

## Money (stage 2)

* invoices: lines with item kind (consultation / procedure / lab / other), doctor per line,
  qty, unit price, invoice-level discount; numbering INV-00001 per clinic
* payments: cash / card / wallet, partial payments allowed, overpayment rejected with a message,
  void with the money.void permission
* doctor share: each line carries a doctor and that doctor's share_pct; the share is computed on
  collected money, allocated pro-rata across the invoice lines, so an unpaid invoice pays no share
* expenses: categories (rent / supplies / utilities / maintenance / salaries / other), method
  (cash / transfer / card), who paid, delete, date filter
* daily cash close: cash / card / wallet collected, cash expenses, expected drawer, counted amount,
  difference, note, saved per day; previous closes listed
* reports: collected, outstanding from patients, appointments, new patients, revenue per doctor per
  day with share, no-show count and rate, payment-method mix, last 7 / 30 days
* A4 invoice print (/invoices/:id/print), browser print to PDF

Permissions added: money.view, money.create, money.pay, money.void, expenses.manage,
cash.close, reports.view. The accountant role gets money + expenses + cash + reports and no
clinical screens; reception can create invoices and take payments.

Verified in a browser: invoice creation from a visit, partial payment (badge turns to
"مدفوعة جزئيًا" with the balance in red), overpayment refused, expense add, cash close saved,
reports page with a week of takings, RLS still isolating the two clinics.

## Roles, onboarding and import (stage 3)

* staff: a list with roles and status, an edit screen per person (name, role, specialty, doctor share,
  consultation fee, phone, active/paused) and a password reset that also ends that person's sessions.
  The clinic must always keep one active owner: the last owner cannot be demoted or paused.
* a roles matrix on the staff page spells out what each role can reach, generated from the same
  permission table the server enforces.
* audit log: every write already records actor, action, entity and detail; it now also records the IP,
  and the page filters by text, person and date range, with paging into older entries.
* platform area (/platform, operator accounts only): list every clinic with its users, patients and
  plan; create a clinic in one form (name, address slug, plan, brand colour, phone, address, first
  owner name/email/password) which also creates its default branch and owner login; open, edit,
  pause and re-activate a clinic. Platform actions are audited inside the clinic they touch.
* patient import (/import): CSV or .xlsx, parsed with no external library (a small zip + sheet reader).
  Columns are matched by Arabic or English header name; only the name is required. The file is read
  and shown as a preview first with new / duplicate / error per row, then the confirmed rows are
  added. Duplicate phones are skipped against the file and against the clinic's existing patients.
  Every batch is recorded and listed on the page.

Demo operator account (platform admin, sees /platform): admin@eyada.app / Passw0rd!.

## Branding, printed sheets, exports, doctor earnings (stage 3.5)

* clinic logo: upload a PNG/JPG/SVG (max 1 MB) in settings, or remove it. It is stored per clinic
  and shown in the sidebar, in settings and at the top of the A4 invoice and the A4 prescription.
  Served from /branding/logo, which only answers for the clinic on the current host.
  There is no crop or resize step: the image is fitted into a square box.
* printable cash close (/cash/print): the Z report for one day, payments by method, cash expenses
  listed, expected drawer, counted and difference, signature lines, logo and clinic header.
* printable invoice list (/money/print): every invoice in a date range with totals and the same
  header and signatures.
* CSV export (UTF-8 with a BOM, so Arabic opens correctly in Excel by double click) from the
  patients list, the invoice list, the reports (daily summary and per-doctor shares) and the
  doctor's own earnings page. CSV only, not a real .xlsx workbook.
* doctor earnings (/me/earnings): read-only, for the doctor's own lines over 7 / 30 / 90 days.
  Shows the doctor's share, money collected on their lines, invoice and patient counts, a day-by-day
  table and the invoice lines behind it. It never shows the clinic's expenses, cash close or other
  doctors, and it links to no money screen. The share is calculated, not paid out.

Verified in a browser: logo upload and removal, logo on the dashboard, settings, A4 invoice and
A4 prescription; the Z report and the invoice list printed as A4 with totals and signatures; CSV
files opened and checked; a doctor login seeing only their own earnings and getting 403 on /money
and /reports.

## Not built yet

ETA e-invoice, credit notes / refunds, editing an invoice after issue, doctor payout settlement
(share is calculated and shown, not paid out), VAT handling, insurance claims, WhatsApp reminders,
inventory/pharmacy, telemedicine, mobile apps, per-clinic public booking page, PDPL
consent/retention tooling, a real .xlsx export (CSV only), logo cropping, page numbers on the
printed sheets.

## Patient-list export: who may export (decided 17 Dec 2026)

The owner decided: only the owner account exports the patient list. Doctors, reception and every
other staff role are refused. A doctor who subscribes on his own is the owner of his own clinic, so
he exports with the owner account; there is no separate doctor allowance.

Enforced in `canExportPatients` in `lib/perms.mjs` (owner role only) and applied in
`routes/patients.mjs`:

* `GET /patients/export.csv` renders the 403 page for every other role;
* the export button on `/patients` is hidden for them (`canExport`);
* the rule lives in one server-side function, not a per-user switch.

Checked in a browser: reception at nile (centre) 403 and no button; doctor at nile (centre) 403 and
no button; owner at nile 200 with the button; a solo clinic whose owner account is its doctor 200
with the button.

## Before any pilot (not done, required)

This build is a local demo. Before a real clinic touches it:

* production must refuse the demo data. `seed.mjs` creates three demo clinics (nile, shifa, noor) and
  accounts with the shared password `Passw0rd!` (mona, hala, karim, marwan, sara, amal, tarek,
  sherif, nada, rana) plus the platform operator `admin@eyada.app`. The seed must be unreachable in
  production and the server must refuse to start against a database that still holds those accounts
  or that password.
* first-run must force a real owner account with a password she sets, no default credentials.
* a documented cross-clinic isolation check must cover: records (patients, visits, appointments,
  invoices, prescriptions, staff, audit), attachments and prescription images, every CSV export, and
  backups/restores. Today isolation is row-level security on the tenant id, proven between two demo
  clinics; it has not been audited for the upload and backup paths.
