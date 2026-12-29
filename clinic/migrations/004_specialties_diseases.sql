-- 004: specialties, diseases catalogue, disease-driven prescriptions, patient attachments kinds.

-- ---------- specialties ----------
create table if not exists specialties (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name_ar text not null,
  name_en text,
  sort int not null default 0,
  is_active boolean not null default true
);
create unique index if not exists specialties_tenant_name_uidx on specialties (tenant_id, name_ar);

alter table users add column if not exists specialty_id uuid references specialties(id) on delete set null;

-- ---------- diseases catalogue ----------
create table if not exists diseases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name_ar text not null,
  name_en text,
  notes text,
  allowed text,
  forbidden text,
  sort int not null default 0,
  is_active boolean not null default true
);
create unique index if not exists diseases_tenant_name_uidx on diseases (tenant_id, name_ar);

create table if not exists disease_drugs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  disease_id uuid not null references diseases(id) on delete cascade,
  drug_id uuid references drugs(id) on delete set null,
  drug_name text not null,
  dose text,
  frequency text,
  duration text,
  route text,
  notes text,
  position int not null default 0
);
create index if not exists disease_drugs_disease_idx on disease_drugs (tenant_id, disease_id, position);

alter table prescriptions add column if not exists disease_id uuid references diseases(id) on delete set null;

-- ---------- row level security on the new tenant tables ----------
do $$
declare t text;
begin
  foreach t in array array['specialties','diseases','disease_drugs']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($f$create policy tenant_isolation on %I
      using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$f$, t);
  end loop;
end $$;

-- ---------- default specialties for every clinic ----------
insert into specialties (tenant_id, name_ar, name_en, sort)
select t.id, s.ar, s.en, s.sort
from tenants t
cross join (values
  ('طب أطفال', 'Pediatrics', 10),
  ('باطنة وسكر', 'Internal medicine', 20),
  ('قلب وأوعية دموية', 'Cardiology', 30),
  ('جلدية', 'Dermatology', 40),
  ('عظام', 'Orthopedics', 50),
  ('أنف وأذن وحنجرة', 'ENT', 60),
  ('نساء وتوليد', 'Obstetrics & gynecology', 70),
  ('رمد', 'Ophthalmology', 80),
  ('أسنان', 'Dentistry', 90),
  ('نفسية', 'Psychiatry', 100)
) as s(ar, en, sort)
on conflict (tenant_id, name_ar) do nothing;

-- link existing doctors to the specialty whose Arabic name matches their free text
update users u
set specialty_id = s.id
from specialties s
where u.tenant_id = s.tenant_id
  and u.specialty_id is null
  and u.specialty_ar is not null
  and btrim(u.specialty_ar) = s.name_ar;

-- ---------- starter diseases catalogue, per clinic ----------
insert into diseases (tenant_id, name_ar, name_en, allowed, forbidden, sort)
select t.id, d.ar, d.en, d.allowed, d.forbidden, d.sort
from tenants t
cross join (values
  ('ارتفاع الكوليسترول', 'Hypercholesterolemia',
   'دهون مشبعة قليلة، خضروات وفاكهة، أسماك مرتين أسبوعيًا، مشي ٣٠ دقيقة يوميًا',
   'الدهون المتحولة، المقليات، اللحوم المصنعة، السكريات والحلويات', 10),
  ('السكري من النوع الثاني', 'Type 2 diabetes',
   'خضروات، بروتين قليل الدهن، حبوب كاملة، تقسيم الوجبات، رياضة ٣٠ دقيقة',
   'السكر والحلويات، العصائر المحلاة، النشويات المكررة بكميات كبيرة', 20),
  ('ارتفاع ضغط الدم', 'Hypertension',
   'تقليل الملح، خضروات وفواكه، مشي يومي، وزن صحي',
   'المخللات، الأطعمة المصنعة، الكافيين الزائد، التدخين', 30),
  ('أنيميا نقص الحديد', 'Iron deficiency anemia',
   'لحوم حمراء، كبدة، عدس، سبانخ، فيتامين ج مع الوجبات',
   'الشاي والقهوة مع الوجبات، الألبان مع وجبة الحديد', 40),
  ('التهاب الحلق واللوزتين', 'Acute pharyngitis',
   'سوائل دافئة، راحة، غرغرة بالماء والملح',
   'المشروبات المثلجة، التدخين، الأطعمة الحارة', 50),
  ('نزلة معوية', 'Gastroenteritis',
   'محلول معالجة الجفاف، سوائل، أرز وموز وتفاح، وجبات خفيفة',
   'الألبان، الدهون، الأطعمة الحارة، الكافيين', 60),
  ('حموضة والمريء', 'GERD',
   'وجبات صغيرة متكررة، عدم النوم مباشرة بعد الأكل، رفع رأس السرير',
   'القهوة، الشوكولاتة، المقليات، النعناع، الأكل قبل النوم', 70),
  ('التهاب المسالك البولية', 'Urinary tract infection',
   'ماء كثير، تبول منتظم، نظافة شخصية',
   'تأخير التبول، الكافيين، المشروبات الغازية', 80),
  ('خشونة الركبة', 'Knee osteoarthritis',
   'تمارين تقوية العضلات، وزن صحي، سباحة، كمادات دافئة',
   'الجلوس الطويل، صعود السلم بكثرة، الأوزان الثقيلة', 90),
  ('نقص فيتامين د', 'Vitamin D deficiency',
   'تعرض للشمس ١٥ دقيقة يوميًا، أسماك دهنية، بيض، ألبان مدعمة',
   'تجنب الشمس تمامًا، التدخين', 100),
  ('الصداع النصفي', 'Migraine',
   'نوم منتظم، ماء كثير، تسجيل المحفزات، راحة في غرفة هادئة',
   'قلة النوم، الجفاف، الجبن والكافيين والتدخين، الضوضاء', 110),
  ('التهاب الجلد التحسسي', 'Atopic dermatitis',
   'ترطيب الجلد يوميًا، ملابس قطنية، صابون لطيف',
   'الصوف، العطور، الماء الساخن، الحكة المستمرة', 120)
) as d(ar, en, allowed, forbidden, sort)
on conflict (tenant_id, name_ar) do nothing;

-- ---------- a few drugs the starter catalogue needs, if the clinic has not got them ----------
insert into drugs (name_en, name_ar, generic, form, strength)
select v.en, v.ar, v.gen, v.form, v.str
from (values
  ('Atorvastatin', 'أتورفاستاتين', 'Atorvastatin', 'أقراص', '10 مجم'),
  ('Aspirin', 'أسبرين أطفال', 'Acetylsalicylic acid', 'أقراص', '81 مجم'),
  ('Metformin', 'ميتفورمين', 'Metformin', 'أقراص', '500 مجم'),
  ('Amlodipine', 'أملوديبين', 'Amlodipine', 'أقراص', '5 مجم'),
  ('Ferrous sulfate', 'حديد', 'Ferrous sulfate', 'أقراص', '200 مجم'),
  ('Nexium', 'نيكسيوم', 'Esomeprazole', 'كبسولات', '40 مجم'),
  ('Zyrtec', 'زيرتك', 'Cetirizine', 'أقراص', '10 مجم')
) as v(en, ar, gen, form, str)
where not exists (select 1 from drugs d where d.name_en = v.en);

-- ---------- suggested medicines for each disease ----------
insert into disease_drugs (tenant_id, disease_id, drug_name, dose, frequency, duration, route, position)
select d.tenant_id, d.id, m.drug, m.dose, m.freq, m.dur, m.route, m.pos
from diseases d
join (values
  ('ارتفاع الكوليسترول', 'Atorvastatin', '10 مجم', 'مرة يوميًا', '٣٠ يومًا', 'فموي', 1),
  ('ارتفاع الكوليسترول', 'Aspirin', '81 مجم', 'مرة يوميًا', '٣٠ يومًا', 'فموي', 2),
  ('السكري من النوع الثاني', 'Metformin', '500 مجم', 'مرتين يوميًا', '٣٠ يومًا', 'فموي', 1),
  ('ارتفاع ضغط الدم', 'Amlodipine', '5 مجم', 'مرة يوميًا', '٣٠ يومًا', 'فموي', 1),
  ('أنيميا نقص الحديد', 'Ferrous sulfate', '200 مجم', 'مرة يوميًا', '٦٠ يومًا', 'فموي', 1),
  ('التهاب الحلق واللوزتين', 'Augmentin 1g', '١ جم', 'مرتين يوميًا', '٧ أيام', 'فموي', 1),
  ('التهاب الحلق واللوزتين', 'Panadol', '500 مجم', 'كل ٨ ساعات', '٥ أيام', 'فموي', 2),
  ('نزلة معوية', 'Flagyl 500', '500 مجم', '٣ مرات يوميًا', '٥ أيام', 'فموي', 1),
  ('حموضة والمريء', 'Nexium', '40 مجم', 'مرة يوميًا', '١٤ يومًا', 'فموي', 1),
  ('التهاب المسالك البولية', 'Ciproxin 500', '500 مجم', 'مرتين يوميًا', '٧ أيام', 'فموي', 1),
  ('خشونة الركبة', 'Panadol Extra', 'قرص', '٣ مرات يوميًا', '١٤ يومًا', 'فموي', 1),
  ('الصداع النصفي', 'Panadol Extra', 'قرص', 'عند اللزوم', '١٠ أيام', 'فموي', 1),
  ('التهاب الجلد التحسسي', 'Zyrtec', '10 مجم', 'مرة يوميًا', '١٤ يومًا', 'فموي', 1),
  ('نقص فيتامين د', 'Vitamin D3', '50000 وحدة', 'مرة أسبوعيًا', '٨ أسابيع', 'فموي', 1)
) as m(disease, drug, dose, freq, dur, route, pos)
  on m.disease = d.name_ar
where not exists (
  select 1 from disease_drugs dd where dd.tenant_id = d.tenant_id and dd.disease_id = d.id
);

update disease_drugs dd
set drug_id = dr.id
from drugs dr
where dd.drug_id is null
  and (dr.name_en = dd.drug_name or dr.name_ar = dd.drug_name);

-- ---------- grants for the application role ----------
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'clinic_app') then
    execute 'grant select, insert, update, delete on specialties to clinic_app';
    execute 'grant select, insert, update, delete on diseases to clinic_app';
    execute 'grant select, insert, update, delete on disease_drugs to clinic_app';
    execute 'grant select on drugs to clinic_app';
  end if;
end $$;
