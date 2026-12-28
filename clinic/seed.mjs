// Demo data: two clinics on one server, each isolated by tenant_id + RLS.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { ensurePostgres, stopPostgres } from './lib/pg-boot.mjs';
import { adminPool as pool } from './lib/db.mjs';
import { hashPassword } from './lib/auth.mjs';
import { isoDate, addDays } from './lib/util.mjs';
import { config } from './lib/config.mjs';

await ensurePostgres();
// when DATABASE_URL is set, lib/db.mjs points both pools at the remote database

const PASSWORD = hashPassword('Passw0rd!');
const today = isoDate();
const tomorrow = addDays(today, 1);
const uid = () => crypto.randomUUID();

async function q(sql, params = []) {
  const r = await pool.query(sql, params);
  return r.rows;
}
async function one(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0];
}

// wipe (children first; cascade handles the rest)
await q('delete from tenants');
await q('delete from drugs');

const DRUGS = [
  ['Panadol', 'بانادول', 'Paracetamol', 'أقراص', '500 مجم'],
  ['Panadol Extra', 'بانادول إكسترا', 'Paracetamol + Caffeine', 'أقراص', '500/65 مجم'],
  ['Augmentin 1g', 'أوجمنتين ١ جم', 'Amoxicillin + Clavulanate', 'أقراص', '1 جم'],
  ['Amoxil 500', 'أموكسيل ٥٠٠', 'Amoxicillin', 'كبسولات', '500 مجم'],
  ['Zithromax', 'زيثروماكس', 'Azithromycin', 'أقراص', '500 مجم'],
  ['Zinnat 250', 'زينات ٢٥٠', 'Cefuroxime', 'أقراص', '250 مجم'],
  ['Ciproxin 500', 'سيبروكسين ٥٠٠', 'Ciprofloxacin', 'أقراص', '500 مجم'],
  ['Flagyl 500', 'فلاجيل ٥٠٠', 'Metronidazole', 'أقراص', '500 مجم'],
  ['Antinal', 'أنتينال', 'Nifuroxazide', 'كبسولات', '200 مجم'],
  ['Cataflam 50', 'كاتافلام ٥٠', 'Diclofenac potassium', 'أقراص', '50 مجم'],
  ['Brufen 600', 'بروفين ٦٠٠', 'Ibuprofen', 'أقراص', '600 مجم'],
  ['Voltaren Emulgel', 'فولتارين جيل', 'Diclofenac diethylamine', 'جل', '1%'],
  ['Concor 5', 'كونكور ٥', 'Bisoprolol', 'أقراص', '5 مجم'],
  ['Capoten 25', 'كابوتن ٢٥', 'Captopril', 'أقراص', '25 مجم'],
  ['Aldomet 250', 'الدوميت ٢٥٠', 'Methyldopa', 'أقراص', '250 مجم'],
  ['Lasix 40', 'لازيكس ٤٠', 'Furosemide', 'أقراص', '40 مجم'],
  ['Plavix 75', 'بلافيكس ٧٥', 'Clopidogrel', 'أقراص', '75 مجم'],
  ['Aspirin Protect', 'أسبرين بروتكت', 'Acetylsalicylic acid', 'أقراص', '100 مجم'],
  ['Ator 20', 'أتور ٢٠', 'Atorvastatin', 'أقراص', '20 مجم'],
  ['Glucophage 850', 'جلوكوفاج ٨٥٠', 'Metformin', 'أقراص', '850 مجم'],
  ['Amaryl 2', 'أمريل ٢', 'Glimepiride', 'أقراص', '2 مجم'],
  ['Diamicron MR', 'دياميكرون', 'Gliclazide', 'أقراص', '60 مجم'],
  ['Lantus', 'لانتوس', 'Insulin glargine', 'قلم', '100 وحدة/مل'],
  ['Ventolin', 'فنتولين', 'Salbutamol', 'بخاخ', '100 ميكروجرام'],
  ['Seretide 250', 'سيريتايد ٢٥٠', 'Fluticasone + Salmeterol', 'بخاخ', '250/50'],
  ['Nexium 40', 'نيكسيوم ٤٠', 'Esomeprazole', 'أقراص', '40 مجم'],
  ['Antodine 20', 'أنتودين ٢٠', 'Famotidine', 'أقراص', '20 مجم'],
  ['Motilium 10', 'موتيليوم ١٠', 'Domperidone', 'أقراص', '10 مجم'],
  ['Telfast 180', 'تلفاست ١٨٠', 'Fexofenadine', 'أقراص', '180 مجم'],
  ['Zyrtec 10', 'زيرتك ١٠', 'Cetirizine', 'أقراص', '10 مجم'],
  ['Otrivin', 'أوتريفين', 'Xylometazoline', 'بخاخ', '0.1%'],
  ['Devit-3', 'ديفيت ٣', 'Cholecalciferol', 'نقط', '2800 IU/ml'],
  ['Feroglobin', 'فيروجلوبين', 'Iron + Folic acid', 'كبسولات', '—'],
  ['Calcium D3', 'كالسيوم دي ٣', 'Calcium carbonate + D3', 'أقراص', '500 مجم'],
  ['Lactulose', 'لاكتولوز', 'Lactulose', 'شراب', '66.7%'],
  ['Milga', 'ميلجا', 'Vitamin B complex', 'أقراص', '—']
];
for (const [en, ar, gen, form, strength] of DRUGS) {
  await q(`insert into drugs (name_en, name_ar, generic, form, strength) values ($1,$2,$3,$4,$5)`,
    [en, ar, gen, form, strength]);
}

// ---------------- clinic 1: Nile ----------------
const nile = await one(`
  insert into tenants (slug, name_ar, name_en, settings, plan) values ($1,$2,$3,$4,$5) returning *`,
  ['nile', 'عيادة النيل التخصصية', 'Nile Specialized Clinic', JSON.stringify({
    color: '#0f766e',
    phone: '+20 2 2735 4411',
    address: '١٢ شارع البطل أحمد عبد العزيز، المهندسين، الجيزة',
    slogan_ar: 'رعاية أسرية من ١٩٩٨'
  }), 'center']);

const nileBranch = await one(`
  insert into branches (tenant_id, name_ar, name_en, address_ar, phone, is_default)
  values ($1,$2,$3,$4,$5,true) returning *`,
  [nile.id, 'فرع المهندسين', 'Mohandessin branch', '١٢ شارع البطل أحمد عبد العزيز، المهندسين', '+20 2 2735 4411']);

async function user(tenantId, email, name, role, extra = {}) {
  return one(`
    insert into users (tenant_id, email, password_hash, full_name_ar, full_name_en, role, specialty_ar, specialty_en, share_pct, phone, is_platform_admin)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
    [tenantId, email, PASSWORD, name, extra.nameEn || null, role, extra.specialtyAr || null,
     extra.specialtyEn || null, extra.share || 0, extra.phone || null, extra.platform === true]);
}

// The operator account: she runs the platform, not one clinic.
const operator = await user(nile.id, 'admin@eyada.app', 'رانيا رجب (إدارة المنصة)', 'owner',
  { nameEn: 'Rania Ragab (platform)', platform: true, phone: '0115 115 0087' });

const mona = await user(nile.id, 'mona@nile.eg', 'منى عبد الرحمن', 'owner', { nameEn: 'Mona Abdelrahman', phone: '0100 111 2233' });
const hala = await user(nile.id, 'hala@nile.eg', 'د. هالة منصور', 'doctor', { nameEn: 'Dr. Hala Mansour', specialtyAr: 'باطنة وسكر', specialtyEn: 'Internal medicine', share: 60, phone: '0100 222 3344' });
const karim = await user(nile.id, 'karim@nile.eg', 'د. كريم شوقي', 'doctor', { nameEn: 'Dr. Karim Shawky', specialtyAr: 'طب أطفال', specialtyEn: 'Pediatrics', share: 55, phone: '0100 333 4455' });
const marwan = await user(nile.id, 'marwan@nile.eg', 'د. مروان عبد الله', 'doctor', { nameEn: 'Dr. Marwan Abdallah', specialtyAr: 'قلب وأوعية دموية', specialtyEn: 'Cardiology', share: 65, phone: '0100 444 5566' });
const sara = await user(nile.id, 'sara@nile.eg', 'سارة فتحي', 'reception', { nameEn: 'Sara Fathy', phone: '0100 555 6677' });
const amal = await user(nile.id, 'amal@nile.eg', 'أمل حسن', 'nurse', { nameEn: 'Amal Hassan', phone: '0100 666 7788' });
const tarek = await user(nile.id, 'tarek@nile.eg', 'طارق سمير', 'accountant', { nameEn: 'Tarek Samir', phone: '0100 777 8899' });

// weekly shifts: weekday 0 = Sunday
const SHIFTS = [
  [karim.id, 0, '09:00', '13:00', 15],
  [karim.id, 2, '09:00', '13:00', 15],
  [karim.id, 4, '14:00', '20:00', 15],
  [karim.id, 6, '17:00', '21:00', 15],
  [hala.id, 0, '16:00', '20:00', 20],
  [hala.id, 1, '10:00', '14:00', 20],
  [hala.id, 3, '10:00', '14:00', 20],
  [hala.id, 4, '16:00', '21:00', 20],
  [marwan.id, 1, '17:00', '21:00', 30],
  [marwan.id, 3, '17:00', '21:00', 30],
  [marwan.id, 4, '15:00', '20:00', 30]
];
for (const [doctorId, weekday, from, to, slot] of SHIFTS) {
  await q(`insert into doctor_schedules (tenant_id, branch_id, doctor_id, weekday, start_time, end_time, slot_minutes)
           values ($1,$2,$3,$4,$5,$6,$7)`,
    [nile.id, nileBranch.id, doctorId, weekday, from, to, slot]);
}
// one day off example: د. مروان in two days
await q(`insert into schedule_exceptions (tenant_id, doctor_id, on_date, is_closed, note)
         values ($1,$2,$3,true,$4)`, [nile.id, marwan.id, addDays(today, 2), 'مؤتمر جمعية القلب']);

async function patient(tenantId, branchId, p) {
  return one(`
    insert into patients (tenant_id, branch_id, code, full_name, phone, alt_phone, gender, birth_date,
                          national_id, address, blood_type, notes, created_by)
    values ($1,$2,'P-' || lpad(nextval('patient_code_seq')::text, 5, '0'),$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    returning *`,
    [tenantId, branchId, p.name, p.phone || null, p.alt || null, p.gender, p.dob || null,
     p.nid || null, p.address || null, p.blood || null, p.notes || null, p.createdBy || null]);
}

const pAhmed = await patient(nile.id, nileBranch.id, { name: 'أحمد سمير عبد الحميد', phone: '01001234567', gender: 'male', dob: '1985-03-12', blood: 'O+', address: '٩ شارع جامعة الدول العربية، المهندسين', createdBy: sara.id });
const pFatma = await patient(nile.id, nileBranch.id, { name: 'فاطمة السيد إبراهيم', phone: '01122334455', gender: 'female', dob: '1972-07-08', blood: 'A+', address: '٢٤ شارع شهاب، المهندسين', createdBy: sara.id });
const pMahmoud = await patient(nile.id, nileBranch.id, { name: 'محمود عبد العزيز حسن', phone: '01233445566', gender: 'male', dob: '1968-11-20', blood: 'B+', address: '٧ شارع سوريا، المهندسين', createdBy: sara.id });
const pSalma = await patient(nile.id, nileBranch.id, { name: 'سلمى مصطفى كامل', phone: '01099887766', gender: 'female', dob: '1994-02-15', blood: 'AB+', createdBy: sara.id });
const pYoussef = await patient(nile.id, nileBranch.id, { name: 'يوسف إبراهيم فؤاد', phone: '01011223344', gender: 'male', dob: '2016-05-04', blood: 'O-', createdBy: sara.id });
const pMariam = await patient(nile.id, nileBranch.id, { name: 'مريم أشرف سعيد', phone: '01277889900', gender: 'female', dob: '1988-09-30', blood: 'A-', createdBy: sara.id });
const pOmar = await patient(nile.id, nileBranch.id, { name: 'عمر خالد عبد الرحمن', phone: '01155667788', gender: 'male', dob: '1979-01-25', blood: 'B-', createdBy: sara.id });
const pHeba = await patient(nile.id, nileBranch.id, { name: 'هبة الله ناصر', phone: '01066778899', gender: 'female', dob: '1991-12-11', blood: 'O+', createdBy: sara.id });
const pTarek = await patient(nile.id, nileBranch.id, { name: 'طارق فتحي محمود', phone: '01288990011', gender: 'male', dob: '1955-06-17', blood: 'A+', createdBy: sara.id });
const pNourhan = await patient(nile.id, nileBranch.id, { name: 'نورهان عادل زكي', phone: '01033445566', gender: 'female', dob: '2001-04-22', blood: 'O+', createdBy: sara.id });
const pHassan = await patient(nile.id, nileBranch.id, { name: 'حسن علي عبد الله', phone: '01199001122', gender: 'male', dob: '1962-08-09', blood: 'B+', createdBy: sara.id });
const pGanna = await patient(nile.id, nileBranch.id, { name: 'جنة محمد رضا', phone: '01211223344', gender: 'female', dob: '2019-10-02', blood: 'A+', createdBy: sara.id });
const pIbrahim = await patient(nile.id, nileBranch.id, { name: 'إبراهيم صابر عوض', phone: '01077889900', gender: 'male', dob: '1983-02-28', blood: 'O+', createdBy: sara.id });
const pRania = await patient(nile.id, nileBranch.id, { name: 'رانيا سمير جرجس', phone: '01155667711', gender: 'female', dob: '1977-05-19', blood: 'A+', createdBy: sara.id });

const ALLERGIES = [
  [pAhmed.id, 'بنسلين', 'severe', 'طفح جلدي وتورم في الوجه', sara.id],
  [pFatma.id, 'أسبرين', 'moderate', 'حموضة وحرقان في المعدة', amal.id],
  [pYoussef.id, 'ألبان', 'mild', 'إسهال', amal.id],
  [pTarek.id, 'سلفا', 'severe', 'ضيق تنفس', sara.id]
];
for (const [pid, substance, sev, reaction, by] of ALLERGIES) {
  await q(`insert into allergies (tenant_id, patient_id, substance, severity, reaction, recorded_by)
           values ($1,$2,$3,$4,$5,$6)`, [nile.id, pid, substance, sev, reaction, by]);
}

async function appointment(doctorId, patientId, date, start, end, status, queueNo, source = 'booking', by = sara.id) {
  return one(`
    insert into appointments (tenant_id, branch_id, patient_id, doctor_id, appt_date, start_time, end_time,
                              status, source, queue_no, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
    [nile.id, nileBranch.id, patientId, doctorId, date, start, end, status, source, queueNo, by]);
}

const aYoussef = await appointment(karim.id, pYoussef.id, today, '14:00', '14:15', 'done', 1);
const aGanna = await appointment(karim.id, pGanna.id, today, '14:15', '14:30', 'done', 2);
const aMariam = await appointment(karim.id, pMariam.id, today, '15:00', '15:15', 'arrived', 3);
await appointment(karim.id, pOmar.id, today, '15:45', '16:00', 'booked', null);
await appointment(karim.id, pSalma.id, today, '16:30', '16:45', 'booked', null);
const aMahmoud = await appointment(marwan.id, pMahmoud.id, today, '15:00', '15:30', 'in_progress', 4);
const aHassan = await appointment(marwan.id, pHassan.id, today, '16:00', '16:30', 'arrived', 5);
await appointment(marwan.id, pNourhan.id, today, '17:00', '17:30', 'booked', null);
await appointment(hala.id, pFatma.id, today, '16:00', '16:20', 'booked', null);
await appointment(hala.id, pAhmed.id, today, '16:40', '17:00', 'booked', null);
await appointment(hala.id, pTarek.id, today, '17:20', '17:40', 'booked', null);
await appointment(hala.id, pHeba.id, today, '18:00', '18:20', 'booked', null);
await appointment(hala.id, pIbrahim.id, today, '18:40', '19:00', 'cancelled', null);
// tomorrow
await appointment(karim.id, pIbrahim.id, tomorrow, '09:00', '09:15', 'booked', null);
await appointment(karim.id, pRania.id, tomorrow, '09:15', '09:30', 'booked', null);
await appointment(hala.id, pSalma.id, tomorrow, '10:00', '10:20', 'booked', null);
await appointment(marwan.id, pOmar.id, tomorrow, '17:00', '17:30', 'booked', null);
await appointment(karim.id, pRania.id, today, '17:00', '17:15', 'no_show', null);

async function visit(patientId, doctorId, apptId, when, complaint, diagnosis, notes, by) {
  return one(`
    insert into visits (tenant_id, patient_id, doctor_id, appointment_id, code, visit_date, complaint, diagnosis, notes, created_by)
    values ($1,$2,$3,$4,'V-' || lpad(nextval('visit_code_seq')::text, 5, '0'),$5,$6,$7,$8,$9) returning *`,
    [nile.id, patientId, doctorId, apptId, when, complaint, diagnosis, notes, by]);
}

const vYoussef = await visit(pYoussef.id, karim.id, aYoussef.id, `${today} 14:08`, 'حرارة ٣٨.٥ وسعال من ٣ أيام', 'التهاب شعبي حاد', 'الرئة سليمة، لا صفير. راحة وسوائل دافئة.', karim.id);
const vGanna = await visit(pGanna.id, karim.id, aGanna.id, `${today} 14:22`, 'ترجيع وإسهال من أمس', 'نزلة معوية حادة', 'لا علامات جفاف. محلول معالجة الجفاف.', karim.id);
const vMahmoud = await visit(pMahmoud.id, marwan.id, aMahmoud.id, `${today} 15:06`, 'دوخة وضربات قلب سريعة', null, null, marwan.id);
const vFatmaOld = await visit(pFatma.id, hala.id, null, `${addDays(today, -21)} 11:30`, 'عطش وتبول متكرر', 'سكري نوع ٢ غير منتظم', 'تعديل جرعة الميتفورمين ومراجعة بعد شهر.', hala.id);
const vTarekOld = await visit(pTarek.id, marwan.id, null, `${addDays(today, -35)} 18:10`, 'صداع وضغط مرتفع', 'ارتفاع ضغط الدم الأساسي', 'تقليل الملح ومتابعة الضغط أسبوعيًا.', marwan.id);

const VITALS = [
  [pYoussef.id, vYoussef.id, `${today} 14:05`, 38.5, 112, null, null, 97, 24, 128, null],
  [pGanna.id, vGanna.id, `${today} 14:20`, 37.6, 98, null, null, 99, 18, 108, null],
  [pMahmoud.id, vMahmoud.id, `${today} 15:02`, 36.8, 96, 155, 95, 98, 88, 172, 140],
  [pHassan.id, null, `${today} 16:01`, 36.9, 88, 145, 90, 97, 81, 169, 112],
  [pFatma.id, vFatmaOld.id, `${addDays(today, -21)} 11:25`, 36.7, 82, 138, 85, 98, 76, 158, 186],
  [pTarek.id, vTarekOld.id, `${addDays(today, -35)} 18:05`, 36.6, 78, 168, 100, 97, 92, 174, 105],
  [pAhmed.id, null, `${addDays(today, -8)} 10:15`, 36.9, 74, 122, 80, 99, 84, 178, 92]
];
for (const [pid, vid, at, temp, pulse, sys, dia, spo2, weight, height, glucose] of VITALS) {
  await q(`insert into vitals (tenant_id, patient_id, visit_id, measured_at, temp_c, pulse, bp_sys, bp_dia, spo2, weight_kg, height_cm, glucose, recorded_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [nile.id, pid, vid, at, temp, pulse, sys, dia, spo2, weight, height, glucose, amal.id]);
}

async function prescription(patientId, visitId, doctorId, items, notes = null) {
  const rx = await one(`insert into prescriptions (tenant_id, patient_id, visit_id, doctor_id, notes, created_by)
                        values ($1,$2,$3,$4,$5,$6) returning *`,
    [nile.id, patientId, visitId, doctorId, notes, doctorId]);
  let pos = 0;
  for (const it of items) {
    await q(`insert into prescription_items (tenant_id, prescription_id, drug_name, dose, frequency, duration, route, notes, position)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [nile.id, rx.id, it[0], it[1], it[2], it[3], it[4] || null, it[5] || null, pos++]);
  }
  return rx;
}

const rxYoussef = await prescription(pYoussef.id, vYoussef.id, karim.id, [
  ['أوجمنتين ١ جم', 'قرص', 'كل ١٢ ساعة', '٧ أيام', 'فموي'],
  ['بانادول شراب', '٥ مل', 'كل ٦ ساعات عند الحاجة', '٤ أيام', 'فموي', 'بعد الأكل'],
  ['فنتولين', 'بختين', 'عند ضيق النفس', 'عند الحاجة', 'استنشاق']
], 'مراجعة لو الحرارة مستمرة بعد ٤٨ ساعة.');
const rxFatma = await prescription(pFatma.id, vFatmaOld.id, hala.id, [
  ['جلوكوفاج ٨٥٠', 'قرص', 'مرتين يوميًا', 'شهر', 'فموي', 'بعد الأكل'],
  ['أتور ٢٠', 'قرص', 'مرة يوميًا ليلًا', 'شهر', 'فموي']
]);
await prescription(pTarek.id, vTarekOld.id, marwan.id, [
  ['كونكور ٥', 'قرص', 'مرة يوميًا صباحًا', 'شهر', 'فموي'],
  ['أسبرين بروتكت', 'قرص', 'مرة يوميًا', 'شهر', 'فموي', 'بعد الغداء']
]);

// ---- lab + imaging attachments as real PDFs ----
const upDir = path.join(config.uploadDir, 'nile');
fs.mkdirSync(upDir, { recursive: true });

async function makePdf(file, title, lines) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText('Nile Specialized Clinic - Laboratory', { x: 50, y: 780, size: 14, font: bold, color: rgb(0.06, 0.46, 0.43) });
  page.drawText(title, { x: 50, y: 755, size: 12, font: bold });
  page.drawText(`Date: ${today}`, { x: 50, y: 738, size: 10, font });
  let y = 700;
  for (const [k, v] of lines) {
    page.drawText(k, { x: 50, y, size: 10, font });
    page.drawText(String(v), { x: 330, y, size: 10, font: bold });
    page.drawLine({ start: { x: 50, y: y - 4 }, end: { x: 545, y: y - 4 }, thickness: 0.4, color: rgb(0.85, 0.89, 0.92) });
    y -= 22;
  }
  page.drawText('Dr. Hala Mansour - Internal Medicine', { x: 50, y: 90, size: 9, font });
  const bytes = await doc.save();
  fs.writeFileSync(file, bytes);
  return bytes.length;
}

const labSize = await makePdf(path.join(upDir, 'cbc-ahmed.pdf'), 'Complete Blood Count (CBC)', [
  ['Haemoglobin', '14.2 g/dL'], ['WBC', '7.4 x10^3/uL'], ['Platelets', '268 x10^3/uL'],
  ['MCV', '86 fL'], ['Neutrophils', '58 %'], ['Lymphocytes', '32 %'], ['ESR', '12 mm/hr']
]);
const xraySize = await makePdf(path.join(upDir, 'cxr-ahmed.pdf'), 'Chest X-Ray Report', [
  ['View', 'PA erect'], ['Lungs', 'Clear, no infiltration'], ['Heart size', 'Normal'],
  ['Costophrenic angles', 'Free'], ['Impression', 'Normal chest radiograph']
]);

await q(`insert into attachments (tenant_id, patient_id, kind, filename, stored_path, mime_type, byte_size, uploaded_by)
         values ($1,$2,'lab',$3,$4,'application/pdf',$5,$6)`,
  [nile.id, pAhmed.id, 'تحليل صورة دم كاملة - CBC.pdf', path.join(upDir, 'cbc-ahmed.pdf'), labSize, sara.id]);
await q(`insert into attachments (tenant_id, patient_id, kind, filename, stored_path, mime_type, byte_size, uploaded_by)
         values ($1,$2,'imaging',$3,$4,'application/pdf',$5,$6)`,
  [nile.id, pAhmed.id, 'أشعة صدر - Chest X-Ray.pdf', path.join(upDir, 'cxr-ahmed.pdf'), xraySize, amal.id]);

const AUDIT = [
  [sara.id, 'سارة فتحي', 'patient_created', 'patient', pAhmed.id, { code: pAhmed.code }],
  [sara.id, 'سارة فتحي', 'appointment_created', 'appointment', aYoussef.id, { date: today, start: '14:00' }],
  [amal.id, 'أمل حسن', 'vitals_recorded', 'patient', pYoussef.id, null],
  [karim.id, 'د. كريم شوقي', 'prescription_saved', 'prescription', rxYoussef.id, { items: 3 }],
  [sara.id, 'سارة فتحي', 'appointment_arrived', 'appointment', aMariam.id, { queue_no: 3 }],
  [marwan.id, 'د. مروان عبد الله', 'appointment_in_progress', 'appointment', aMahmoud.id, { queue_no: 4 }],
  [mona.id, 'منى عبد الرحمن', 'settings_saved', 'tenant', nile.id, { color: '#0f766e' }]
];
for (const [actorId, actorName, action, entity, entityId, detail] of AUDIT) {
  await q(`insert into audit_log (tenant_id, actor_id, actor_name, action, entity, entity_id, detail)
           values ($1,$2,$3,$4,$5,$6,$7)`,
    [nile.id, actorId, actorName, action, entity, entityId, detail ? JSON.stringify(detail) : null]);
}

// ---------------- clinic 2: Al-Shifa ----------------
const shifa = await one(`insert into tenants (slug, name_ar, name_en, settings, plan) values ($1,$2,$3,$4,$5) returning *`,
  ['shifa', 'مركز الشفاء الطبي', 'Al-Shifa Medical Centre', JSON.stringify({
    color: '#1d4ed8', phone: '+20 2 3585 2200', address: '٤٥ شارع الملك فيصل، الجيزة', slogan_ar: 'مركز طبي متكامل'
  }), 'center']);
const shifaBranch = await one(`insert into branches (tenant_id, name_ar, name_en, address_ar, phone, is_default)
  values ($1,$2,$3,$4,$5,true) returning *`, [shifa.id, 'فرع فيصل', 'Faisal branch', '٤٥ شارع الملك فيصل، الجيزة', '+20 2 3585 2200']);

const sherif = await user(shifa.id, 'sherif@shifa.eg', 'د. شريف الجندي', 'owner', { nameEn: 'Dr. Sherif Elgendy', specialtyAr: 'طب أسرة', share: 100, phone: '0111 222 3344' });
const nada = await user(shifa.id, 'nada@shifa.eg', 'ندى مجدي', 'reception', { nameEn: 'Nada Magdy', phone: '0111 333 4455' });
const rana = await user(shifa.id, 'rana@shifa.eg', 'د. رنا فؤاد', 'doctor', { nameEn: 'Dr. Rana Fouad', specialtyAr: 'نساء وتوليد', share: 70 });

for (const [doctorId, weekday, from, to, slot] of [
  [sherif.id, 0, '10:00', '14:00', 20], [sherif.id, 2, '10:00', '14:00', 20], [sherif.id, 4, '16:00', '20:00', 20],
  [rana.id, 1, '12:00', '16:00', 30], [rana.id, 4, '12:00', '16:00', 30]
]) {
  await q(`insert into doctor_schedules (tenant_id, branch_id, doctor_id, weekday, start_time, end_time, slot_minutes)
           values ($1,$2,$3,$4,$5,$6,$7)`, [shifa.id, shifaBranch.id, doctorId, weekday, from, to, slot]);
}

const sp1 = await patient(shifa.id, shifaBranch.id, { name: 'سعاد كامل عبد الله', phone: '01004445566', gender: 'female', dob: '1965-04-11', blood: 'A+', createdBy: nada.id });
const sp2 = await patient(shifa.id, shifaBranch.id, { name: 'عمرو مصطفى حجازي', phone: '01117778899', gender: 'male', dob: '1990-08-23', blood: 'O+', createdBy: nada.id });
const sp3 = await patient(shifa.id, shifaBranch.id, { name: 'ليلى حسن الشاذلي', phone: '01278889900', gender: 'female', dob: '1999-01-07', blood: 'B+', createdBy: nada.id });

await one(`insert into appointments (tenant_id, branch_id, patient_id, doctor_id, appt_date, start_time, end_time, status, source, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,'booked','booking',$8) returning *`,
  [shifa.id, shifaBranch.id, sp1.id, sherif.id, today, '16:00', '16:20', nada.id]);
await one(`insert into appointments (tenant_id, branch_id, patient_id, doctor_id, appt_date, start_time, end_time, status, source, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,'arrived','booking',$8) returning *`,
  [shifa.id, shifaBranch.id, sp2.id, sherif.id, today, '16:20', '16:40', nada.id]);
await one(`insert into appointments (tenant_id, branch_id, patient_id, doctor_id, appt_date, start_time, end_time, status, source, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,'booked','booking',$8) returning *`,
  [shifa.id, shifaBranch.id, sp3.id, sherif.id, today, '16:40', '17:00', nada.id]);

await q(`insert into allergies (tenant_id, patient_id, substance, severity, reaction, recorded_by)
         values ($1,$2,'بنسلين','severe','تورم باللسان',$3)`, [shifa.id, sp2.id, nada.id]);

// ---------------- money: invoices, payments, expenses ----------------
await q('update users set default_fee = 250 where id = $1', [karim.id]);
await q('update users set default_fee = 300 where id = $1', [hala.id]);
await q('update users set default_fee = 400 where id = $1', [marwan.id]);

async function makeInvoice(o) {
  const issued = new Date();
  issued.setDate(issued.getDate() - (o.daysAgo || 0));
  issued.setHours(o.hour || 12, 15, 0, 0);
  const subtotal = o.items.reduce((s, i) => s + (i.qty || 1) * i.price, 0);
  const total = subtotal - (o.discount || 0);
  const inv = await one(`
    insert into invoices (tenant_id, number, patient_id, visit_id, issued_at, subtotal, discount, total, created_by)
    values ($1, 'INV-' || lpad(nextval('invoice_no_seq')::text, 5, '0'), $2, $3, $4, $5, $6, $7, $8) returning *`,
    [nile.id, o.patientId, o.visitId || null, issued, subtotal, o.discount || 0, total, sara.id]);
  let pos = 0;
  for (const it of o.items) {
    await q(`insert into invoice_items (tenant_id, invoice_id, doctor_id, kind, description, qty, unit_price, line_total, position)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [nile.id, inv.id, it.doctorId || null, it.kind || 'consultation', it.desc, it.qty || 1, it.price,
       (it.qty || 1) * it.price, pos++]);
  }
  if (o.pay) {
    const paidAt = new Date(issued);
    paidAt.setMinutes(paidAt.getMinutes() + 25);
    await q(`insert into payments (tenant_id, invoice_id, amount, method, paid_at, received_by)
             values ($1,$2,$3,$4,$5,$6)`,
      [nile.id, inv.id, o.pay.amount, o.pay.method, paidAt, sara.id]);
    await q('update invoices set status = $2 where id = $1',
      [inv.id, o.pay.amount >= total ? 'paid' : 'partial']);
  }
  return inv;
}

await makeInvoice({ patientId: pYoussef.id, visitId: vYoussef.id, daysAgo: 0, hour: 14,
  items: [{ doctorId: karim.id, desc: 'كشف طب أطفال', price: 250 },
          { kind: 'lab', desc: 'صورة دم كاملة CBC', price: 120 }],
  pay: { amount: 370, method: 'cash' } });

await makeInvoice({ patientId: pGanna.id, visitId: vGanna.id, daysAgo: 0, hour: 14,
  items: [{ doctorId: karim.id, desc: 'كشف طب أطفال', price: 250 }],
  pay: { amount: 150, method: 'cash' } });

await makeInvoice({ patientId: pMahmoud.id, daysAgo: 0, hour: 15,
  items: [{ doctorId: marwan.id, desc: 'كشف قلب وأوعية', price: 400 }] });

await makeInvoice({ patientId: pFatma.id, visitId: vFatmaOld.id, daysAgo: 21, hour: 11,
  items: [{ doctorId: hala.id, desc: 'كشف باطنة', price: 300 },
          { kind: 'lab', desc: 'تحليل سكر صائم', price: 90 }],
  pay: { amount: 390, method: 'card' } });

await makeInvoice({ patientId: pTarek.id, visitId: vTarekOld.id, daysAgo: 35, hour: 18,
  items: [{ doctorId: marwan.id, desc: 'كشف قلب', price: 400 },
          { kind: 'procedure', desc: 'رسم قلب ECG', price: 250 }],
  pay: { amount: 650, method: 'wallet' } });

// spread a week of takings so the reports page has real shape
const weekPatients = [pAhmed, pSalma, pOmar, pMariam, pHeba, pNourhan, pHassan, pIbrahim];
const weekDoctors = [karim, hala, marwan];
const dayPlan = [
  { d: 1, methods: ['cash', 'card', 'cash'] },
  { d: 2, methods: ['cash'] },
  { d: 3, methods: ['card', 'wallet'] },
  { d: 4, methods: ['cash', 'cash', 'wallet', 'card'] },
  { d: 5, methods: ['cash', 'card'], partial: true },
  { d: 6, methods: ['cash', 'wallet', 'card'] }
];
let pIdx = 0;
for (const day of dayPlan) {
  for (let n = 0; n < day.methods.length; n++) {
    const doc = weekDoctors[(day.d + n) % 3];
    const pat = weekPatients[pIdx++ % weekPatients.length];
    const fee = Number(doc.default_fee) || 250;
    const extra = n === 1 && day.d % 2 === 0 ? 120 : 0;
    const total = fee + extra;
    const amount = day.partial && n === 1 ? Math.round(total * 0.6) : total;
    await makeInvoice({
      patientId: pat.id, daysAgo: day.d, hour: 10 + n * 2,
      items: extra
        ? [{ doctorId: doc.id, desc: 'كشف', price: fee }, { kind: 'lab', desc: 'تحليل معمل', price: extra }]
        : [{ doctorId: doc.id, desc: 'كشف', price: fee }],
      pay: { amount, method: day.methods[n] }
    });
  }
}

const EXPENSES = [
  ['rent', 'إيجار العيادة - ديسمبر', 12000, 'transfer', 2],
  ['supplies', 'مستلزمات تعقيم وقفازات', 2400, 'cash', 1],
  ['utilities', 'كهربا ومياه', 1850, 'cash', 3],
  ['maintenance', 'صيانة جهاز أشعة', 900, 'cash', 2],
  ['other', 'ضيافة ومياه معدنية', 320, 'cash', 1]
];
for (const [cat, desc, amount, method, daysAgo] of EXPENSES) {
  const at = new Date();
  at.setDate(at.getDate() - daysAgo);
  at.setHours(10, 30, 0, 0);
  await q(`insert into expenses (tenant_id, category, description, amount, method, spent_at, paid_by)
           values ($1,$2,$3,$4,$5,$6,$7)`,
    [nile.id, cat, desc, amount, method, at, tarek.id]);
}

const counts = await one(`select
  (select count(*) from tenants) as tenants,
  (select count(*) from patients) as patients,
  (select count(*) from appointments) as appointments,
  (select count(*) from visits) as visits,
  (select count(*) from prescriptions) as rxs,
  (select count(*) from drugs) as drugs`);
console.log('seeded', counts);
await pool.end();
await stopPostgres();
