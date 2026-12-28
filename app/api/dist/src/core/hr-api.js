'use strict';
/* HR system - employee registration, leave, deductions. Node + Postgres (no framework). */
const ExcelJS = require('exceljs');
const db = require('../../db');
/* Framework-free core: every HR rule and query lives here, HTTP-agnostic so it can be
   tested without a server. The Nest controller is a thin shell over dispatch(). */
const DEFAULT_POLICY = [{ min_years: 0, days: 15 }, { min_years: 1, days: 21 }, { min_years: 5, days: 30 }, { min_years: 10, days: 45 }];
const DEFAULT_LEAVE_TYPES = [
    ['إجازة سنوية', 'Annual leave', 'tiers', 0, 1],
    ['إجازة مرضية', 'Sick leave', 'fixed', 15, 1],
    ['إجازة عارضة', 'Casual leave', 'fixed', 7, 1],
    ['إجازة بدون أجر', 'Unpaid leave', 'fixed', 0, 0],
];
const TRIGGERS = ['lateness', 'early_leave', 'absence', 'half_day', 'missing_checkout'];
const DEFAULT_DEDUCTION_RULES = [
    ['', 'lateness', 1, 15, 1, 1, 'day_fraction', 0],
    ['', 'lateness', 1, 15, 2, 2, 'day_fraction', 0],
    ['', 'lateness', 1, 15, 3, null, 'day_fraction', 0],
    ['', 'lateness', 16, null, 1, null, 'day_fraction', 0],
    ['', 'early_leave', 1, null, 1, null, 'day_fraction', 0],
    ['', 'absence', 0, null, 1, null, 'day_fraction', 1],
    ['', 'half_day', 0, null, 1, null, 'day_fraction', 0.5],
];
async function seedCompanyDefaults(companyId) {
    const cid = Number(companyId);
    if (!(await db.get('SELECT COUNT(*) AS c FROM leave_policies WHERE company_id=?', [cid])).c) {
        const ins = 'INSERT INTO leave_policies (company_id,min_years,days) VALUES (?,?,?)';
        for (const t of DEFAULT_POLICY)
            await db.run(ins, [cid, t.min_years, t.days]);
    }
    if (!(await db.get('SELECT COUNT(*) AS c FROM deduction_rules WHERE company_id=?', [cid])).c) {
        const ins = 'INSERT INTO deduction_rules (company_id,label,trigger,min_minutes,max_minutes,occurrence_from,occurrence_to,amount_type,amount) VALUES (?,?,?,?,?,?,?,?,?)';
        for (const r of DEFAULT_DEDUCTION_RULES)
            await db.run(ins, [cid, r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7]]);
    }
    if (!(await db.get('SELECT COUNT(*) AS c FROM leave_types WHERE company_id=?', [cid])).c) {
        const ins = 'INSERT INTO leave_types (company_id,name,name_en,days_source,annual_days,paid) VALUES (?,?,?,?,?,?)';
        for (const d of DEFAULT_LEAVE_TYPES)
            await db.run(ins, [cid, d[0], d[1], d[2], d[3], !!d[4]]);
    }
}
async function ensureLeaveTypes() {
    const cos = (await db.all('SELECT id FROM companies'));
    const ins = 'INSERT INTO leave_types (company_id,name,name_en,days_source,annual_days,paid) VALUES (?,?,?,?,?,?)';
    for (const c of cos) {
        const n = (await db.get('SELECT COUNT(*) AS c FROM leave_types WHERE company_id=?', [c.id])).c;
        if (!n)
            for (const d of DEFAULT_LEAVE_TYPES)
                await db.run(ins, [c.id, d[0], d[1], d[2], d[3], !!d[4]]);
        await seedCompanyDefaults(c.id);
    }
}
async function ensurePolicies() {
    const cos = (await db.all('SELECT id FROM companies'));
    const ins = 'INSERT INTO leave_policies (company_id,min_years,days) VALUES (?,?,?)';
    for (const c of cos) {
        const n = (await db.get('SELECT COUNT(*) AS c FROM leave_policies WHERE company_id=?', [c.id])).c;
        if (!n)
            for (const t of DEFAULT_POLICY)
                await db.run(ins, [c.id, t.min_years, t.days]);
    }
}
/* ---------- seed ---------- */
async function seed() {
    const n = (await db.get('SELECT COUNT(*) AS c FROM companies')).c;
    if (n > 0)
        return;
    const addCo = 'INSERT INTO companies (name,name_en,tax_id,crn,address,phone,code_prefix,probation_months) VALUES (?,?,?,?,?,?,?,?)';
    const c1 = (await db.run(addCo, ['سبيس إير للسياحة والسفر', 'Space Air Travel', '512-847-963', '103245', '١٢ شارع طلعت حرب، القاهرة', '0225741234', 'SP', 3])).lastInsertRowid;
    const c2 = (await db.run(addCo, ['النيل للرحلات السياحية', 'Nile Tours', '624-118-702', '208877', '٨ شارع الهرم، الجيزة', '0235876400', 'NL', 6])).lastInsertRowid;
    const addDept = 'INSERT INTO departments (company_id,name,name_en,manager) VALUES (?,?,?,?)';
    const d = {};
    for (const [name, nameEn, mgr] of [['الحجوزات', 'Reservations', 'محمود سيد'], ['المبيعات', 'Sales', 'هبة فؤاد'], ['الحسابات', 'Accounts', 'سامي عبد الله'], ['تقنية المعلومات', 'IT', 'كريم منصور'], ['الموارد البشرية', 'Human Resources', 'نهى رشدي']]) {
        d[name] = (await db.run(addDept, [c1, name, nameEn, mgr])).lastInsertRowid;
    }
    const d2 = {};
    for (const [name, nameEn, mgr] of [['الحجوزات', 'Reservations', 'أميرة لطفي'], ['المبيعات', 'Sales', 'طارق حسن'], ['الحسابات', 'Accounts', 'وليد نبيل']]) {
        d2[name] = (await db.run(addDept, [c2, name, nameEn, mgr])).lastInsertRowid;
    }
    const ins = `INSERT INTO employees
    (code,company_id,department_id,full_name,full_name_en,national_id,gender,birth_date,marital_status,nationality,phone,email,address,city,job_title,hire_date,contract_type,status,basic_salary,housing_allowance,transport_allowance,other_allowance,insurance_deduction,other_deduction,bank_account,notes,experience_years,leave_days_override,job_title_en)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    const rows = [
        ['SP-0001', c1, d['الحجوزات'], 'منى إبراهيم عبد الحميد', 'Mona Ibrahim', '28903120101234', 'female', '1989-03-12', 'متزوج', 'مصري', '01001234567', 'mona.ibrahim@spaceair.com', '١٢ شارع مصطفى النحاس، مدينة نصر', 'القاهرة', 'مشرف حجوزات', '2019-04-01', 'دائم', 'active', 14000, 2000, 800, 500, 1600, 0, '1234 5678 9012', '', 6, null, 'Reservations supervisor'],
        ['SP-0002', c1, d['الحجوزات'], 'أحمد سيد عبد الرحمن', 'Ahmed Sayed', '29607250101873', 'male', '1996-07-25', 'أعزب', 'مصري', '01122334455', 'ahmed.sayed@spaceair.com', '٥ شارع الجيش، العباسية', 'القاهرة', 'موظف حجوزات', '2022-09-15', 'دائم', 'active', 8500, 1000, 600, 0, 950, 0, '2345 6789 0123', '', 2, null, 'Reservations agent'],
        ['SP-0003', c1, d['المبيعات'], 'هبة فؤاد محمود', 'Heba Fouad', '29211150102456', 'female', '1992-11-15', 'متزوج', 'مصري', '01277889900', 'heba.fouad@spaceair.com', '٢٢ شارع الثورة، مصر الجديدة', 'القاهرة', 'مدير مبيعات', '2018-02-01', 'دائم', 'active', 18000, 3000, 1200, 1000, 2050, 0, '3456 7890 1234', '', 9, null, 'Sales manager'],
        ['SP-0004', c1, d['الحسابات'], 'سامي عبد الله حسن', 'Samy Abdallah', '28505030201122', 'male', '1985-05-03', 'متزوج', 'مصري', '01066554433', 'samy.abdallah@spaceair.com', '٩ شارع رمسيس', 'القاهرة', 'محاسب أول', '2015-06-10', 'دائم', 'active', 12500, 1500, 800, 0, 1450, 200, '4567 8901 2345', '', 12, null, 'Senior accountant'],
        ['SP-0005', c1, d['تقنية المعلومات'], 'كريم منصور علي', 'Karim Mansour', '30004180101567', 'male', '2000-04-18', 'أعزب', 'مصري', '01555667788', 'karim.mansour@spaceair.com', '٤٠ شارع مكرم عبيد، مدينة نصر', 'القاهرة', 'مهندس دعم فني', '2023-11-05', 'تحت التجربة', 'active', 9000, 1000, 600, 0, 1000, 0, '5678 9012 3456', 'تحت التجربة ٣ شهور', 1, null, 'IT support engineer'],
        ['SP-0006', c1, d['الموارد البشرية'], 'نهى رشدي عبد العزيز', 'Noha Roshdy', '29108200102891', 'female', '1991-08-20', 'متزوج', 'مصري', '01233445566', 'noha.roshdy@spaceair.com', '١٥ شارع الطيران، مدينة نصر', 'القاهرة', 'أخصائي موارد بشرية', '2020-01-12', 'دائم', 'leave', 10500, 1200, 600, 0, 1200, 0, '6789 0123 4567', 'في إجازة وضع', 5, null, 'HR specialist'],
        ['NL-0001', c2, d2['الحجوزات'], 'أميرة لطفي سعيد', 'Amira Lotfy', '29306250103245', 'female', '1993-06-25', 'أعزب', 'مصري', '01099887766', 'amira.lotfy@niletours.com', '٧ شارع جامعة الدول، المهندسين', 'الجيزة', 'مشرف حجوزات', '2021-03-20', 'دائم', 'active', 11000, 1500, 700, 0, 1250, 0, '7890 1234 5678', '', 3, null, 'Reservations supervisor'],
        ['NL-0002', c2, d2['المبيعات'], 'طارق حسن إبراهيم', 'Tarek Hassan', '28711150101998', 'male', '1987-11-15', 'متزوج', 'مصري', '01277665544', 'tarek.hassan@niletours.com', '٢ شارع الهرم', 'الجيزة', 'تنفيذي مبيعات', '2019-08-01', 'دائم', 'archived', 9500, 1000, 600, 0, 1100, 0, '8901 2345 6789', 'استقال في نوفمبر ٢٠٢٦', 8, null, 'Sales executive'],
    ];
    for (const r of rows)
        await db.run(ins, [...r]);
}
/* One place that turns a pair of times into an attendance row and the deduction that
   belongs to it. The manual screen and the fingerprint import both come through here,
   so an imported punch is charged by exactly the same shift and rules. */
/* A demo company is capped: the server refuses the employee that would cross the limit,
   so a prospect can never grow the demo past what was handed to them. */
/* what the shell needs to know about the company a user belongs to */
async function withCompanyFlags(u) {
    if (!u || !u.company_id)
        return u;
    const co = await db.get('SELECT is_demo, max_employees, name FROM companies WHERE id=?', [Number(u.company_id)]);
    if (!co)
        return u;
    const n = (await db.get('SELECT COUNT(*)::int AS c FROM employees WHERE company_id=? AND status <> \'archived\'', [Number(u.company_id)])).c;
    return { ...u, company_name: co.name, is_demo: !!co.is_demo, max_employees: co.max_employees, employee_count: n };
}
async function demoCapReached(companyId) {
    const co = await db.get('SELECT id, is_demo, max_employees, name FROM companies WHERE id=?', [Number(companyId)]);
    if (!co || !co.is_demo || !co.max_employees)
        return null;
    const n = (await db.get("SELECT COUNT(*)::int AS c FROM employees WHERE company_id=? AND status <> 'archived'", [co.id])).c;
    if (n < co.max_employees)
        return null;
    return { company: co, count: n, message: `وصلت إلى الحد الأقصى في النسخة التجريبية: ${co.max_employees} موظفين. النسخة الكاملة بلا حد لعدد الموظفين.` };
}
async function monthIsClosed(companyId, day) {
    const month = String(day || '').slice(0, 7);
    if (!month)
        return null;
    return db.get('SELECT * FROM payroll_closes WHERE company_id=? AND month=?', [Number(companyId), month]);
}
async function applyAttendance(emp, day, inMin, outMin, note, user) {
    const closed = await monthIsClosed(emp.company_id, day);
    if (closed) {
        const err = new Error(`الشهر ${closed.month} مقفل ولا يمكن تعديل الحضور أو الخصومات فيه`);
        err.code = 'MONTH_CLOSED';
        throw err;
    }
    const sch = await workScheduleFor(emp.company_id);
    const start = hhmm(sch.work_start), end = hhmm(sch.work_end);
    const late = Math.max(0, inMin - (start + Number(sch.grace_minutes || 0)));
    const early = outMin === null ? 0 : Math.max(0, end - outMin);
    const prev = await attendanceRow(emp.id, day);
    let deduction = 0, notes = [], usedRules = [];
    if (late > 0) {
        const occ = (await monthHits(emp.id, day, 'late_minutes')) + (prev && prev.late_minutes > 0 ? 0 : 1);
        const rule = await ruleFor(emp.company_id, 'lateness', late, occ);
        deduction += ruleAmount(rule, emp);
        if (rule) {
            notes.push(rule.label);
            usedRules.push(rule);
        }
    }
    if (early > 0) {
        const occ = (await monthHits(emp.id, day, 'early_leave_minutes')) + (prev && prev.early_leave_minutes > 0 ? 0 : 1);
        const rule = await ruleFor(emp.company_id, 'early_leave', early, occ);
        deduction += ruleAmount(rule, emp);
        if (rule) {
            notes.push(rule.label);
            usedRules.push(rule);
        }
    }
    const worked = outMin === null ? 0 : Math.max(0, outMin - inMin);
    await db.run(`INSERT INTO attendance (company_id,employee_id,work_date,check_in_at,check_out_at,check_in_min,check_out_min,worked_minutes,late_minutes,early_leave_minutes,status,deduction_amount,deduction_note,note,deduction_rule_json)
         VALUES (?,?,?::date,?::date + (? || ' minutes')::interval,${outMin === null ? 'NULL' : "?::date + (? || ' minutes')::interval"},?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (employee_id, work_date) DO UPDATE SET check_in_at=EXCLUDED.check_in_at, check_out_at=EXCLUDED.check_out_at,
           check_in_min=EXCLUDED.check_in_min, check_out_min=EXCLUDED.check_out_min, worked_minutes=EXCLUDED.worked_minutes,
           late_minutes=EXCLUDED.late_minutes, early_leave_minutes=EXCLUDED.early_leave_minutes, status=EXCLUDED.status,
           deduction_amount=EXCLUDED.deduction_amount, deduction_note=EXCLUDED.deduction_note, note=EXCLUDED.note,
           deduction_rule_json=EXCLUDED.deduction_rule_json, updated_at=now()`, outMin === null
        ? [emp.company_id, emp.id, day, day, String(inMin), inMin, null, worked, late, early, late > 0 ? 'late' : 'present', deduction, notes.join(' + '), str(note), JSON.stringify(ruleSnapshot(usedRules))]
        : [emp.company_id, emp.id, day, day, String(inMin), day, String(outMin), inMin, outMin, worked, late, early, late > 0 ? 'late' : 'present', deduction, notes.join(' + '), str(note), JSON.stringify(ruleSnapshot(usedRules))]);
    const row = await attendanceRow(emp.id, day);
    await audit(user, 'manual_attendance', 'attendance', row.id, `${emp.code} ${day} ${mmhh(inMin)}-${outMin === null ? '' : mmhh(outMin)}`);
    return { attendance: decorateAttendance(row), late_minutes: late, early_leave_minutes: early, deduction };
}
/* ---------- helpers ---------- */
const STATUS = { active: 'نشط', leave: 'في إجازة', archived: 'منتهي' };
const intOr = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const num = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const str = v => (v === null || v === undefined) ? '' : String(v).trim();
async function policyFor(companyId) {
    const rows = (await db.all('SELECT min_years, days FROM leave_policies WHERE company_id=? ORDER BY min_years', [Number(companyId)]));
    return rows.length ? rows : DEFAULT_POLICY;
}
async function leaveDaysFor(companyId, years, override) {
    if (override !== null && override !== undefined && override !== '')
        return Math.round(Number(override));
    const list = await policyFor(companyId);
    let days = list[0].days;
    for (const t of list)
        if (Number(years) >= Number(t.min_years))
            days = Number(t.days);
    return days;
}
function leaveYear(d) { return String(d || '').slice(0, 4) || String(new Date().getUTCFullYear()); }
async function leaveBalances(emp) {
    const types = (await db.all('SELECT * FROM leave_types WHERE company_id=? AND active = true ORDER BY id', [Number(emp.company_id)]));
    const year = String(new Date().getUTCFullYear());
    const out = [];
    for (const t of types) {
        const entitlement = t.days_source === 'tiers'
            ? await leaveDaysFor(emp.company_id, num(emp.experience_years), emp.leave_days_override)
            : num(t.annual_days);
        const used = (await db.get(`SELECT COALESCE(SUM(days),0) AS u FROM leave_requests
      WHERE employee_id=? AND type_id=? AND status='approved' AND EXTRACT(YEAR FROM from_date)::int = ?`, [emp.id, t.id, Number(year)])).u;
        const limited = t.days_source === 'tiers' || num(t.annual_days) > 0;
        out.push({
            type_id: t.id, name: t.name, name_en: t.name_en, paid: !!t.paid, from_tiers: t.days_source === 'tiers',
            entitlement: Math.round(entitlement * 100) / 100, used: Math.round(used * 100) / 100,
            remaining: limited ? Math.round((entitlement - used) * 100) / 100 : null,
            limited,
        });
    }
    return out;
}
async function withDerived(e) {
    const gross = num(e.basic_salary) + num(e.housing_allowance) + num(e.transport_allowance) + num(e.other_allowance);
    const ded = num(e.insurance_deduction) + num(e.other_deduction);
    const exp = num(e.experience_years);
    let probation_end = '';
    if (str(e.contract_type) === 'تحت التجربة' && str(e.hire_date)) {
        const months = Number(e.company_probation_months || 3);
        const d = new Date(str(e.hire_date) + 'T00:00:00Z');
        if (!Number.isNaN(d.getTime())) {
            d.setUTCMonth(d.getUTCMonth() + months);
            probation_end = d.toISOString().slice(0, 10);
        }
    }
    const today = new Date().toISOString().slice(0, 10);
    const not_started = !!str(e.hire_date) && str(e.hire_date) > today;
    return {
        probation_end,
        ...e, gross, deductions: ded, net: Math.round((gross - ded) * 100) / 100,
        not_started,
        status_label: not_started ? 'لم يبدأ بعد' : (STATUS[e.status] || e.status),
        experience_years: exp,
        leave_days: await leaveDaysFor(e.company_id, exp, e.leave_days_override),
    };
}
function birthFromNationalId(id) {
    if (!/^\d{14}$/.test(id))
        return null;
    const c = id[0] === '2' ? '19' : id[0] === '3' ? '20' : null;
    if (!c)
        return null;
    const y = c + id.slice(1, 3), m = id.slice(3, 5), d = id.slice(5, 7);
    const iso = `${y}-${m}-${d}`;
    const dt = new Date(iso + 'T00:00:00Z');
    if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso)
        return null;
    return { birth_date: iso, gender: Number(id[12]) % 2 === 1 ? 'male' : 'female' };
}
async function validateEmployee(p, existingId = null) {
    const f = {};
    if (!str(p.full_name))
        f.full_name = 'الاسم مطلوب';
    else if (str(p.full_name).length < 6)
        f.full_name = 'اكتب الاسم بالكامل (٦ حروف على الأقل)';
    const nid = str(p.national_id);
    if (!nid)
        f.national_id = 'الرقم القومي مطلوب';
    else if (!/^\d{14}$/.test(nid))
        f.national_id = 'الرقم القومي لازم ١٤ رقم';
    else {
        const dup = (await db.get('SELECT id, full_name FROM employees WHERE national_id = ?', [nid]));
        if (dup && dup.id !== existingId)
            f.national_id = `الرقم القومي مسجل بالفعل للموظف ${dup.full_name}`;
        const bd = birthFromNationalId(nid);
        if (!bd)
            f.national_id = 'الرقم القومي غير صحيح (التاريخ اللي جواه مش تاريخ حقيقي)';
        else if (str(p.birth_date) && str(p.birth_date) !== bd.birth_date)
            f.birth_date = `تاريخ الميلاد مش مطابق للرقم القومي (المفروض ${bd.birth_date})`;
    }
    const phone = str(p.phone).replace(/[\s-]/g, '');
    if (!phone)
        f.phone = 'رقم الموبايل مطلوب';
    else if (!/^(\+20|0020|0)?1[0125]\d{8}$/.test(phone))
        f.phone = 'رقم موبايل مصري غير صحيح (مثال: 01001234567)';
    const email = str(p.email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
        f.email = 'الإيميل غير صحيح';
    if (!str(p.job_title))
        f.job_title = 'المسمى الوظيفي مطلوب';
    if (!str(p.hire_date))
        f.hire_date = 'تاريخ التعيين مطلوب';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(str(p.hire_date)))
        f.hire_date = 'تاريخ التعيين غير صحيح';
    const company = (await db.get('SELECT id FROM companies WHERE id = ?', [Number(p.company_id)]));
    if (!company)
        f.company_id = 'اختر الشركة';
    const dept = p.department_id ? (await db.get('SELECT id, company_id FROM departments WHERE id = ?', [Number(p.department_id)])) : null;
    if (!dept)
        f.department_id = 'اختر القسم';
    else if (company && dept.company_id !== company.id)
        f.department_id = 'القسم مش تابع للشركة المختارة';
    const basic = num(p.basic_salary);
    if (!basic || basic <= 0)
        f.basic_salary = 'الراتب الأساسي لازم يكون أكبر من صفر';
    ['housing_allowance', 'transport_allowance', 'other_allowance', 'insurance_deduction', 'other_deduction'].forEach(k => {
        if (num(p[k]) < 0)
            f[k] = 'القيمة لا تكون بالسالب';
    });
    if (basic > 0 && num(p.insurance_deduction) > basic)
        f.insurance_deduction = 'خصم التأمينات أكبر من الراتب الأساسي';
    if (basic > 0 && (num(p.insurance_deduction) + num(p.other_deduction)) >= basic + num(p.housing_allowance) + num(p.transport_allowance) + num(p.other_allowance)) {
        f.other_deduction = 'الخصومات أكبر من أو تساوي إجمالي الراتب';
    }
    return f;
}
async function nextCode(companyId) {
    const co = (await db.get('SELECT code_prefix FROM companies WHERE id = ?', [Number(companyId)]));
    const prefix = (co && str(co.code_prefix)) || 'EMP';
    const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('^' + esc + '-(\\d+)$');
    let max = 0;
    (await db.all('SELECT code FROM employees WHERE company_id = ?', [Number(companyId)]))
        .forEach(r => { const m = re.exec(r.code); if (m)
        max = Math.max(max, Number(m[1])); });
    let code = prefix + '-' + String(max + 1).padStart(4, '0');
    let guard = 0;
    while ((await db.get('SELECT id FROM employees WHERE code = ?', [code])) && guard++ < 9999) {
        max++;
        code = prefix + '-' + String(max + 1).padStart(4, '0');
    }
    return code;
}
const SELECT_EMP = `SELECT e.*, c.name AS company_name, c.name_en AS company_name_en,
  d.name AS department_name, d.name_en AS department_name_en,
  c.code_prefix AS company_code_prefix, c.probation_months AS company_probation_months
  FROM employees e JOIN companies c ON c.id = e.company_id JOIN departments d ON d.id = e.department_id`;
/* ---------- import helpers ---------- */
const IMPORT_HEADERS = [
    { key: 'full_name', label: 'الاسم', aliases: ['الاسم', 'الاسم بالكامل', 'اسم الموظف'], width: 28 },
    { key: 'full_name_en', label: 'الاسم بالإنجليزي', aliases: ['الاسم بالإنجليزي', 'الاسم بالانجليزي', 'name'], width: 24 },
    { key: 'national_id', label: 'الرقم القومي', aliases: ['الرقم القومي', 'الرقم القومى'], width: 20 },
    { key: 'phone', label: 'الموبايل', aliases: ['الموبايل', 'رقم الموبايل', 'الهاتف', 'التليفون'], width: 18 },
    { key: 'email', label: 'الإيميل', aliases: ['الإيميل', 'الايميل', 'البريد الإلكتروني', 'email'], width: 26 },
    { key: 'company', label: 'الشركة', aliases: ['الشركة', 'الشركه'], width: 26 },
    { key: 'department', label: 'القسم', aliases: ['القسم', 'الادارة', 'الإدارة'], width: 18 },
    { key: 'job_title', label: 'المسمى الوظيفي', aliases: ['المسمى الوظيفي', 'الوظيفة', 'المسمى'], width: 20 },
    { key: 'hire_date', label: 'تاريخ التعيين', aliases: ['تاريخ التعيين', 'تاريخ الالتحاق'], width: 16 },
    { key: 'contract_type', label: 'نوع العقد', aliases: ['نوع العقد', 'نوع التعاقد'], width: 14 },
    { key: 'experience_years', label: 'سنين الخبرة', aliases: ['سنين الخبرة', 'سنوات الخبرة', 'الخبرة'], width: 12 },
    { key: 'basic_salary', label: 'الأساسي', aliases: ['الأساسي', 'الراتب الأساسي', 'الاساسي'], width: 12 },
    { key: 'housing_allowance', label: 'بدل سكن', aliases: ['بدل سكن', 'بدل السكن'], width: 12 },
    { key: 'transport_allowance', label: 'بدل مواصلات', aliases: ['بدل مواصلات', 'بدل المواصلات'], width: 14 },
    { key: 'other_allowance', label: 'بدلات أخرى', aliases: ['بدلات أخرى', 'بدلات اخري', 'بدل انتقال'], width: 12 },
    { key: 'insurance_deduction', label: 'خصم التأمينات', aliases: ['خصم التأمينات', 'التأمينات'], width: 14 },
    { key: 'other_deduction', label: 'خصومات أخرى', aliases: ['خصومات أخرى', 'خصومات اخري'], width: 14 },
    { key: 'city', label: 'المدينة', aliases: ['المدينة', 'المدينه'], width: 14 },
    { key: 'address', label: 'العنوان', aliases: ['العنوان'], width: 30 },
    { key: 'notes', label: 'ملاحظات', aliases: ['ملاحظات', 'ملاحظة'], width: 26 },
];
function normHeader(v) {
    return String(v == null ? '' : v)
        .replace(/[\s\u200e\u200f\u00a0]/g, '')
        .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
        .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .toLowerCase();
}
function cellVal(cell) {
    const v = cell && cell.value;
    if (v === null || v === undefined)
        return '';
    if (v instanceof Date)
        return v.toISOString().slice(0, 10);
    if (typeof v === 'object') {
        if (Array.isArray(v.richText))
            return v.richText.map(t => t.text).join('');
        if (v.text !== undefined)
            return v.text;
        if (v.result !== undefined)
            return v.result;
        if (v.hyperlink)
            return v.text || v.hyperlink;
        return '';
    }
    return v;
}
function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) {
            if (c === '"' && text[i + 1] === '"') {
                cell += '"';
                i++;
            }
            else if (c === '"')
                q = false;
            else
                cell += c;
        }
        else if (c === '"')
            q = true;
        else if (c === ',') {
            row.push(cell);
            cell = '';
        }
        else if (c === '\n') {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        }
        else if (c !== '\r')
            cell += c;
    }
    if (cell !== '' || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}
/* ---------- accounts ---------- */
const crypto = require('node:crypto');
function hashPassword(plain) {
    const salt = crypto.randomBytes(16).toString('hex');
    const key = crypto.scryptSync(String(plain), salt, 64).toString('hex');
    return `scrypt$${salt}$${key}`;
}
function verifyPassword(plain, stored) {
    const [scheme, salt, key] = String(stored || '').split('$');
    if (scheme !== 'scrypt' || !salt || !key)
        return false;
    const test = crypto.scryptSync(String(plain), salt, 64);
    const known = Buffer.from(key, 'hex');
    return known.length === test.length && crypto.timingSafeEqual(known, test);
}
/* ---------- attendance helpers -------------------------------------------------
   Everything is judged on the company's wall clock (Cairo by default), never on
   the server's timezone: a check-in at 09:04 in Cairo is 09:04 even if the server
   is running in UTC. */
const COMPANY_TZ = process.env.COMPANY_TZ || 'Africa/Cairo';
function wallNow(tz = COMPANY_TZ) {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date());
    const g = (k) => Number(parts.find((x) => x.type === k).value);
    const hh = g('hour') % 24;
    const date = `${g('year')}-${String(g('month')).padStart(2, '0')}-${String(g('day')).padStart(2, '0')}`;
    return {
        date, minutes: hh * 60 + g('minute'),
        time: `${String(hh).padStart(2, '0')}:${String(g('minute')).padStart(2, '0')}`,
    };
}
function hhmm(v) {
    const m = /^(\d{1,2}):(\d{2})/.exec(str(v));
    if (!m)
        return null;
    const h = Number(m[1]), mi = Number(m[2]);
    if (h > 23 || mi > 59)
        return null;
    return h * 60 + mi;
}
/* A day out of a file: 2026-12-15, 15/12/2026, 15-12-2026, Arabic-Indic digits,
   or the serial number a device export writes. Day first, as Egypt reads dates. */
function isoDay(v) {
    const s = str(v).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).trim();
    if (!s)
        return '';
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m)
        return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
    m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/.exec(s);
    if (m) {
        let y = m[3];
        if (y.length === 2)
            y = (Number(y) > 50 ? '19' : '20') + y;
        const day = Number(m[1]), mon = Number(m[2]);
        if (day >= 1 && day <= 31 && mon >= 1 && mon <= 12) {
            return `${y}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
    }
    if (/^\d+(\.\d+)?$/.test(s)) {
        const dt = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
        if (!Number.isNaN(dt.getTime()))
            return dt.toISOString().slice(0, 10);
    }
    return '';
}
function mmhh(mins) {
    const m = Math.max(0, Math.round(Number(mins) || 0));
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
const DEFAULT_SCHEDULE = { work_start: '09:00', work_end: '17:00', grace_minutes: 0, work_days: '0,1,2,3,4' };
async function workScheduleFor(companyId) {
    let row = await db.get('SELECT * FROM work_schedules WHERE company_id = ?', [Number(companyId)]);
    if (!row) {
        await db.run('INSERT INTO work_schedules (company_id,work_start,work_end,grace_minutes,work_days) VALUES (?,?,?,?,?)', [Number(companyId), DEFAULT_SCHEDULE.work_start, DEFAULT_SCHEDULE.work_end, 0, DEFAULT_SCHEDULE.work_days]);
        row = await db.get('SELECT * FROM work_schedules WHERE company_id = ?', [Number(companyId)]);
    }
    return { ...row, work_start: String(row.work_start).slice(0, 5), work_end: String(row.work_end).slice(0, 5) };
}
function dailyWageOf(emp) {
    const gross = num(emp.basic_salary) + num(emp.housing_allowance) + num(emp.transport_allowance) + num(emp.other_allowance);
    return Math.round((gross / 30) * 100) / 100;
}
async function ruleFor(companyId, trigger, minutes, occurrence) {
    const rules = await db.all('SELECT * FROM deduction_rules WHERE company_id=? AND active = true AND trigger=?', [Number(companyId), trigger]);
    const matches = rules.filter((r) => minutes >= Number(r.min_minutes || 0) &&
        (r.max_minutes === null || minutes <= Number(r.max_minutes)) &&
        occurrence >= Number(r.occurrence_from || 1) &&
        (r.occurrence_to === null || occurrence <= Number(r.occurrence_to)));
    matches.sort((a, b) => (Number(b.min_minutes) - Number(a.min_minutes)) || (Number(b.occurrence_from) - Number(a.occurrence_from)));
    return matches[0] || null;
}
function ruleAmount(rule, emp) {
    if (!rule)
        return 0;
    const amount = num(rule.amount);
    if (rule.amount_type === 'fixed')
        return Math.round(amount * 100) / 100;
    return Math.round(dailyWageOf(emp) * amount * 100) / 100;
}
/* how many times this has already happened to the employee inside the same month */
async function monthHits(employeeId, workDate, column) {
    const r = await db.get(`SELECT COUNT(*)::int AS c FROM attendance
      WHERE employee_id = ? AND date_trunc('month', work_date) = date_trunc('month', ?::date)
        AND ${column === 'absent' ? "status IN ('absent','half_day')" : column + ' > 0'}`, [Number(employeeId), String(workDate)]);
    return Number(r.c) || 0;
}
async function attendanceRow(employeeId, workDate) {
    return db.get('SELECT * FROM attendance WHERE employee_id = ? AND work_date = ?', [Number(employeeId), String(workDate)]);
}
async function employeeOfUser(user) {
    if (!user || !user.employee_id)
        return null;
    return db.get('SELECT * FROM employees WHERE id = ?', [Number(user.employee_id)]);
}
function ruleSnapshot(rules) {
    const list = (Array.isArray(rules) ? rules : [rules]).filter(Boolean).map((r) => ({
        id: r.id, label: r.label, trigger: r.trigger, min_minutes: Number(r.min_minutes || 0),
        max_minutes: r.max_minutes === null || r.max_minutes === undefined ? null : Number(r.max_minutes),
        occurrence_from: Number(r.occurrence_from || 1),
        occurrence_to: r.occurrence_to === null || r.occurrence_to === undefined ? null : Number(r.occurrence_to),
        amount_type: r.amount_type, amount: Number(r.amount || 0),
    }));
    return list;
}
function parseSnapshot(row) {
    if (!row || !row.deduction_rule_json)
        return [];
    try {
        const v = JSON.parse(row.deduction_rule_json);
        return Array.isArray(v) ? v : [v];
    }
    catch {
        return [];
    }
}
function decorateAttendance(row, emp) {
    if (!row)
        return null;
    return {
        ...row,
        check_in: row.check_in_min === null ? '' : mmhh(row.check_in_min),
        check_out: row.check_out_min === null ? '' : mmhh(row.check_out_min),
        late_text: row.late_minutes > 0 ? mmhh(row.late_minutes) : '',
        early_text: row.early_leave_minutes > 0 ? mmhh(row.early_leave_minutes) : '',
        employee_name: emp ? emp.full_name : row.employee_name,
        deduction_rules: parseSnapshot(row),
    };
}
async function audit(user, action, entity, entityId, detail) {
    await db.run('INSERT INTO audit_log (user_id,username,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)', [user ? user.id : null, user ? user.username : '', action, entity || '', entityId || null, detail || '']);
}
async function sessionUser(token) {
    if (!token)
        return null;
    const row = await db.get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > now() AND u.active = true`, [String(token)]);
    return row || null;
}
/* ---------- http ---------- */
const json = (status, body) => ({ status, body });
function csvCell(v) { const s = str(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
async function dispatch({ method, path: p, query, body: reqBody, headers }) {
    const u = { searchParams: new URLSearchParams(query || {}) };
    try {
        /* ---- session + tenant scope -------------------------------------------------
           owner      = Super Admin: every company, may switch company context
           hr_admin   = one company: sees and edits only that company's data
           manager    = one company, no salary figures
           employee   = only their own record
           scope null means "no company filter"; otherwise every query is pinned to it. */
        const bearer = String((headers && (headers.authorization || headers.Authorization)) || '').replace(/^Bearer\s+/i, '');
        const token = bearer || (reqBody && reqBody.token) || u.searchParams.get('token');
        const isPublic = p === '/api/health' || p === '/api/auth/login' || (p === '/api/signup' && method === 'POST');
        const user = isPublic ? null : await sessionUser(token);
        if (!isPublic && !user)
            return json(401, { error: 'مش مسجل دخول', need_login: true });
        const scope = !user || user.role === 'owner' ? null : user.company_id;
        const isOwner = !!user && user.role === 'owner';
        const canSeeSalary = !user || user.role === 'owner' || user.role === 'hr_admin';
        const pinCompany = (v) => (scope !== null ? scope : (v ? Number(v) : null));
        /* trial tenants: after the trial end date the account still reads, but cannot write */
        if (user && !isOwner && scope !== null && method !== 'GET') {
            const trial = await db.get('SELECT trial_ends_at FROM companies WHERE id = ?', [Number(scope)]);
            if (trial && trial.trial_ends_at && new Date(trial.trial_ends_at).getTime() < Date.now())
                return json(403, { error: 'انتهت فترة التجربة المجانية. للاستمرار في الإضافة والتعديل فعّل النسخة الكاملة.', trial_expired: true });
        }
        if (p === '/api/health')
            return json(200, { ok: true, time: new Date().toISOString() });
        /* ---------- auth ---------- */
        if (p === '/api/auth/login' && method === 'POST') {
            const b = reqBody || {};
            const username = str(b.username).trim().toLowerCase();
            const password = str(b.password);
            if (!username || !password)
                return json(422, { error: 'اكتب اسم المستخدم وكلمة السر' });
            const user = await db.get('SELECT * FROM users WHERE lower(username) = ?', [username]);
            if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
                await audit(user || null, 'login_failed', 'user', user ? user.id : null, username);
                return json(401, { error: 'اسم المستخدم أو كلمة السر غلط' });
            }
            const token = crypto.randomBytes(32).toString('hex');
            const days = Math.max(1, Math.min(30, Number(b.remember_days) || 7));
            await db.run('INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?, now() + (? || \' days\')::interval)', [token, user.id, String(days)]);
            await db.run('UPDATE users SET last_login_at = now() WHERE id = ?', [user.id]);
            await audit(user, 'login', 'user', user.id, '');
            return json(200, {
                token,
                user: await withCompanyFlags({ id: user.id, username: user.username, full_name: user.full_name, role: user.role,
                    company_id: user.company_id, employee_id: user.employee_id, lang: user.lang,
                    theme: user.theme, must_change: user.must_change }),
            });
        }
        /* ---------- public sign-up: a company of its own, seeded, on a 14-day trial ---------- */
        if (p === '/api/signup' && method === 'POST') {
            const b = reqBody || {};
            const companyName = str(b.company_name).trim();
            const username = str(b.username).trim().toLowerCase();
            const password = str(b.password);
            const fullName = str(b.full_name).trim() || companyName;
            if (!companyName || !username || !password)
                return json(422, { error: 'اكتب اسم الشركة واسم المستخدم وكلمة السر' });
            if (password.length < 8)
                return json(422, { error: 'كلمة السر يجب أن تكون 8 أحرف على الأقل' });
            if (!/^[a-z0-9._-]{3,32}$/.test(username))
                return json(422, { error: 'اسم المستخدم بحروف إنجليزية وأرقام فقط، من 3 إلى 32 حرفًا' });
            if (await db.get('SELECT id FROM users WHERE lower(username) = ?', [username]))
                return json(422, { error: 'اسم المستخدم مستخدم بالفعل، اختر غيره' });
            if (await db.get('SELECT id FROM companies WHERE name = ?', [companyName]))
                return json(422, { error: 'يوجد حساب بهذا الاسم بالفعل' });

            let created = null;
            let newCid = 0;
            try {
                created = await (async () => {
                    const co = await db.run("INSERT INTO companies (name, code_prefix, trial_ends_at) VALUES (?, ?, now() + interval '14 days')", [companyName, 'NEW']);
                    const cid = Number(co.lastInsertRowid);
                    newCid = cid;
                    const prefix = 'C' + String(cid);
                    await db.run('UPDATE companies SET code_prefix = ? WHERE id = ?', [prefix, cid]);
                    const depNames = ['الإدارة', 'الموارد البشرية', 'المبيعات'];
                    const depIds = [];
                    for (const d of depNames) {
                        const r = await db.run('INSERT INTO departments (company_id, name) VALUES (?, ?)', [cid, d]);
                        depIds.push(Number(r.lastInsertRowid));
                    }
                    for (const [n, days] of [['إجازة سنوية', 21], ['إجازة مرضية', 14], ['إجازة عارضة', 3], ['إجازة بدون أجر', 0]])
                        await db.run('INSERT INTO leave_types (company_id, name, annual_days) VALUES (?, ?, ?)', [cid, n, days]);
                    await db.run('INSERT INTO work_schedules (company_id) VALUES (?)', [cid]);
                    const samples = [
                        { name: 'محمد أحمد سعيد', title: 'مدير مبيعات', salary: 12000, dep: 2 },
                        { name: 'سارة خالد إبراهيم', title: 'أخصائي موارد بشرية', salary: 9000, dep: 1 },
                        { name: 'عمر حسن علي', title: 'موظف مبيعات', salary: 7500, dep: 2 },
                    ];
                    let i = 0;
                    for (const e of samples) {
                        i += 1;
                        const code = prefix + '-' + String(i).padStart(4, '0');
                        const nid = '2990101' + String(cid).padStart(4, '0') + String(i).padStart(2, '0') + '0';
                        await db.run(`INSERT INTO employees (code, company_id, department_id, full_name, national_id, phone, job_title, hire_date, basic_salary, housing_allowance, transport_allowance)
                    VALUES (?,?,?,?,?,?,?, CURRENT_DATE - INTERVAL '400 days', ?, ?, ?)`,
                            [code, cid, depIds[e.dep], e.name, nid, '0100000' + String(1000 + cid * 10 + i), e.title, e.salary, Math.round(e.salary * 0.1), 600]);
                    }
                    const ins = await db.run("INSERT INTO users (username, password_hash, full_name, role, company_id, lang, theme) VALUES (?,?,?,?,?,'ar','theme-clean')",
                        [username, hashPassword(password), fullName, 'hr_admin', cid]);
                    const userId = Number(ins.lastInsertRowid);
                    const tok = crypto.randomBytes(32).toString('hex');
                    await db.run("INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?, now() + interval '7 days')", [tok, userId]);
                    return { cid, token: tok, userId, count: samples.length };
                })();
            }
            catch (err) {
                console.error('signup failed', err && err.message);
                if (newCid) {
                    try {
                        await db.run('DELETE FROM employees WHERE company_id = ?', [newCid]);
                        await db.run('DELETE FROM leave_types WHERE company_id = ?', [newCid]);
                        await db.run('DELETE FROM departments WHERE company_id = ?', [newCid]);
                        await db.run('DELETE FROM work_schedules WHERE company_id = ?', [newCid]);
                        await db.run('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE company_id = ?)', [newCid]);
                        await db.run('DELETE FROM users WHERE company_id = ?', [newCid]);
                        await db.run('DELETE FROM companies WHERE id = ?', [newCid]);
                    }
                    catch (cleanupErr) {
                        console.error('signup cleanup failed', cleanupErr && cleanupErr.message);
                    }
                }
                return json(500, { error: 'تعذر إنشاء الحساب، حاول مرة أخرى' });
            }
            const fresh = await db.get('SELECT * FROM users WHERE id = ?', [created.userId]);
            const token = created.token;
            await audit(fresh, 'signup', 'company', created.cid, companyName);
            const co2 = await db.get('SELECT trial_ends_at FROM companies WHERE id = ?', [created.cid]);
            return json(201, {
                token,
                user: { id: fresh.id, username: fresh.username, full_name: fresh.full_name, role: fresh.role,
                    company_id: fresh.company_id, employee_id: null, lang: fresh.lang, theme: fresh.theme,
                    must_change: false, company_name: companyName, is_demo: false, max_employees: null,
                    employee_count: created.count, trial_ends_at: co2 ? co2.trial_ends_at : null },
            });
        }

        if (p === '/api/auth/me' && method === 'GET') {
            if (!user)
                return json(401, { error: 'سجل الدخول من جديد' });
            return json(200, { user: await withCompanyFlags({ id: user.id, username: user.username, full_name: user.full_name, role: user.role,
                    company_id: user.company_id, employee_id: user.employee_id, lang: user.lang, theme: user.theme,
                    must_change: user.must_change }) });
        }
        if (p === '/api/me/preferences' && (method === 'PUT' || method === 'POST')) {
            const b = reqBody || {};
            const lang = b.lang === 'en' ? 'en' : b.lang === 'ar' ? 'ar' : null;
            const theme = ['theme-clean', 'theme-dark', 'theme-warm'].includes(str(b.theme)) ? str(b.theme) : null;
            if (lang)
                await db.run('UPDATE users SET lang = ? WHERE id = ?', [lang, user.id]);
            if (theme)
                await db.run('UPDATE users SET theme = ? WHERE id = ?', [theme, user.id]);
            await audit(user, 'update', 'user', user.id, 'preferences');
            const fresh = await db.get('SELECT id, username, full_name, role, company_id, employee_id, lang, theme FROM users WHERE id = ?', [user.id]);
            return json(200, { user: fresh });
        }
        if (p === '/api/auth/logout' && method === 'POST') {
            const token = reqBody && reqBody.token;
            if (token)
                await db.run('DELETE FROM sessions WHERE token = ?', [String(token)]);
            return json(200, { ok: true });
        }
        /* companies */
        if (p === '/api/companies' && method === 'GET') {
            const rows = (await db.all(`SELECT c.*, (SELECT COUNT(*) FROM departments d WHERE d.company_id=c.id) AS dept_count,
        (SELECT COUNT(*) FROM employees e WHERE e.company_id=c.id AND e.status<>'archived') AS emp_count FROM companies c
        ${scope === null ? '' : 'WHERE c.id = ' + Number(scope)} ORDER BY c.id`));
            for (const c of rows)
                c.leave_policy = await policyFor(c.id);
            return json(200, { companies: rows });
        }
        if (p === '/api/companies' && method === 'POST') {
            if (!isOwner)
                return json(403, { error: 'إضافة شركة جديدة للمالك بس' });
            const b = reqBody;
            const f = {};
            if (!str(b.name))
                f.name = 'اسم الشركة مطلوب';
            else if ((await db.get('SELECT id FROM companies WHERE name = ?', [str(b.name)])))
                f.name = 'الشركة مسجلة بالفعل';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const prefix = (str(b.code_prefix) || 'EMP').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'EMP';
            const r = (await db.run('INSERT INTO companies (name,name_en,tax_id,crn,address,phone,code_prefix,probation_months) VALUES (?,?,?,?,?,?,?,?)', [str(b.name), str(b.name_en), str(b.tax_id), str(b.crn), str(b.address), str(b.phone), prefix, Math.max(0, Math.min(24, Math.round(num(b.probation_months) || 3)))]));
            const newId = Number(r.lastInsertRowid);
            await seedCompanyDefaults(newId);
            return json(201, { id: newId });
        }
        let cm = /^\/api\/companies\/(\d+)$/.exec(p);
        if (cm && method === 'PUT') {
            const b = reqBody;
            const cur = (await db.get('SELECT * FROM companies WHERE id=?', [Number(cm[1])]));
            if (!cur)
                return json(404, { error: 'الشركة غير موجودة' });
            if (!str(b.name))
                return json(422, { error: 'اسم الشركة مطلوب', fields: { name: 'اسم الشركة مطلوب' } });
            const prefix = (str(b.code_prefix) || cur.code_prefix || 'EMP').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'EMP';
            const prob = b.probation_months === undefined ? cur.probation_months : Math.max(0, Math.min(24, Math.round(num(b.probation_months))));
            (await db.run('UPDATE companies SET name=?,name_en=?,tax_id=?,crn=?,address=?,phone=?,code_prefix=?,probation_months=? WHERE id=?', [str(b.name), str(b.name_en), str(b.tax_id), str(b.crn), str(b.address), str(b.phone), prefix, prob, cur.id]));
            /* only the owner turns a company into a capped demo tenant */
            if (isOwner && (b.is_demo !== undefined || b.max_employees !== undefined)) {
                const demo = b.is_demo === undefined ? !!cur.is_demo : !!b.is_demo;
                const cap = b.max_employees === undefined || b.max_employees === null || b.max_employees === '' ? (demo ? Number(cur.max_employees) || 4 : null) : Math.max(1, Math.round(num(b.max_employees)));
                await db.run('UPDATE companies SET is_demo=?, max_employees=? WHERE id=?', [demo, cap, cur.id]);
            }
            return json(200, { ok: true });
        }
        let lm = /^\/api\/companies\/(\d+)\/leave-policy$/.exec(p);
        if (lm && method === 'PUT') {
            const cid = Number(lm[1]);
            if (!(await db.get('SELECT id FROM companies WHERE id=?', [cid])))
                return json(404, { error: 'الشركة غير موجودة' });
            const b = reqBody;
            const tiers = Array.isArray(b.tiers) ? b.tiers : [];
            if (tiers.length < 2)
                return json(422, { error: 'لازم شريحتين على الأقل', fields: { tiers: 'لازم شريحتين على الأقل' } });
            const clean = tiers.map(t => ({ min_years: num(t.min_years), days: Math.round(num(t.days)) }))
                .sort((a, b2) => a.min_years - b2.min_years);
            const bad = clean.find(t => t.days < 1 || t.days > 60 || t.min_years < 0 || t.min_years > 50);
            if (bad)
                return json(422, { error: 'أيام الإجازة لازم بين ١ و٦٠، وسنين الخبرة بين ٠ و٥٠', fields: { tiers: 'أيام الإجازة لازم بين ١ و٦٠، وسنين الخبرة بين ٠ و٥٠' } });
            if (clean[0].min_years !== 0)
                return json(422, { error: 'أول شريحة لازم تبدأ من ٠ سنة', fields: { tiers: 'أول شريحة لازم تبدأ من ٠ سنة' } });
            for (let i = 1; i < clean.length; i++)
                if (clean[i].min_years === clean[i - 1].min_years)
                    return json(422, { error: 'فيه شريحتين بنفس عدد السنين', fields: { tiers: 'فيه شريحتين بنفس عدد السنين' } });
            (await db.run('DELETE FROM leave_policies WHERE company_id=?', [cid]));
            const ins = 'INSERT INTO leave_policies (company_id,min_years,days) VALUES (?,?,?)';
            for (const t of clean)
                await db.run(ins, [cid, t.min_years, t.days]);
            return json(200, { leave_policy: await policyFor(cid) });
        }
        /* departments */
        if (p === '/api/departments' && method === 'GET') {
            const cid = u.searchParams.get('company_id');
            const dcid = pinCompany(cid);
            const rows = dcid
                ? (await db.all(`SELECT d.*, (SELECT COUNT(*) FROM employees e WHERE e.department_id=d.id AND e.status<>'archived') AS emp_count FROM departments d WHERE d.company_id=? ORDER BY d.name`, [dcid]))
                : (await db.all(`SELECT d.*, c.name AS company_name, (SELECT COUNT(*) FROM employees e WHERE e.department_id=d.id AND e.status<>'archived') AS emp_count FROM departments d JOIN companies c ON c.id=d.company_id ORDER BY c.id, d.name`));
            return json(200, { departments: rows });
        }
        let dm = /^\/api\/departments\/(\d+)$/.exec(p);
        if (dm && (method === 'PUT' || method === 'POST')) {
            if (!(isOwner || (user && ['hr_admin', 'manager'].includes(user.role))))
                return json(403, { error: 'الصلاحية دي للإدارة بس' });
            const id = Number(dm[1]);
            const cur = await db.get('SELECT * FROM departments WHERE id = ?', [id]);
            if (!cur || (scope !== null && cur.company_id !== scope))
                return json(404, { error: 'القسم غير موجود' });
            const b = { ...cur, ...(reqBody || {}) };
            const f = {};
            if (!str(b.name))
                f.name = 'اسم القسم مطلوب';
            else if (await db.get('SELECT id FROM departments WHERE company_id=? AND name=? AND id<>?', [cur.company_id, str(b.name), id]))
                f.name = 'القسم موجود بالفعل في الشركة دي';
            if (Object.keys(f).length)
                return json(422, { error: 'فيه بيانات محتاجة تصحيح', fields: f });
            await db.run('UPDATE departments SET name=?, name_en=?, manager=? WHERE id=?', [str(b.name), str(b.name_en), str(b.manager), id]);
            await audit(user, 'update', 'department', id, str(b.name));
            return json(200, { department: await db.get('SELECT * FROM departments WHERE id = ?', [id]) });
        }
        if (p === '/api/departments' && method === 'POST') {
            const b = scope !== null ? { ...reqBody, company_id: scope } : reqBody;
            const f = {};
            const co = (await db.get('SELECT id FROM companies WHERE id = ?', [Number(b.company_id)]));
            if (!co)
                f.company_id = 'اختر الشركة';
            if (!str(b.name))
                f.name = 'اسم القسم مطلوب';
            else if (co && (await db.get('SELECT id FROM departments WHERE company_id=? AND name=?', [co.id, str(b.name)])))
                f.name = 'القسم موجود بالفعل في الشركة دي';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const r = (await db.run('INSERT INTO departments (company_id,name,name_en,manager) VALUES (?,?,?,?)', [co.id, str(b.name), str(b.name_en), str(b.manager)]));
            return json(201, { id: Number(r.lastInsertRowid) });
        }
        /* stats */
        if (p === '/api/stats') {
            if (user && user.role === 'employee')
                return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
            const s = scope === null
                ? (await db.get(`SELECT
            (SELECT COUNT(*) FROM employees WHERE status='active' AND hire_date <= CURRENT_DATE) AS active_count,
            (SELECT COUNT(*) FROM employees WHERE status='active' AND hire_date > CURRENT_DATE) AS not_started_count,
            (SELECT COUNT(*) FROM employees WHERE status='leave') AS leave_count,
            (SELECT COUNT(*) FROM employees WHERE status='archived') AS archived_count,
            (SELECT COUNT(*) FROM employees) AS total_count,
            (SELECT COUNT(*) FROM companies) AS companies,
            (SELECT COUNT(*) FROM departments) AS departments,
            (SELECT COALESCE(SUM(basic_salary+housing_allowance+transport_allowance+other_allowance-insurance_deduction-other_deduction),0) FROM employees WHERE status<>'archived') AS payroll_net`))
                : (await db.get(`SELECT
            (SELECT COUNT(*) FROM employees WHERE company_id = ? AND status='active' AND hire_date <= CURRENT_DATE) AS active_count,
            (SELECT COUNT(*) FROM employees WHERE company_id = ? AND status='active' AND hire_date > CURRENT_DATE) AS not_started_count,
            (SELECT COUNT(*) FROM employees WHERE company_id = ? AND status='archived') AS archived_count,
            (SELECT COUNT(*) FROM employees WHERE company_id = ? AND status='leave') AS leave_count,
            (SELECT COUNT(*) FROM employees WHERE company_id = ?) AS total_count,
            (SELECT COUNT(*) FROM companies WHERE id = ?) AS companies,
            (SELECT COUNT(*) FROM departments WHERE company_id = ?) AS departments,
            (SELECT COALESCE(SUM(basic_salary+housing_allowance+transport_allowance+other_allowance-insurance_deduction-other_deduction),0) FROM employees WHERE company_id = ? AND status<>'archived') AS payroll_net`, [scope, scope, scope, scope, scope, scope, scope, scope]));
            return json(200, s);
        }
        /* ---------- Excel / CSV import ---------- */
        /* ---------- Excel import specs: one per screen ---------- */
        const TRIGGER_BY_LABEL = { 'تأخير': 'lateness', 'انصراف مبكر': 'early_leave', 'غياب': 'absence', 'غياب بدون إذن': 'absence', 'نصف يوم': 'half_day', 'بدون انصراف': 'missing_checkout' };
        const AMOUNT_BY_LABEL = { 'نسبة من اليوم': 'day_fraction', 'مبلغ ثابت': 'fixed' };
        const SOURCE_BY_LABEL = { 'شرائح': 'tiers', 'شرائح الخبرة': 'tiers', 'أيام ثابتة': 'fixed' };
        const IMPORT_SPECS = {
            companies: {
                sheet: 'الشركات',
                headers: [
                    { key: 'name', label: 'اسم الشركة', width: 28, req: true },
                    { key: 'name_en', label: 'اسم الشركة بالإنجليزي', width: 26 },
                    { key: 'tax_id', label: 'البطاقة الضريبية', width: 18 },
                    { key: 'crn', label: 'السجل التجاري', width: 16 },
                    { key: 'address', label: 'العنوان', width: 32 },
                    { key: 'phone', label: 'التليفون', width: 16 },
                    { key: 'code_prefix', label: 'بادئة الكود', width: 12 },
                    { key: 'probation_months', label: 'شهور التجربة', width: 14 },
                ],
                example: { name: 'شركة النور للتجارة', name_en: 'Al Nour Trading', tax_id: '512-000-111', crn: '103999', address: '١٢ شارع قصر النيل، القاهرة', phone: '0225740000', code_prefix: 'AN', probation_months: 3 },
                async validate(p) {
                    const name = str(p.name);
                    const errors = [];
                    if (!name)
                        errors.push('اسم الشركة مطلوب');
                    else if (await db.get('SELECT id FROM companies WHERE name = ?', [name]))
                        errors.push('الشركة مسجلة بالفعل');
                    return { name, errors };
                },
                async insert(p) {
                    const r = await db.run('INSERT INTO companies (name,name_en,tax_id,crn,address,phone,code_prefix,probation_months) VALUES (?,?,?,?,?,?,?,?)', [str(p.name), str(p.name_en), str(p.tax_id), str(p.crn), str(p.address), str(p.phone), str(p.code_prefix) || 'EMP', num(p.probation_months) || 3]);
                    await seedCompanyDefaults(Number(r.lastInsertRowid));
                },
            },
            departments: {
                sheet: 'الأقسام',
                headers: [
                    { key: 'company', label: 'الشركة', width: 28, req: true },
                    { key: 'name', label: 'اسم القسم', width: 24, req: true },
                    { key: 'name_en', label: 'اسم القسم بالإنجليزي', width: 24 },
                    { key: 'manager', label: 'المدير', width: 22 },
                ],
                example: { company: 'سبيس إير للسياحة والسفر', name: 'خدمة العملاء', name_en: 'Customer service', manager: 'منى إبراهيم' },
                async validate(p) {
                    const errors = [];
                    const co = (await db.all('SELECT id, name FROM companies')).find(c => normHeader(c.name) === normHeader(str(p.company)));
                    if (!str(p.company))
                        errors.push('اسم الشركة مطلوب');
                    else if (!co)
                        errors.push(`الشركة "${str(p.company)}" غير مسجلة — أضفها من شاشة الشركات`);
                    if (!str(p.name))
                        errors.push('اسم القسم مطلوب');
                    if (co && str(p.name) && (await db.get('SELECT id FROM departments WHERE company_id=? AND name=?', [co.id, str(p.name)])))
                        errors.push('القسم موجود بالفعل في هذه الشركة');
                    if (co)
                        p.company_id = co.id;
                    return { name: str(p.name), errors };
                },
                async insert(p) {
                    await db.run('INSERT INTO departments (company_id,name,name_en,manager) VALUES (?,?,?,?)', [Number(p.company_id), str(p.name), str(p.name_en), str(p.manager)]);
                },
            },
            'leave-types': {
                sheet: 'أنواع الإجازات',
                headers: [
                    { key: 'company', label: 'الشركة', width: 28, req: true },
                    { key: 'name', label: 'اسم الإجازة', width: 22, req: true },
                    { key: 'name_en', label: 'اسم الإجازة بالإنجليزي', width: 22 },
                    { key: 'days_source', label: 'طريقة الرصيد', width: 16 },
                    { key: 'annual_days', label: 'أيام في السنة', width: 14 },
                    { key: 'paid', label: 'مدفوعة', width: 10 },
                ],
                example: { company: 'سبيس إير للسياحة والسفر', name: 'إجازة أمومة', name_en: 'Maternity leave', days_source: 'أيام ثابتة', annual_days: 90, paid: 'نعم' },
                async validate(p) {
                    const errors = [];
                    const co = (await db.all('SELECT id, name FROM companies')).find(c => normHeader(c.name) === normHeader(str(p.company)));
                    if (!str(p.company))
                        errors.push('اسم الشركة مطلوب');
                    else if (!co)
                        errors.push(`الشركة "${str(p.company)}" غير مسجلة — أضفها من شاشة الشركات`);
                    if (!str(p.name))
                        errors.push('اسم الإجازة مطلوب');
                    if (co && str(p.name) && (await db.get('SELECT id FROM leave_types WHERE company_id=? AND name=?', [co.id, str(p.name)])))
                        errors.push('نوع الإجازة موجود بالفعل في هذه الشركة');
                    if (co)
                        p.company_id = co.id;
                    return { name: str(p.name), errors };
                },
                async insert(p) {
                    const src = SOURCE_BY_LABEL[str(p.days_source)] || 'fixed';
                    const paid = !/^(لا|غير مدفوعة|no|false|0)$/i.test(str(p.paid));
                    await db.run('INSERT INTO leave_types (company_id,name,name_en,days_source,annual_days,paid) VALUES (?,?,?,?,?,?)', [Number(p.company_id), str(p.name), str(p.name_en), src, num(p.annual_days), paid]);
                },
            },
            'deduction-rules': {
                sheet: 'قواعد الخصم',
                headers: [
                    { key: 'company', label: 'الشركة', width: 28, req: true },
                    { key: 'trigger', label: 'الحالة', width: 18, req: true },
                    { key: 'min_minutes', label: 'من دقيقة', width: 12 },
                    { key: 'max_minutes', label: 'إلى دقيقة', width: 12 },
                    { key: 'occurrence_from', label: 'من مرة', width: 10 },
                    { key: 'occurrence_to', label: 'إلى مرة', width: 10 },
                    { key: 'amount_type', label: 'طريقة الخصم', width: 16 },
                    { key: 'amount', label: 'المبلغ', width: 10 },
                    { key: 'label', label: 'اسم القاعدة', width: 22 },
                ],
                example: { company: 'سبيس إير للسياحة والسفر', trigger: 'تأخير', min_minutes: 1, max_minutes: 15, occurrence_from: 1, occurrence_to: 1, amount_type: 'نسبة من اليوم', amount: 0.25, label: '' },
                async validate(p) {
                    const errors = [];
                    const co = (await db.all('SELECT id, name FROM companies')).find(c => normHeader(c.name) === normHeader(str(p.company)));
                    if (!str(p.company))
                        errors.push('اسم الشركة مطلوب');
                    else if (!co)
                        errors.push(`الشركة "${str(p.company)}" غير مسجلة — أضفها من شاشة الشركات`);
                    if (!TRIGGER_BY_LABEL[str(p.trigger)])
                        errors.push('الحالة غير معروفة (تأخير، انصراف مبكر، غياب، نصف يوم)');
                    if (co)
                        p.company_id = co.id;
                    return { name: `${str(p.trigger)} ${str(p.min_minutes)}`, errors };
                },
                async insert(p) {
                    const trigger = TRIGGER_BY_LABEL[str(p.trigger)];
                    const amountType = AMOUNT_BY_LABEL[str(p.amount_type)] || 'day_fraction';
                    const max = str(p.max_minutes) === '' ? null : num(p.max_minutes);
                    const to = str(p.occurrence_to) === '' ? null : num(p.occurrence_to);
                    await db.run('INSERT INTO deduction_rules (company_id,label,trigger,min_minutes,max_minutes,occurrence_from,occurrence_to,amount_type,amount) VALUES (?,?,?,?,?,?,?,?,?)', [Number(p.company_id), str(p.label), trigger, num(p.min_minutes), max, num(p.occurrence_from) || 1, to, amountType, num(p.amount)]);
                },
            },
        };
        if (p === '/api/import/template' && method === 'GET') {
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet('الموظفين', { views: [{ rightToLeft: true }] });
            ws.columns = IMPORT_HEADERS.map(h => ({ header: h.label, key: h.key, width: h.width || 20 }));
            ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B2B45' } };
            ws.getRow(1).height = 24;
            ws.addRow({
                full_name: 'محمد علي حسن', full_name_en: 'Mohamed Ali', national_id: '29501011234567',
                phone: '01001234567', email: 'mohamed@company.com', company: 'سبيس إير للسياحة والسفر',
                department: 'الحجوزات', job_title: 'موظف حجوزات', hire_date: '2026-12-01', contract_type: 'دائم',
                experience_years: 3, basic_salary: 9000, housing_allowance: 1000, transport_allowance: 600,
                other_allowance: 0, insurance_deduction: 1000, other_deduction: 0, city: 'القاهرة',
                address: '١٢ شارع طلعت حرب', notes: 'صف مثال - امسحه قبل الرفع',
            });
            const buf = await wb.xlsx.writeBuffer();
            return { status: 200, raw: Buffer.from(buf), headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="employees-template.xlsx"' } };
        }
        /* generic import: one endpoint and one template per screen */
        let tm = /^\/api\/import\/template\/([a-z-]+)$/.exec(p);
        if (tm && method === 'GET') {
            if (tm[1] === 'attendance') {
                const wb = new ExcelJS.Workbook();
                const ws = wb.addWorksheet('الحضور والانصراف', { views: [{ rightToLeft: true }] });
                ws.columns = [
                    { header: 'كود الموظف', key: 'code', width: 16 },
                    { header: 'الاسم', key: 'name', width: 28 },
                    { header: 'التاريخ', key: 'date', width: 14 },
                    { header: 'وقت الحضور', key: 'in', width: 14 },
                    { header: 'وقت الانصراف', key: 'out', width: 14 },
                    { header: 'ملاحظة', key: 'note', width: 24 },
                ];
                ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
                ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B2B45' } };
                ws.getRow(1).height = 24;
                const buf = await wb.xlsx.writeBuffer();
                return { status: 200, raw: Buffer.from(buf), headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="attendance-template.xlsx"' } };
            }
            const spec = IMPORT_SPECS[tm[1]];
            if (!spec)
                return json(404, { error: 'not found' });
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet(spec.sheet, { views: [{ rightToLeft: true }] });
            ws.columns = spec.headers.map(h => ({ header: h.label, key: h.key, width: h.width || 20 }));
            ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B2B45' } };
            ws.getRow(1).height = 24;
            ws.addRow(spec.example);
            const buf = await wb.xlsx.writeBuffer();
            return { status: 200, raw: Buffer.from(buf), headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${tm[1]}-template.xlsx"` } };
        }
        /* ---------- attendance import: fingerprint export or a filled template ---------- */
        if (p === '/api/import/attendance' && method === 'POST') {
            if (!(isOwner || (user && ['hr_admin', 'manager'].includes(user.role))))
                return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
            const data = str((reqBody && reqBody.data) || '');
            if (!data)
                return json(422, { error: 'الملف فارغ' });
            const filename = str((reqBody && reqBody.filename) || 'upload.xlsx');
            const buf = Buffer.from(data, 'base64');
            let matrix = [];
            try {
                if (/\.csv$/i.test(filename))
                    matrix = parseCsv(buf.toString('utf8').replace(/^\ufeff/, ''));
                else {
                    const wb = new ExcelJS.Workbook();
                    await wb.xlsx.load(buf);
                    const ws = wb.worksheets[0];
                    ws.eachRow({ includeEmpty: false }, row => {
                        const vals = [];
                        for (let i = 1; i <= 12; i++)
                            vals.push(cellVal(row.getCell(i)));
                        matrix.push(vals);
                    });
                }
            }
            catch (e) {
                return json(422, { error: 'تعذر قراءة الملف. تأكد من أنه Excel (.xlsx) أو CSV.' });
            }
            if (!matrix.length)
                return json(422, { error: 'الملف فارغ' });
            const headers = matrix[0].map(x => str(x));
            const norm = headers.map(x => normHeader(x));
            const ALIAS = {
                code: ['كود الموظف', 'الكود', 'كود', 'الرقم الوظيفي', 'كود البصمة', 'رقم الموظف', 'employee code', 'emp code', 'code', 'id', 'no', 'employee id', 'ac no', 'ac-no', 'acno'],
                name: ['الاسم', 'اسم الموظف', 'name', 'employee name', 'full name'],
                date: ['التاريخ', 'date', 'اليوم', 'day'],
                in: ['وقت الحضور', 'الحضور', 'دخول', 'بصمة دخول', 'وقت الدخول', 'time in', 'in', 'check in', 'checkin', 'clock in', 'sign in'],
                out: ['وقت الانصراف', 'الانصراف', 'خروج', 'بصمة خروج', 'وقت الخروج', 'time out', 'out', 'check out', 'checkout', 'clock out', 'sign out'],
                time: ['الوقت', 'وقت البصمة', 'time', 'punch', 'punch time', 'clock'],
                type: ['نوع البصمة', 'النوع', 'نوع الحركة', 'type', 'direction', 'in/out', 'status'],
                note: ['ملاحظة', 'ملاحظات', 'note', 'notes', 'remark'],
            };
            const auto = {};
            Object.keys(ALIAS).forEach(k => {
                const at = norm.findIndex(x => ALIAS[k].some(al => normHeader(al) === x));
                if (at >= 0)
                    auto[k] = at;
            });
            const given = (reqBody && reqBody.mapping) || null;
            const map = { ...auto, ...(given || {}) };
            const hasPerson = map.code !== undefined || map.name !== undefined;
            const hasTime = map.in !== undefined || map.time !== undefined;
            if (!hasPerson || !hasTime || map.date === undefined) {
                return json(200, {
                    needs_mapping: true, headers, detected: auto, rows: [],
                    fields: [
                        { key: 'code', label: 'كود الموظف' }, { key: 'name', label: 'اسم الموظف' },
                        { key: 'date', label: 'التاريخ' }, { key: 'in', label: 'وقت الحضور' },
                        { key: 'out', label: 'وقت الانصراف' }, { key: 'time', label: 'الوقت (بصمة مفردة)' },
                        { key: 'type', label: 'نوع البصمة (دخول/خروج)' },
                    ],
                });
            }
            const emps = await db.all('SELECT id, code, company_id, full_name, basic_salary, housing_allowance, transport_allowance, other_allowance, insurance_deduction, other_deduction FROM employees');
            const byCode = new Map(emps.map(e => [normHeader(e.code).replace(/-/g, ''), e]));
            const byName = new Map(emps.map(e => [normHeader(e.full_name), e]));
            const seen = new Map();
            const rows = [];
            const cell = (line, k) => (map[k] === undefined ? '' : str(line[map[k]]));
            for (let r = 1; r < matrix.length; r++) {
                const line = matrix[r];
                if (!line || line.every(v => str(v) === ''))
                    continue;
                const code = cell(line, 'code'), name = cell(line, 'name');
                const dayRaw = cell(line, 'date');
                const emp = byCode.get(normHeader(code).replace(/-/g, '')) || byName.get(normHeader(name)) || null;
                const errors = [];
                if (!emp)
                    errors.push(code ? `كود غير معروف: ${code}` : `اسم غير معروف: ${name}`);
                if (emp && scope !== null && emp.company_id !== scope)
                    errors.push('الموظف تابع لشركة أخرى');
                const day = isoDay(dayRaw);
                if (!day)
                    errors.push(`تاريخ غير صحيح: ${dayRaw}`);
                else if (day > wallNow().date)
                    errors.push('تاريخ في المستقبل');
                let inMin = null, outMin = null;
                if (map.time !== undefined && cell(line, 'time')) {
                    const t = hhmm(cell(line, 'time'));
                    const kind = normHeader(cell(line, 'type'));
                    if (t === null)
                        errors.push(`وقت غير صحيح: ${cell(line, 'time')}`);
                    else if (kind.includes('خروج') || kind === normHeader('out'))
                        outMin = t;
                    else
                        inMin = t;
                }
                else {
                    inMin = cell(line, 'in') ? hhmm(cell(line, 'in')) : null;
                    outMin = cell(line, 'out') ? hhmm(cell(line, 'out')) : null;
                    if (cell(line, 'in') && inMin === null)
                        errors.push(`وقت حضور غير صحيح: ${cell(line, 'in')}`);
                    if (cell(line, 'out') && outMin === null)
                        errors.push(`وقت انصراف غير صحيح: ${cell(line, 'out')}`);
                }
                if (inMin === null && outMin === null)
                    errors.push('لا يوجد وقت في الصف');
                if (inMin !== null && outMin !== null && outMin <= inMin)
                    errors.push('وقت الانصراف قبل الحضور');
                let warn = '';
                if (emp && day) {
                    const key = `${emp.id}|${day}`;
                    if (seen.has(key))
                        errors.push('بصمة مكررة لنفس الموظف ونفس اليوم في الملف');
                    seen.set(key, true);
                    const prev = await attendanceRow(emp.id, day);
                    if (prev && prev.check_in_min !== null) {
                        if (prev.check_in_min === inMin)
                            errors.push('مسجلة بالفعل بنفس الوقت');
                        else
                            warn = 'سيتم تحديث اليوم المسجل';
                    }
                }
                rows.push({ row: r + 1, name: emp ? emp.full_name : (name || code || '—'), code: emp ? emp.code : code, day, in: inMin === null ? '' : mmhh(inMin), out: outMin === null ? '' : mmhh(outMin), ok: errors.length === 0, errors, warn });
            }
            const okRows = rows.filter(x => x.ok);
            if (!reqBody || reqBody.dry_run !== false) {
                return json(200, { total: rows.length, ok_count: okRows.length, error_count: rows.length - okRows.length, detected: auto, headers, rows });
            }
            const closedMonths = [];
            for (const x of okRows) {
                const empRow = byCode.get(normHeader(x.code).replace(/-/g, '')) || byName.get(normHeader(x.name));
                const c = empRow ? await monthIsClosed(empRow.company_id, x.day) : null;
                if (c)
                    closedMonths.push(c.month);
            }
            const monthsClosed = [...new Set(closedMonths)];
            if (monthsClosed.length) {
                return json(409, { error: `الشهر ${monthsClosed.join('، ')} مقفل، ولا يمكن إضافة بصمات إليه. افتحه من شاشة قفل الشهر أولًا.` });
            }
            let inserted = 0;
            for (const x of okRows) {
                const emp = byCode.get(normHeader(x.code).replace(/-/g, '')) || byName.get(normHeader(x.name));
                if (!emp) {
                    x.errors.push('تعذر إيجاد الموظف');
                    continue;
                }
                try {
                    await applyAttendance(emp, x.day, hhmm(x.in), x.out ? hhmm(x.out) : null, 'استيراد من ملف البصمة', user);
                    inserted++;
                }
                catch (e) {
                    x.errors.push('تعذر حفظ الصف: ' + String((e && e.message) || e));
                }
            }
            await audit(user, 'import', 'attendance', null, `${inserted}/${rows.length}`);
            return json(200, { inserted, skipped: rows.length - inserted, total: rows.length });
        }
        let gm = /^\/api\/import\/(companies|departments|leave-types|deduction-rules)$/.exec(p);
        if (gm && method === 'POST') {
            const entity = gm[1];
            const spec = IMPORT_SPECS[entity];
            const data = str((reqBody && reqBody.data) || '');
            if (!data)
                return json(422, { error: 'الملف فارغ' });
            const filename = str((reqBody && reqBody.filename) || 'upload.xlsx');
            const buf = Buffer.from(data, 'base64');
            let matrix = [];
            try {
                if (/\.csv$/i.test(filename)) {
                    matrix = parseCsv(buf.toString('utf8').replace(/^\ufeff/, ''));
                }
                else {
                    const wb = new ExcelJS.Workbook();
                    await wb.xlsx.load(buf);
                    const ws = wb.worksheets[0];
                    ws.eachRow({ includeEmpty: false }, row => {
                        const vals = [];
                        for (let i = 1; i <= spec.headers.length + 2; i++)
                            vals.push(cellVal(row.getCell(i)));
                        matrix.push(vals);
                    });
                }
            }
            catch (e) {
                return json(422, { error: 'تعذر قراءة الملف. تأكد من أنه Excel (.xlsx) أو CSV.' });
            }
            if (!matrix.length)
                return json(422, { error: 'الملف فارغ' });
            const headerRow = matrix[0].map(normHeader);
            const idx = {};
            spec.headers.forEach(h => {
                const at = headerRow.findIndex(cell => normHeader(h.label) === cell || (h.aliases || []).some(al => normHeader(al) === cell));
                if (at >= 0)
                    idx[h.key] = at;
            });
            const missing = spec.headers.filter(h => h.req && idx[h.key] === undefined).map(h => h.label);
            if (missing.length)
                return json(422, { error: 'الملف لا يحتوي على الأعمدة التالية: ' + missing.join('، ') + ' — نزّل القالب واستخدمه.' });
            const rows = [];
            for (let r = 1; r < matrix.length; r++) {
                const line = matrix[r];
                if (!line || line.every(v => str(v) === ''))
                    continue;
                const payload = {};
                spec.headers.forEach(h => { if (idx[h.key] !== undefined)
                    payload[h.key] = str(line[idx[h.key]]); });
                const res = await spec.validate(payload);
                rows.push({ row: r + 1, name: res.name, ok: res.errors.length === 0, errors: res.errors, payload });
            }
            const okRows = rows.filter(x => x.ok);
            if (!reqBody || reqBody.dry_run !== false) {
                return json(200, {
                    total: rows.length, ok_count: okRows.length, error_count: rows.length - okRows.length,
                    rows: rows.map(x => ({ row: x.row, name: x.name, ok: x.ok, errors: x.errors })),
                });
            }
            let inserted = 0;
            for (const x of okRows) {
                try {
                    await spec.insert(x.payload);
                    inserted++;
                }
                catch (e) {
                    x.errors.push('تعذر حفظ الصف: ' + String((e && e.message) || e));
                }
            }
            await audit(user, 'import', entity, null, `${inserted}/${rows.length}`);
            return json(200, { inserted, skipped: rows.length - inserted, total: rows.length });
        }
        if (p === '/api/import/employees' && method === 'POST') {
            const body = reqBody;
            const filename = str(body.filename || 'upload.xlsx');
            const data = str(body.data || '');
            if (!data)
                return json(422, { error: 'الملف فاضي' });
            const buf = Buffer.from(data, 'base64');
            let matrix = [];
            try {
                if (/\.csv$/i.test(filename)) {
                    const text = buf.toString('utf8').replace(/^\ufeff/, '');
                    matrix = parseCsv(text);
                }
                else {
                    const wb = new ExcelJS.Workbook();
                    await wb.xlsx.load(buf);
                    const ws = wb.worksheets[0];
                    ws.eachRow({ includeEmpty: false }, row => {
                        const vals = [];
                        for (let i = 1; i <= IMPORT_HEADERS.length + 3; i++)
                            vals.push(cellVal(row.getCell(i)));
                        matrix.push(vals);
                    });
                }
            }
            catch (e) {
                return json(422, { error: 'تعذر قراءة الملف. تأكد من أنه Excel (.xlsx) أو CSV.' });
            }
            if (!matrix.length)
                return json(422, { error: 'الملف فاضي' });
            const headerRow = matrix[0].map(normHeader);
            const idx = {};
            IMPORT_HEADERS.forEach(h => {
                const at = headerRow.findIndex(cell => h.aliases.some(a => normHeader(a) === cell));
                if (at >= 0)
                    idx[h.key] = at;
            });
            const missing = ['full_name', 'national_id', 'phone', 'company', 'department', 'job_title', 'hire_date', 'basic_salary'].filter(k => idx[k] === undefined);
            if (missing.length) {
                return json(422, { error: 'الملف مش فيه الأعمدة دي: ' + missing.map(k => IMPORT_HEADERS.find(h => h.key === k).label).join('، ') + ' — نزّل القالب واستخدمه.' });
            }
            const companies = (await db.all('SELECT id, name FROM companies'));
            const depts = (await db.all('SELECT id, company_id, name FROM departments'));
            const seenNid = new Set();
            const rows = [];
            for (let r = 1; r < matrix.length; r++) {
                const line = matrix[r];
                if (!line || line.every(v => str(v) === ''))
                    continue;
                const get = k => (idx[k] === undefined ? '' : str(cellVal({ value: line[idx[k]] })));
                const payload = {};
                IMPORT_HEADERS.forEach(h => { if (idx[h.key] !== undefined)
                    payload[h.key] = line[idx[h.key]]; });
                const coName = str(payload.company), dpName = str(payload.department);
                const co = companies.find(c => normHeader(c.name) === normHeader(coName));
                const dp = co ? depts.find(d => d.company_id === co.id && normHeader(d.name) === normHeader(dpName)) : null;
                if (co)
                    payload.company_id = co.id;
                if (dp)
                    payload.department_id = dp.id;
                if (!co)
                    payload.company_id = -1;
                if (co && !dp)
                    payload.department_id = -1;
                const fields = await validateEmployee(payload);
                const errors = Object.values(fields);
                if (!co)
                    errors.unshift(`الشركة "${coName}" مش مسجلة — ضيفها من الشركات والأقسام`);
                if (co && !dp)
                    errors.unshift(`القسم "${dpName}" مش موجود في ${co.name}`);
                const nid = str(payload.national_id);
                if (nid && seenNid.has(nid))
                    errors.push('الرقم القومي مكرر في نفس الملف');
                if (nid)
                    seenNid.add(nid);
                rows.push({
                    row: r + 1,
                    full_name: str(payload.full_name),
                    company: coName, department: dpName,
                    ok: errors.length === 0,
                    errors,
                    payload,
                });
            }
            const okRows = rows.filter(r => r.ok);
            const capIds = [...new Set(okRows.map(r => r.payload.company_id).filter(Boolean))];
            for (const cid of capIds) {
                const cap = await demoCapReached(cid);
                if (cap) {
                    const left = Math.max(0, Number(cap.company.max_employees) - cap.count);
                    return json(422, { error: `هذه نسخة تجريبية بحد أقصى ${cap.company.max_employees} موظفين، والمتاح ${left} فقط. قلّل عدد الصفوف، أو استخدم النسخة الكاملة بلا حد.` });
                }
            }
            if (body.dry_run !== false) {
                return json(200, {
                    total: rows.length, ok_count: okRows.length, error_count: rows.length - okRows.length,
                    rows: rows.map(r => ({ row: r.row, full_name: r.full_name, company: r.company, department: r.department, ok: r.ok, errors: r.errors })),
                });
            }
            const ins = `INSERT INTO employees
        (code,company_id,department_id,full_name,full_name_en,national_id,gender,birth_date,marital_status,nationality,phone,email,address,city,job_title,hire_date,contract_type,status,basic_salary,housing_allowance,transport_allowance,other_allowance,insurance_deduction,other_deduction,bank_account,notes,experience_years,leave_days_override,job_title_en)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
            let inserted = 0;
            for (const r of okRows) {
                const b = r.payload;
                const bd = birthFromNationalId(str(b.national_id));
                try {
                    (await db.run(ins, [await nextCode(Number(b.company_id)), Number(b.company_id), Number(b.department_id), str(b.full_name), str(b.full_name_en), str(b.national_id), str(b.gender) || bd.gender, str(b.birth_date) || bd.birth_date, str(b.marital_status), str(b.nationality) || 'مصري', str(b.phone).replace(/[\s-]/g, ''), str(b.email), str(b.address), str(b.city), str(b.job_title), str(b.hire_date), str(b.contract_type) || 'دائم', 'active', num(b.basic_salary), num(b.housing_allowance), num(b.transport_allowance), num(b.other_allowance), num(b.insurance_deduction), num(b.other_deduction), str(b.bank_account), str(b.notes), num(b.experience_years), null, str(b.job_title_en)]));
                    inserted++;
                }
                catch (e) {
                    r.errors.push('تعذر حفظ الصف: ' + String(e.message));
                }
            }
            return json(200, { inserted, skipped: rows.length - inserted, total: rows.length });
        }
        /* ---------- deduction rules ---------- */
        if (p === '/api/deduction-rules' && method === 'GET') {
            const cid = u.searchParams.get('company_id');
            const rows = (await db.all('SELECT * FROM deduction_rules WHERE company_id=? AND active = true ORDER BY trigger, min_minutes, occurrence_from', [pinCompany(cid)]));
            return json(200, { deduction_rules: rows });
        }
        if (p === '/api/deduction-rules' && method === 'POST') {
            const b = scope !== null ? { ...reqBody, company_id: scope } : reqBody;
            const f = {};
            const co = (await db.get('SELECT id FROM companies WHERE id=?', [Number(b.company_id)]));
            if (!co)
                f.company_id = 'اختر الشركة';
            if (!TRIGGERS.includes(str(b.trigger)))
                f.trigger = 'اختر نوع الحالة';
            if (num(b.amount) < 0)
                f.amount = 'قيمة الخصم لا تكون بالسالب';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const r = (await db.run('INSERT INTO deduction_rules (company_id,label,trigger,min_minutes,max_minutes,occurrence_from,occurrence_to,amount_type,amount) VALUES (?,?,?,?,?,?,?,?,?)', [co.id, str(b.label), str(b.trigger), Math.max(0, Math.round(num(b.min_minutes))), b.max_minutes === null || b.max_minutes === '' || b.max_minutes === undefined ? null : Math.round(num(b.max_minutes)), Math.max(1, Math.round(num(b.occurrence_from) || 1)), b.occurrence_to === null || b.occurrence_to === '' || b.occurrence_to === undefined ? null : Math.round(num(b.occurrence_to)), str(b.amount_type) === 'fixed' ? 'fixed' : 'day_fraction', num(b.amount)]));
            return json(201, { id: Number(r.lastInsertRowid) });
        }
        let dr = /^\/api\/deduction-rules\/(\d+)$/.exec(p);
        if (dr && method === 'PUT') {
            const id = Number(dr[1]);
            const cur = (await db.get('SELECT * FROM deduction_rules WHERE id=?', [id]));
            if (!cur)
                return json(404, { error: 'القاعدة غير موجودة' });
            const b = { ...cur, ...(reqBody) };
            const f = {};
            if (!TRIGGERS.includes(str(b.trigger)))
                f.trigger = 'اختر نوع الحالة';
            if (num(b.amount) < 0)
                f.amount = 'قيمة الخصم لا تكون بالسالب';
            const from = Math.max(1, Math.round(num(b.occurrence_from) || 1));
            const to = (b.occurrence_to === null || b.occurrence_to === '' || b.occurrence_to === undefined) ? null : Math.round(num(b.occurrence_to));
            if (to !== null && to < from)
                f.occurrence_to = 'نهاية التكرار قبل بدايته';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات محتاجة تصحيح', fields: f });
            (await db.run('UPDATE deduction_rules SET label=?, trigger=?, min_minutes=?, max_minutes=?, occurrence_from=?, occurrence_to=?, amount_type=?, amount=? WHERE id=?', [str(b.label), str(b.trigger), Math.max(0, Math.round(num(b.min_minutes))), (b.max_minutes === null || b.max_minutes === '' || b.max_minutes === undefined) ? null : Math.round(num(b.max_minutes)), from, to, str(b.amount_type) === 'fixed' ? 'fixed' : 'day_fraction', num(b.amount), id]));
            return json(200, { ok: true });
        }
        if (dr && method === 'DELETE') {
            (await db.run('UPDATE deduction_rules SET active = false WHERE id=?', [Number(dr[1])]));
            return json(200, { ok: true });
        }
        if (p === '/api/deduction-rules/preview' && method === 'POST') {
            const b = reqBody;
            const cid = scope !== null ? scope : Number(b.company_id);
            const trigger = str(b.trigger) || 'lateness';
            const minutes = Math.round(num(b.min_minutes));
            const occurrence = Math.max(1, Math.round(num(b.occurrence) || 1));
            const rules = (await db.all('SELECT * FROM deduction_rules WHERE company_id=? AND active = true AND trigger=?', [cid, trigger]));
            const matches = rules.filter(r => minutes >= Number(r.min_minutes || 0) &&
                (r.max_minutes === null || minutes <= Number(r.max_minutes)) &&
                occurrence >= Number(r.occurrence_from || 1) &&
                (r.occurrence_to === null || occurrence <= Number(r.occurrence_to)));
            matches.sort((a, b2) => (Number(b2.min_minutes) - Number(a.min_minutes)) || (Number(b2.occurrence_from) - Number(a.occurrence_from)));
            const rule = matches[0] || null;
            let deduction = 0, daily = null;
            if (rule) {
                deduction = rule.amount_type === 'fixed' ? num(rule.amount) : null;
                if (b.employee_id) {
                    const e = (await db.get('SELECT * FROM employees WHERE id=?', [Number(b.employee_id)]));
                    if (e) {
                        const gross = num(e.basic_salary) + num(e.housing_allowance) + num(e.transport_allowance) + num(e.other_allowance);
                        daily = Math.round((gross / 30) * 100) / 100;
                        if (rule.amount_type !== 'fixed')
                            deduction = Math.round(daily * num(rule.amount) * 100) / 100;
                    }
                }
            }
            return json(200, { rule, deduction, daily_wage: daily, matched: matches.length });
        }
        /* ---------- leave types ---------- */
        if (p === '/api/leave-types' && method === 'GET') {
            const cid = u.searchParams.get('company_id');
            const lcid = pinCompany(cid);
            const rows = lcid
                ? (await db.all('SELECT * FROM leave_types WHERE company_id=? AND active = true ORDER BY id', [lcid]))
                : (await db.all('SELECT * FROM leave_types WHERE active = true ORDER BY company_id, id'));
            return json(200, { leave_types: rows });
        }
        if (p === '/api/leave-types' && method === 'POST') {
            const b = scope !== null ? { ...reqBody, company_id: scope } : reqBody;
            const f = {};
            const co = (await db.get('SELECT id FROM companies WHERE id=?', [Number(b.company_id)]));
            if (!co)
                f.company_id = 'اختر الشركة';
            if (!str(b.name))
                f.name = 'اسم الإجازة مطلوب';
            else if (co && (await db.get('SELECT id FROM leave_types WHERE company_id=? AND active = true AND name=?', [co.id, str(b.name)])))
                f.name = 'فيه نوع إجازة بنفس الاسم';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const r = (await db.run('INSERT INTO leave_types (company_id,name,name_en,days_source,annual_days,paid) VALUES (?,?,?,?,?,?)', [co.id, str(b.name), str(b.name_en), str(b.days_source) === 'tiers' ? 'tiers' : 'fixed', num(b.annual_days), !(b.paid === false || b.paid === 0)]));
            return json(201, { id: Number(r.lastInsertRowid) });
        }
        let lt = /^\/api\/leave-types\/(\d+)$/.exec(p);
        if (lt && method === 'PUT') {
            const id = Number(lt[1]);
            const cur = (await db.get('SELECT * FROM leave_types WHERE id=?', [id]));
            if (!cur)
                return json(404, { error: 'نوع الإجازة غير موجود' });
            const b = { ...cur, ...(reqBody) };
            const f = {};
            if (!str(b.name))
                f.name = 'اسم الإجازة مطلوب';
            else if ((await db.get('SELECT id FROM leave_types WHERE company_id=? AND active = true AND name=? AND id<>?', [cur.company_id, str(b.name), id])))
                f.name = 'فيه نوع إجازة بنفس الاسم';
            if (num(b.annual_days) < 0 || num(b.annual_days) > 366)
                f.annual_days = 'عدد الأيام لازم بين ٠ و٣٦٦';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات محتاجة تصحيح', fields: f });
            (await db.run('UPDATE leave_types SET name=?, name_en=?, days_source=?, annual_days=?, paid=? WHERE id=?', [str(b.name), str(b.name_en), str(b.days_source) === 'tiers' ? 'tiers' : 'fixed', num(b.annual_days), !!Number(b.paid), id]));
            return json(200, { ok: true });
        }
        if (lt && method === 'DELETE') {
            const id = Number(lt[1]);
            const used = (await db.get("SELECT COUNT(*) AS c FROM leave_requests WHERE type_id=?", [id])).c;
            if (used)
                return json(422, { error: `مش ممكن تحذف النوع ده، عليه ${used} إجازة مسجلة. غيّر اسمه بدل الحذف.` });
            (await db.run('UPDATE leave_types SET active = false WHERE id=?', [id]));
            return json(200, { ok: true });
        }
        /* ---------- audit trail ---------- */
        if (p === '/api/audit' && method === 'GET') {
            if (!user || (user.role !== 'owner' && user.role !== 'hr_admin'))
                return json(403, { error: 'الصلاحية دي للإدارة بس' });
            const limit = Math.min(500, Math.max(1, Number(u.searchParams.get('limit') || 100)));
            const rows = scope === null
                ? (await db.all('SELECT id, ts, username, action, entity, entity_id, detail FROM audit_log ORDER BY id DESC LIMIT ?', [limit]))
                : (await db.all(`SELECT a.id, a.ts, a.username, a.action, a.entity, a.entity_id, a.detail FROM audit_log a
            JOIN users u ON u.id = a.user_id WHERE u.company_id = ? ORDER BY a.id DESC LIMIT ?`, [scope, limit]));
            return json(200, { audit: rows });
        }
        /* ---------- users and permissions ---------- */
        if (p.startsWith('/api/users') && !(isOwner || (user && user.role === 'hr_admin')))
            return json(403, { error: 'الصلاحية دي للإدارة بس' });
        if (p === '/api/users' && method === 'GET') {
            const rows = scope === null
                ? (await db.all(`SELECT u.id, u.username, u.full_name, u.role, u.company_id, u.employee_id, u.active, u.lang, u.theme,
            u.last_login_at, c.name AS company_name FROM users u LEFT JOIN companies c ON c.id = u.company_id ORDER BY u.role, u.username`))
                : (await db.all(`SELECT u.id, u.username, u.full_name, u.role, u.company_id, u.employee_id, u.active, u.lang, u.theme,
            u.last_login_at, c.name AS company_name FROM users u LEFT JOIN companies c ON c.id = u.company_id
            WHERE u.company_id = ? ORDER BY u.role, u.username`, [scope]));
            return json(200, { users: rows });
        }
        if (p === '/api/users' && method === 'POST') {
            const b = reqBody || {};
            const f = {};
            const username = str(b.username).trim().toLowerCase();
            const password = str(b.password);
            const role = str(b.role) || 'employee';
            if (!/^[a-z0-9._-]{3,32}$/.test(username))
                f.username = 'اسم المستخدم ٣ حروف على الأقل وبالإنجليزي';
            else if ((await db.get('SELECT id FROM users WHERE lower(username) = ?', [username])))
                f.username = 'اسم المستخدم مستخدم بالفعل';
            if (password.length < 8)
                f.password = 'كلمة السر ٨ حروف على الأقل';
            if (!['hr_admin', 'manager', 'employee'].includes(role))
                f.role = 'الصلاحية غير معروفة';
            const companyId = scope !== null ? scope : (b.company_id ? Number(b.company_id) : null);
            if (!companyId)
                f.company_id = 'اختر الشركة';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const r = (await db.run('INSERT INTO users (username,password_hash,full_name,role,company_id,employee_id,lang,theme,must_change) VALUES (?,?,?,?,?,?,?,?,?)', [username, hashPassword(password), str(b.full_name), role, companyId, b.employee_id ? Number(b.employee_id) : null, str(b.lang) || 'ar', str(b.theme) || 'theme-clean', true]));
            await audit(user, 'create', 'user', Number(r.lastInsertRowid), `${username} (${role})`);
            return json(201, { id: Number(r.lastInsertRowid) });
        }
        let um = /^\/api\/users\/(\d+)$/.exec(p);
        if (um && (method === 'PUT' || method === 'DELETE')) {
            const id = Number(um[1]);
            const target = (await db.get('SELECT * FROM users WHERE id = ?', [id]));
            if (!target || (scope !== null && target.company_id !== scope))
                return json(404, { error: 'المستخدم غير موجود' });
            if (target.role === 'owner' && !isOwner)
                return json(403, { error: 'مش مسموح تعدل حساب المالك' });
            if (method === 'DELETE') {
                await db.run('UPDATE users SET active = false WHERE id = ?', [id]);
                await db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
                await audit(user, 'deactivate', 'user', id, target.username);
                return json(200, { ok: true });
            }
            const b = reqBody || {};
            if (b.password) {
                if (str(b.password).length < 8)
                    return json(422, { error: 'كلمة السر ٨ حروف على الأقل', fields: { password: 'قصيرة' } });
                await db.run('UPDATE users SET password_hash = ?, must_change = true WHERE id = ?', [hashPassword(str(b.password)), id]);
                await db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
            }
            if (b.role && ['hr_admin', 'manager', 'employee'].includes(str(b.role)) && target.role !== 'owner') {
                await db.run('UPDATE users SET role = ? WHERE id = ?', [str(b.role), id]);
            }
            if (b.full_name !== undefined)
                await db.run('UPDATE users SET full_name = ? WHERE id = ?', [str(b.full_name), id]);
            if (b.active !== undefined)
                await db.run('UPDATE users SET active = ? WHERE id = ?', [!!b.active, id]);
            if (b.lang)
                await db.run('UPDATE users SET lang = ? WHERE id = ?', [str(b.lang) === 'en' ? 'en' : 'ar', id]);
            if (b.theme)
                await db.run('UPDATE users SET theme = ? WHERE id = ?', [str(b.theme), id]);
            await audit(user, 'update', 'user', id, target.username);
            return json(200, { ok: true });
        }
        /* ---------- leave requests ---------- */
        if (p === '/api/leave-requests' && method === 'POST') {
            const b = reqBody;
            const f = {};
            const empId = intOr(b.employee_id), typeId = intOr(b.type_id);
            if (!empId)
                f.employee_id = 'اختر الموظف';
            if (!typeId)
                f.type_id = 'اختر نوع الإجازة';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const emp = (await db.get('SELECT * FROM employees WHERE id=?', [empId]));
            if (!emp || (scope !== null && emp.company_id !== scope))
                return json(404, { error: 'الموظف غير موجود' });
            const type = (await db.get('SELECT * FROM leave_types WHERE id=? AND active = true', [typeId]));
            if (!type)
                f.type_id = 'اختر نوع الإجازة';
            else if (type.company_id !== emp.company_id)
                f.type_id = 'نوع الإجازة مش تابع لشركة الموظف';
            const from = str(b.from_date), to = str(b.to_date);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(from))
                f.from_date = 'تاريخ البداية مطلوب';
            if (!/^\d{4}-\d{2}-\d{2}$/.test(to))
                f.to_date = 'تاريخ النهاية مطلوب';
            if (!f.from_date && !f.to_date && to < from)
                f.to_date = 'تاريخ النهاية قبل البداية';
            let days = num(b.days);
            if (!days && !f.from_date && !f.to_date)
                days = Math.round(((new Date(to) - new Date(from)) / 86400000) + 1);
            if (!days || days <= 0)
                f.days = 'عدد الأيام لازم يكون أكبر من صفر';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const overlap = (await db.get(`SELECT from_date, to_date FROM leave_requests WHERE employee_id=? AND status='approved'
        AND NOT (to_date < ? OR from_date > ?)`, [emp.id, from, to]));
            if (overlap)
                return json(422, { error: `فيه إجازة مسجلة في نفس الفترة (${overlap.from_date} → ${overlap.to_date})`, fields: { from_date: 'متعارضة مع إجازة تانية' } });
            const bal = (await leaveBalances(emp)).find(x => x.type_id === type.id);
            if (bal && bal.limited && days > bal.remaining) {
                return json(422, { error: `الرصيد المتبقي في "${type.name}" ${bal.remaining} يوم بس`, fields: { days: `أكبر من الرصيد (${bal.remaining} يوم)` } });
            }
            const r = (await db.run('INSERT INTO leave_requests (employee_id,type_id,from_date,to_date,days,status,note) VALUES (?,?,?,?,?,?,?)', [emp.id, type.id, from, to, days, str(b.status) || 'approved', str(b.note)]));
            const row = (await db.get('SELECT * FROM leave_requests WHERE id=?', [Number(r.lastInsertRowid)]));
            return json(201, { leave_request: row, leave_balances: await leaveBalances(emp) });
        }
        if (p === '/api/leave-requests' && method === 'GET') {
            const eid = (user && user.role === 'employee') ? String(user.employee_id) : u.searchParams.get('employee_id');
            const rows = eid
                ? (await db.all(`SELECT lr.*, lt.name AS type_name, lt.name_en AS type_name_en FROM leave_requests lr JOIN leave_types lt ON lt.id=lr.type_id
            WHERE lr.employee_id=? ORDER BY lr.from_date DESC`, [Number(eid)]))
                : (await db.all(`SELECT lr.*, lt.name AS type_name, lt.name_en AS type_name_en, e.full_name FROM leave_requests lr JOIN leave_types lt ON lt.id=lr.type_id
            JOIN employees e ON e.id=lr.employee_id ORDER BY lr.from_date DESC`));
            return json(200, { leave_requests: rows });
        }
        let lr = /^\/api\/leave-requests\/(\d+)$/.exec(p);
        if (lr && method === 'DELETE') {
            (await db.run("UPDATE leave_requests SET status='canceled' WHERE id=?", [Number(lr[1])]));
            return json(200, { ok: true });
        }
        /* ---------- month-end close and the payroll export ---------- */
        async function payrollRun(companyId, month, { withBank = false } = {}) {
            const rows = await db.all(`SELECT e.*, c.name AS company_name, d.name AS department_name FROM employees e
        JOIN companies c ON c.id=e.company_id LEFT JOIN departments d ON d.id=e.department_id
        WHERE e.company_id=? AND e.status <> 'archived' ORDER BY e.code`, [Number(companyId)]);
            const att = await db.all(`SELECT employee_id, COALESCE(SUM(deduction_amount),0) AS ded, COALESCE(SUM(late_minutes),0) AS late,
        COUNT(*) FILTER (WHERE status='absent') AS absent_days
        FROM attendance WHERE company_id=? AND to_char(work_date,'YYYY-MM')=? GROUP BY employee_id`, [Number(companyId), month]);
            const byEmp = new Map(att.map(a => [a.employee_id, a]));
            const out = rows.map(e => {
                const gross = num(e.basic_salary) + num(e.housing_allowance) + num(e.transport_allowance) + num(e.other_allowance);
                const fixed = num(e.insurance_deduction) + num(e.other_deduction);
                const a = byEmp.get(e.id) || { ded: 0, late: 0, absent_days: 0 };
                const net = Math.round((gross - fixed - num(a.ded)) * 100) / 100;
                const row = {
                    employee_id: e.id, code: e.code, full_name: e.full_name, department: e.department_name || '',
                    basic: num(e.basic_salary), allowances: num(e.housing_allowance) + num(e.transport_allowance) + num(e.other_allowance),
                    gross, insurance: num(e.insurance_deduction), other_deduction: num(e.other_deduction),
                    attendance_deduction: num(a.ded), late_minutes: num(a.late), absent_days: num(a.absent_days),
                    net, bank_name: e.bank_name || '', bank_last4: (e.iban || e.bank_account || '').replace(/\s/g, '').slice(-4),
                };
                if (withBank) {
                    row.iban = e.iban || '';
                    row.bank_account = e.bank_account || '';
                }
                return row;
            });
            const totals = out.reduce((t, r) => ({
                gross: Math.round((t.gross + r.gross) * 100) / 100,
                deductions: Math.round((t.deductions + r.insurance + r.other_deduction + r.attendance_deduction) * 100) / 100,
                net: Math.round((t.net + r.net) * 100) / 100,
            }), { gross: 0, deductions: 0, net: 0 });
            const closed = await monthIsClosed(companyId, month + '-01');
            return { month, company_id: Number(companyId), rows: out, totals, closed: closed ? { at: closed.closed_at, by: closed.closed_by } : null, count: out.length };
        }
        if (p === '/api/payroll' && method === 'GET') {
            if (!(isOwner || (user && ['hr_admin'].includes(user.role))))
                return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
            const cid = pinCompany(u.searchParams.get('company_id'));
            const month = str(u.searchParams.get('month')) || wallNow().date.slice(0, 7);
            if (!cid)
                return json(422, { error: 'اختر الشركة' });
            return json(200, await payrollRun(cid, month));
        }
        if (p === '/api/payroll/export' && method === 'POST') {
            if (!(isOwner || (user && ['hr_admin'].includes(user.role))))
                return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
            const b = reqBody || {};
            const cid = pinCompany(b.company_id);
            const month = str(b.month) || wallNow().date.slice(0, 7);
            if (!cid)
                return json(422, { error: 'اختر الشركة' });
            const run = await payrollRun(cid, month, { withBank: true });
            const co = await db.get('SELECT name FROM companies WHERE id=?', [Number(cid)]);
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet('المرتبات', { views: [{ rightToLeft: true }] });
            ws.columns = [
                { header: 'اسم الموظف', key: 'name', width: 30 },
                { header: 'الكود', key: 'code', width: 12 },
                { header: 'القسم', key: 'department', width: 20 },
                { header: 'البنك', key: 'bank', width: 20 },
                { header: 'الحساب البنكي', key: 'iban', width: 28 },
                { header: 'الأساسي', key: 'basic', width: 12 },
                { header: 'البدلات', key: 'allowances', width: 12 },
                { header: 'الإجمالي', key: 'gross', width: 12 },
                { header: 'التأمينات', key: 'insurance', width: 12 },
                { header: 'خصومات أخرى', key: 'other', width: 12 },
                { header: 'خصومات الحضور', key: 'att', width: 14 },
                { header: 'الصافي', key: 'net', width: 14 },
            ];
            ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B2B45' } };
            run.rows.forEach(r => ws.addRow({
                name: r.full_name, code: r.code, department: r.department, bank: r.bank_name,
                iban: r.iban || r.bank_account, basic: r.basic, allowances: r.allowances, gross: r.gross,
                insurance: r.insurance, other: r.other_deduction, att: r.attendance_deduction, net: r.net,
            }));
            const totalRow = ws.addRow({ name: 'الإجمالي', gross: run.totals.gross, net: run.totals.net });
            totalRow.font = { bold: true };
            const detail = wb.addWorksheet('تفاصيل الخصومات', { views: [{ rightToLeft: true }] });
            detail.columns = [
                { header: 'اسم الموظف', key: 'name', width: 30 },
                { header: 'التاريخ', key: 'day', width: 14 },
                { header: 'دقائق التأخير', key: 'late', width: 14 },
                { header: 'القاعدة المطبقة', key: 'note', width: 34 },
                { header: 'المبلغ', key: 'amount', width: 12 },
            ];
            detail.getRow(1).font = { bold: true };
            const lines = await db.all(`SELECT a.work_date, a.late_minutes, a.deduction_amount, a.deduction_note, e.full_name
        FROM attendance a JOIN employees e ON e.id=a.employee_id
        WHERE a.company_id=? AND to_char(a.work_date,'YYYY-MM')=? AND a.deduction_amount > 0
        ORDER BY e.code, a.work_date`, [Number(cid), month]);
            lines.forEach(l => detail.addRow({ name: l.full_name, day: String(l.work_date).slice(0, 10), late: l.late_minutes, note: l.deduction_note || 'خصم حضور', amount: num(l.deduction_amount) }));
            const buf = await wb.xlsx.writeBuffer();
            await audit(user, 'export', 'payroll', null, `${co.name} ${month}`);
            return json(200, { filename: `payroll-${month}.xlsx`, data: Buffer.from(buf).toString('base64'), count: run.count });
        }
        if (p === '/api/payroll/close' && method === 'POST') {
            if (!isOwner)
                return json(403, { error: 'قفل الشهر من صلاحية مالك النظام' });
            const b = reqBody || {};
            const cid = pinCompany(b.company_id);
            const month = str(b.month);
            if (!cid || !/^\d{4}-\d{2}$/.test(month))
                return json(422, { error: 'اختر الشركة والشهر' });
            const run = await payrollRun(cid, month);
            await db.run(`INSERT INTO payroll_closes (company_id,month,closed_by,total_net,employee_count) VALUES (?,?,?,?,?)
        ON CONFLICT (company_id, month) DO UPDATE SET closed_at=now(), closed_by=EXCLUDED.closed_by,
        total_net=EXCLUDED.total_net, employee_count=EXCLUDED.employee_count`, [Number(cid), month, user.full_name || user.username, run.totals.net, run.count]);
            await audit(user, 'close_month', 'payroll', null, `${month} ${run.totals.net}`);
            return json(201, { ok: true, month, total_net: run.totals.net, employee_count: run.count });
        }
        if (p === '/api/payroll/reopen' && method === 'POST') {
            if (!isOwner)
                return json(403, { error: 'فتح الشهر من صلاحية مالك النظام' });
            const b = reqBody || {};
            const cid = pinCompany(b.company_id);
            const month = str(b.month);
            await db.run('DELETE FROM payroll_closes WHERE company_id=? AND month=?', [Number(cid), month]);
            await audit(user, 'reopen_month', 'payroll', null, month);
            return json(200, { ok: true });
        }
        /* ---------- employee self-service: one call fills the portal ---------- */
        if (p === '/api/me/portal' && method === 'GET') {
            if (!user)
                return json(401, { error: 'سجّل الدخول أولًا' });
            const empId = user.employee_id || intOr(u.searchParams.get('employee_id'));
            if (!empId)
                return json(404, { error: 'هذا الحساب غير مرتبط بموظف' });
            const row = await db.get(SELECT_EMP + ' WHERE e.id = ?', [Number(empId)]);
            if (!row)
                return json(404, { error: 'الموظف غير موجود' });
            const emp = await withDerived(row);
            emp.leave_balances = await leaveBalances(row);
            const leaves = await db.all(`SELECT lr.*, lt.name AS type_name, lt.name_en AS type_name_en FROM leave_requests lr
        JOIN leave_types lt ON lt.id=lr.type_id WHERE lr.employee_id=? ORDER BY lr.from_date DESC`, [row.id]);
            const tickets = await db.all(`SELECT t.*, (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id=t.id) AS messages,
        (SELECT MAX(created_at) FROM ticket_messages m WHERE m.ticket_id=t.id) AS last_message_at
        FROM tickets t WHERE t.employee_id=? ORDER BY t.updated_at DESC`, [row.id]);
            const types = await db.all('SELECT id, name, name_en FROM leave_types WHERE company_id=? AND active = true ORDER BY id', [row.company_id]);
            return json(200, { employee: emp, leave_balances: emp.leave_balances, leave_requests: leaves, leave_types: types, tickets });
        }
        /* ---------- tickets to HR or IT ---------- */
        const ticketScope = (alias = 't') => {
            const where = [], args = [];
            if (user && user.role === 'employee') {
                where.push(`${alias}.employee_id = ?`);
                args.push(Number(user.employee_id));
            }
            else if (scope !== null) {
                where.push(`${alias}.company_id = ?`);
                args.push(scope);
            }
            if (user && user.role === 'it')
                where.push(`${alias}.target = 'it'`);
            if (user && (user.role === 'hr_admin' || user.role === 'manager'))
                where.push(`${alias}.target = 'hr'`);
            return { where, args };
        };
        if (p === '/api/tickets' && method === 'GET') {
            const sc = ticketScope('t');
            const st = str(u.searchParams.get('status')), tg = str(u.searchParams.get('target'));
            if (st) {
                sc.where.push('t.status = ?');
                sc.args.push(st);
            }
            if (tg && user.role !== 'employee') {
                sc.where.push('t.target = ?');
                sc.args.push(tg);
            }
            const rows = await db.all(`SELECT t.*, e.full_name, e.code, d.name AS department,
        (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id=t.id) AS messages,
        (SELECT MAX(created_at) FROM ticket_messages m WHERE m.ticket_id=t.id) AS last_message_at
        FROM tickets t JOIN employees e ON e.id=t.employee_id LEFT JOIN departments d ON d.id=e.department_id
        ${sc.where.length ? 'WHERE ' + sc.where.join(' AND ') : ''} ORDER BY t.updated_at DESC`, sc.args);
            return json(200, { tickets: rows });
        }
        if (p === '/api/tickets' && method === 'POST') {
            if (!user)
                return json(401, { error: 'سجّل الدخول أولًا' });
            const b = reqBody || {};
            const f = {};
            const target = str(b.target) === 'it' ? 'it' : 'hr';
            const subject = str(b.subject);
            const body = str(b.body);
            if (!subject)
                f.subject = 'عنوان الطلب مطلوب';
            if (!body)
                f.body = 'اكتب تفاصيل الطلب';
            const empId = user.role === 'employee' ? user.employee_id : intOr(b.employee_id);
            if (!empId)
                f.employee_id = 'اختر الموظف';
            const emp = empId ? await db.get('SELECT * FROM employees WHERE id=?', [Number(empId)]) : null;
            if (!emp)
                f.employee_id = 'الموظف غير موجود';
            if (Object.keys(f).length)
                return json(422, { error: 'بيانات ناقصة', fields: f });
            const r = await db.run(`INSERT INTO tickets (company_id,employee_id,target,subject,category,priority,status) VALUES (?,?,?,?,?,?,'open')`, [emp.company_id, emp.id, target, subject, str(b.category), ['low', 'normal', 'high'].includes(str(b.priority)) ? str(b.priority) : 'normal']);
            const id = Number(r.lastInsertRowid);
            await db.run('INSERT INTO ticket_messages (ticket_id,user_id,author_name,author_role,body) VALUES (?,?,?,?,?)', [id, user.id, user.full_name || user.username, user.role, body]);
            await audit(user, 'create', 'ticket', id, subject);
            return json(201, { id, ticket: await db.get('SELECT * FROM tickets WHERE id=?', [id]) });
        }
        let tk = /^\/api\/tickets\/(\d+)$/.exec(p);
        if (tk) {
            const id = Number(tk[1]);
            const ticket = await db.get('SELECT t.*, e.full_name, e.code FROM tickets t JOIN employees e ON e.id=t.employee_id WHERE t.id=?', [id]);
            const sc = ticketScope('t');
            const allowed = ticket && (await db.get(`SELECT t.id FROM tickets t WHERE ${sc.where.length ? sc.where.join(' AND ') + ' AND ' : ''} t.id=?`, [...sc.args, id]));
            if (!ticket || !allowed)
                return json(404, { error: 'الطلب غير موجود' });
            if (method === 'GET') {
                const messages = await db.all('SELECT * FROM ticket_messages WHERE ticket_id=? ORDER BY created_at, id', [id]);
                return json(200, { ticket, messages });
            }
            if (method === 'POST') {
                const body = str((reqBody || {}).body);
                if (!body)
                    return json(422, { error: 'اكتب نص الرسالة', fields: { body: 'اكتب نص الرسالة' } });
                await db.run('INSERT INTO ticket_messages (ticket_id,user_id,author_name,author_role,body) VALUES (?,?,?,?,?)', [id, user.id, user.full_name || user.username, user.role, body]);
                const staffReply = ['owner', 'hr_admin', 'it', 'manager'].includes(user.role);
                await db.run(`UPDATE tickets SET updated_at=now()${staffReply && ticket.status === 'open' ? ", status='in_progress'" : ''}${staffReply ? ', assigned_user_id=COALESCE(assigned_user_id, ?)' : ''} WHERE id=?`, staffReply ? [user.id, id] : [id]);
                await audit(user, 'comment', 'ticket', id, body.slice(0, 60));
                return json(201, { ok: true });
            }
            if (method === 'PUT') {
                if (!['owner', 'hr_admin', 'it', 'manager'].includes(user.role))
                    return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
                const b = reqBody || {};
                const status = ['open', 'in_progress', 'resolved', 'closed'].includes(str(b.status)) ? str(b.status) : ticket.status;
                await db.run('UPDATE tickets SET status=?, priority=?, updated_at=now() WHERE id=?', [status, ['low', 'normal', 'high'].includes(str(b.priority)) ? str(b.priority) : ticket.priority, id]);
                await audit(user, 'update', 'ticket', id, status);
                return json(200, { ok: true, status });
            }
        }
        /* employees */
        if (p === '/api/employees' && method === 'GET') {
            if (user && user.role === 'employee') {
                const mine = await Promise.all((await db.all(SELECT_EMP + ' WHERE e.id = ?', [Number(user.employee_id)])).map(withDerived));
                /* the list never carries money for an employee; their own portal does */
                for (const row of mine)
                    for (const k of ['basic_salary', 'housing_allowance', 'transport_allowance', 'other_allowance', 'insurance_deduction', 'other_deduction', 'gross', 'deductions', 'net', 'bank_account'])
                        delete row[k];
                return json(200, { employees: mine });
            }
            const q = str(u.searchParams.get('q'));
            const cid = u.searchParams.get('company_id');
            const did = u.searchParams.get('department_id');
            const st = u.searchParams.get('status');
            let sql = SELECT_EMP + ' WHERE 1=1';
            const args = [];
            if (q) {
                sql += ' AND (e.full_name LIKE ? OR e.code LIKE ? OR e.job_title LIKE ? OR e.phone LIKE ? OR e.national_id LIKE ?)';
                const like = `%${q}%`;
                args.push(like, like, like, like, like);
            }
            const effCompany = pinCompany(cid);
            if (effCompany) {
                sql += ' AND e.company_id = ?';
                args.push(effCompany);
            }
            if (did) {
                sql += ' AND e.department_id = ?';
                args.push(Number(did));
            }
            if (st) {
                sql += ' AND e.status = ?';
                args.push(st);
            }
            else {
                sql += " AND e.status <> 'archived'";
            }
            if (user && user.role === 'employee') {
                sql += ' AND e.id = ?';
                args.push(user.employee_id || 0);
            }
            sql += " ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'leave' THEN 1 ELSE 2 END, e.full_name";
            const rows = await Promise.all((await db.all(sql, [...args])).map(withDerived));
            if (!canSeeSalary)
                for (const e of rows)
                    for (const k of ['basic_salary', 'housing_allowance', 'transport_allowance', 'other_allowance', 'insurance_deduction', 'other_deduction', 'gross', 'deductions', 'net', 'bank_account'])
                        delete e[k];
            return json(200, { employees: rows, count: rows.length });
        }
        if (p === '/api/employees' && method === 'POST') {
            const b = scope !== null ? { ...reqBody, company_id: scope } : reqBody;
            const cap = await demoCapReached(b.company_id);
            if (cap)
                return json(422, { error: cap.message, fields: { company_id: cap.message } });
            const f = await validateEmployee(b);
            if (Object.keys(f).length)
                return json(422, { error: 'فيه بيانات محتاجة تصحيح', fields: f });
            const nid = str(b.national_id);
            const bd = birthFromNationalId(nid);
            const code = await nextCode(Number(b.company_id));
            const r = (await db.run(`INSERT INTO employees
        (code,company_id,department_id,full_name,full_name_en,national_id,gender,birth_date,marital_status,nationality,phone,email,address,city,job_title,hire_date,contract_type,status,basic_salary,housing_allowance,transport_allowance,other_allowance,insurance_deduction,other_deduction,bank_account,notes,experience_years,leave_days_override,job_title_en)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [code, Number(b.company_id), Number(b.department_id), str(b.full_name), str(b.full_name_en), nid, str(b.gender) || bd.gender, str(b.birth_date) || bd.birth_date, str(b.marital_status), str(b.nationality) || 'مصري', str(b.phone).replace(/[\s-]/g, ''), str(b.email), str(b.address), str(b.city), str(b.job_title), str(b.hire_date), str(b.contract_type) || 'دائم', str(b.status) || 'active', num(b.basic_salary), num(b.housing_allowance), num(b.transport_allowance), num(b.other_allowance), num(b.insurance_deduction), num(b.other_deduction), str(b.bank_account), str(b.notes), num(b.experience_years), str(b.leave_days_override) === '' ? null : num(b.leave_days_override), str(b.job_title_en)]));
            if (str(b.bank_name) || str(b.iban)) {
                await db.run('UPDATE employees SET bank_name=?, iban=? WHERE id=?', [str(b.bank_name), str(b.iban), Number(r.lastInsertRowid)]);
            }
            const row = (await db.get(SELECT_EMP + ' WHERE e.id = ?', [Number(r.lastInsertRowid)]));
            await audit(user, 'create', 'employee', row.id, row.full_name);
            return json(201, { employee: await withDerived(row) });
        }
        let m = /^\/api\/employees\/(\d+)$/.exec(p);
        if (m && method === 'GET') {
            const row = (await db.get(SELECT_EMP + ' WHERE e.id = ?', [Number(m[1])]));
            if (!row || (scope !== null && row.company_id !== scope))
                return json(404, { error: 'الموظف غير موجود' });
            if (user && user.role === 'employee' && user.employee_id !== row.id)
                return json(403, { error: 'مش مسموح تشوف بيانات موظف تاني' });
            const emp = await withDerived(row);
            emp.leave_balances = await leaveBalances(row);
            if (!canSeeSalary)
                for (const k of ['basic_salary', 'housing_allowance', 'transport_allowance', 'other_allowance', 'insurance_deduction', 'other_deduction', 'gross', 'deductions', 'net', 'bank_account'])
                    delete emp[k];
            return json(200, { employee: emp });
        }
        if (m && method === 'PUT') {
            const id = Number(m[1]);
            const cur = (await db.get('SELECT * FROM employees WHERE id = ?', [id]));
            if (!cur || (scope !== null && cur.company_id !== scope))
                return json(404, { error: 'الموظف غير موجود' });
            const b = { ...cur, ...(reqBody), company_id: scope !== null ? scope : cur.company_id };
            const f = await validateEmployee(b, id);
            if (Object.keys(f).length)
                return json(422, { error: 'فيه بيانات محتاجة تصحيح', fields: f });
            (await db.run(`UPDATE employees SET company_id=?,department_id=?,full_name=?,full_name_en=?,national_id=?,gender=?,birth_date=?,marital_status=?,nationality=?,phone=?,email=?,address=?,city=?,job_title=?,hire_date=?,contract_type=?,status=?,basic_salary=?,housing_allowance=?,transport_allowance=?,other_allowance=?,insurance_deduction=?,other_deduction=?,bank_account=?,notes=?,experience_years=?,leave_days_override=?,job_title_en=?,updated_at=now() WHERE id=?`, [Number(b.company_id), Number(b.department_id), str(b.full_name), str(b.full_name_en), str(b.national_id), str(b.gender), str(b.birth_date), str(b.marital_status), str(b.nationality), str(b.phone).replace(/[\s-]/g, ''), str(b.email), str(b.address), str(b.city), str(b.job_title), str(b.hire_date), str(b.contract_type), str(b.status), num(b.basic_salary), num(b.housing_allowance), num(b.transport_allowance), num(b.other_allowance), num(b.insurance_deduction), num(b.other_deduction), str(b.bank_account), str(b.notes), num(b.experience_years), str(b.leave_days_override) === '' ? null : num(b.leave_days_override), str(b.job_title_en), id]));
            if (b.bank_name !== undefined || b.iban !== undefined) {
                await db.run('UPDATE employees SET bank_name=?, iban=? WHERE id=?', [str(b.bank_name), str(b.iban), id]);
            }
            const row = (await db.get(SELECT_EMP + ' WHERE e.id = ?', [id]));
            await audit(user, 'update', 'employee', id, str(b.full_name));
            return json(200, { employee: await withDerived(row) });
        }
        if (p === '/api/employees/export.csv') {
            if (user && user.role === 'employee')
                return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
            const rows = await Promise.all((await db.all(SELECT_EMP + ' ORDER BY e.code')).map(withDerived));
            const head = ['الكود', 'الاسم', 'الرقم القومي', 'الموبايل', 'الإيميل', 'الشركة', 'القسم', 'المسمى الوظيفي', 'تاريخ التعيين', 'نوع العقد', 'الحالة', 'الأساسي', 'بدل سكن', 'بدل مواصلات', 'بدلات أخرى', 'الإجمالي', 'تأمينات', 'خصومات أخرى', 'الصافي'];
            const lines = [head.map(csvCell).join(',')];
            rows.forEach(e => lines.push([e.code, e.full_name, e.national_id, e.phone, e.email, e.company_name, e.department_name, e.job_title, e.hire_date, e.contract_type, e.status_label, e.basic_salary, e.housing_allowance, e.transport_allowance, e.other_allowance, e.gross, e.insurance_deduction, e.other_deduction, e.net].map(csvCell).join(',')));
            const body = '\ufeff' + lines.join('\r\n');
            return { status: 200, raw: body, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="employees.csv"' } };
        }
        /* ---------- attendance: schedule, self-service check-in/out, the day board ---------- */
        if (p === '/api/work-schedule' && method === 'GET') {
            const cid = pinCompany(u.searchParams.get('company_id')) || (user && user.company_id);
            if (!cid)
                return json(422, { error: 'اختر الشركة' });
            return json(200, { work_schedule: await workScheduleFor(cid) });
        }
        if (p === '/api/work-schedule' && (method === 'PUT' || method === 'POST')) {
            if (!(isOwner || (user && user.role === 'hr_admin')))
                return json(403, { error: 'الصلاحية دي للإدارة بس' });
            const b = scope !== null ? { ...reqBody, company_id: scope } : (reqBody || {});
            const cid = Number(b.company_id);
            const co = await db.get('SELECT id FROM companies WHERE id = ?', [cid]);
            if (!co)
                return json(422, { error: 'بيانات ناقصة', fields: { company_id: 'اختر الشركة' } });
            const start = hhmm(b.work_start), end = hhmm(b.work_end);
            const f = {};
            if (start === null)
                f.work_start = 'اكتب وقت البداية بالشكل ٠٩:٠٠';
            if (end === null)
                f.work_end = 'اكتب وقت النهاية بالشكل ١٧:٠٠';
            if (start !== null && end !== null && end <= start)
                f.work_end = 'وقت النهاية لازم يكون بعد البداية';
            const grace = Math.max(0, Math.round(num(b.grace_minutes)));
            if (grace > 240)
                f.grace_minutes = 'السماحية كبيرة أوي';
            if (Object.keys(f).length)
                return json(422, { error: 'فيه بيانات محتاجة تصحيح', fields: f });
            const days = Array.isArray(b.work_days) ? b.work_days.join(',') : str(b.work_days) || DEFAULT_SCHEDULE.work_days;
            await workScheduleFor(cid);
            await db.run('UPDATE work_schedules SET work_start=?, work_end=?, grace_minutes=?, work_days=?, updated_at=now() WHERE company_id=?', [mmhh(start), mmhh(end), grace, days, cid]);
            await audit(user, 'update', 'work_schedule', cid, `${mmhh(start)}-${mmhh(end)}`);
            return json(200, { work_schedule: await workScheduleFor(cid) });
        }
        if (p === '/api/attendance/today' && method === 'GET') {
            if (user && user.role === 'employee')
                return json(403, { error: 'الشاشة دي للإدارة - انت بتشوف تسجيلاتك انت بس' });
            const cid = pinCompany(u.searchParams.get('company_id')) || (user && user.company_id);
            if (!cid)
                return json(422, { error: 'اختر الشركة' });
            const day = str(u.searchParams.get('date')) || wallNow().date;
            const sch = await workScheduleFor(cid);
            const rows = await db.all(`SELECT e.id AS employee_id, e.code, e.full_name, e.job_title, d.name AS department_name, d.name_en AS department_name_en,
                a.id, a.work_date, a.check_in_at, a.check_out_at, a.check_in_min, a.check_out_min,
                a.worked_minutes, a.late_minutes, a.early_leave_minutes, a.status, a.deduction_amount, a.deduction_note
           FROM employees e
           LEFT JOIN departments d ON d.id = e.department_id
           LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = ?::date
          WHERE e.company_id = ? AND e.status = 'active'
          ORDER BY e.code`, [day, cid]);
            const list = rows.map((r) => decorateAttendance(r));
            const present = list.filter((r) => r.check_in_min !== null || ['leave', 'half_day'].includes(r.status)).length;
            return json(200, {
                date: day, work_schedule: sch, rows: list,
                counts: {
                    employees: list.length,
                    checked_in: list.filter((r) => r.check_in_min !== null).length,
                    late: list.filter((r) => r.late_minutes > 0).length,
                    absent: list.filter((r) => r.status === 'absent').length,
                    on_leave: list.filter((r) => r.status === 'leave').length,
                    not_yet: list.filter((r) => r.check_in_min === null && !['absent', 'leave', 'half_day'].includes(r.status)).length,
                },
            });
        }
        if (p === '/api/attendance/me' && method === 'GET') {
            const emp = await employeeOfUser(user);
            if (!emp)
                return json(422, { error: 'الحساب ده مش مربوط بموظف - اربطه من شاشة المستخدمين' });
            const now = wallNow();
            const sch = await workScheduleFor(emp.company_id);
            const today = await attendanceRow(emp.id, now.date);
            const month = now.date.slice(0, 7);
            const history = await db.all(`SELECT * FROM attendance WHERE employee_id = ? AND to_char(work_date,'YYYY-MM') = ? ORDER BY work_date DESC`, [emp.id, month]);
            const sum = await db.get(`SELECT COUNT(*) FILTER (WHERE check_in_min IS NOT NULL)::int AS present_days,
                COUNT(*) FILTER (WHERE late_minutes > 0)::int AS late_days,
                COUNT(*) FILTER (WHERE status = 'absent')::int AS absent_days,
                COALESCE(SUM(late_minutes),0)::int AS late_minutes,
                COALESCE(SUM(deduction_amount),0) AS deduction
           FROM attendance WHERE employee_id = ? AND to_char(work_date,'YYYY-MM') = ?`, [emp.id, month]);
            return json(200, {
                employee: { id: emp.id, code: emp.code, full_name: emp.full_name, job_title: emp.job_title, company_id: emp.company_id },
                now: { date: now.date, time: now.time, minutes: now.minutes, timezone: COMPANY_TZ },
                work_schedule: sch, today: decorateAttendance(today),
                month, summary: sum, history: history.map((r) => decorateAttendance(r)),
                daily_wage: dailyWageOf(emp),
            });
        }
        if (p === '/api/attendance/check-in' && method === 'POST') {
            const emp = await employeeOfUser(user);
            if (!emp)
                return json(422, { error: 'الحساب ده مش مربوط بموظف - اربطه من شاشة المستخدمين' });
            const now = wallNow();
            const existing = await attendanceRow(emp.id, now.date);
            if (existing && existing.check_in_min !== null)
                return json(409, { error: 'انت مسجل حضور النهاردة خلاص', attendance: decorateAttendance(existing) });
            const sch = await workScheduleFor(emp.company_id);
            const start = hhmm(sch.work_start);
            const late = Math.max(0, now.minutes - (start + Number(sch.grace_minutes || 0)));
            let rule = null, deduction = 0, note = '';
            if (late > 0) {
                const occurrence = (await monthHits(emp.id, now.date, 'late_minutes')) + 1;
                rule = await ruleFor(emp.company_id, 'lateness', late, occurrence);
                deduction = ruleAmount(rule, emp);
                if (rule)
                    note = rule.label;
            }
            await db.run(`INSERT INTO attendance (company_id,employee_id,work_date,check_in_at,check_in_min,late_minutes,status,deduction_amount,deduction_note,deduction_rule_id,deduction_rule_json)
         VALUES (?,?,?::date,now(),?,?,?,?,?,?,?)
         ON CONFLICT (employee_id, work_date) DO UPDATE SET check_in_at=now(), check_in_min=EXCLUDED.check_in_min,
           late_minutes=EXCLUDED.late_minutes, status=EXCLUDED.status,
           deduction_amount = attendance.deduction_amount + EXCLUDED.deduction_amount,
           deduction_note = EXCLUDED.deduction_note,
           deduction_rule_id = EXCLUDED.deduction_rule_id,
           deduction_rule_json = EXCLUDED.deduction_rule_json, updated_at=now()`, [emp.company_id, emp.id, now.date, now.minutes, late, late > 0 ? 'late' : 'present', deduction, note,
                rule ? rule.id : null, JSON.stringify(ruleSnapshot(rule))]);
            const row = await attendanceRow(emp.id, now.date);
            await audit(user, 'check_in', 'attendance', row.id, `${now.date} ${now.time}`);
            return json(201, {
                attendance: decorateAttendance(row), late_minutes: late, deduction, rule,
                message: late > 0 ? `مسجل حضور ${now.time} - متأخر ${late} دقيقة` : `مسجل حضور ${now.time}`,
            });
        }
        if (p === '/api/attendance/check-out' && method === 'POST') {
            const emp = await employeeOfUser(user);
            if (!emp)
                return json(422, { error: 'الحساب ده مش مربوط بموظف - اربطه من شاشة المستخدمين' });
            const now = wallNow();
            const existing = await attendanceRow(emp.id, now.date);
            if (!existing || existing.check_in_min === null)
                return json(422, { error: 'سجل حضور الأول قبل الانصراف' });
            if (existing.check_out_min !== null)
                return json(409, { error: 'انت مسجل انصراف النهاردة خلاص', attendance: decorateAttendance(existing) });
            const sch = await workScheduleFor(emp.company_id);
            const end = hhmm(sch.work_end);
            const early = Math.max(0, end - now.minutes);
            let rule = null, deduction = 0, note = existing.deduction_note || '';
            if (early > 0) {
                const occurrence = (await monthHits(emp.id, now.date, 'early_leave_minutes')) + 1;
                rule = await ruleFor(emp.company_id, 'early_leave', early, occurrence);
                deduction = ruleAmount(rule, emp);
                if (rule)
                    note = note ? `${note} + ${rule.label}` : rule.label;
            }
            const worked = Math.max(0, now.minutes - existing.check_in_min);
            await db.run(`UPDATE attendance SET check_out_at=now(), check_out_min=?, worked_minutes=?, early_leave_minutes=?,
           deduction_amount = deduction_amount + ?, deduction_note=?, deduction_rule_id=?, deduction_rule_json=?, updated_at=now() WHERE id=?`, [now.minutes, worked, early, deduction, note, rule ? rule.id : null,
                JSON.stringify([...parseSnapshot(existing), ...ruleSnapshot(rule)]), existing.id]);
            const row = await attendanceRow(emp.id, now.date);
            await audit(user, 'check_out', 'attendance', row.id, `${now.date} ${now.time}`);
            return json(200, {
                attendance: decorateAttendance(row), early_leave_minutes: early, deduction, rule, worked_minutes: worked,
                message: early > 0 ? `مسجل انصراف ${now.time} - انصراف مبكر ${early} دقيقة` : `مسجل انصراف ${now.time}`,
            });
        }
        if (p === '/api/attendance' && method === 'GET') {
            if (user && user.role === 'employee')
                return json(403, { error: 'هذه الصلاحية للإدارة فقط' });
            if (user && user.role === 'employee')
                return json(403, { error: 'الشاشة دي للإدارة - انت بتشوف تسجيلاتك انت بس' });
            const cid = pinCompany(u.searchParams.get('company_id')) || (user && user.company_id);
            if (!cid)
                return json(422, { error: 'اختر الشركة' });
            const month = str(u.searchParams.get('month')) || wallNow().date.slice(0, 7);
            const rows = await db.all(`SELECT a.*, e.code, e.full_name, d.name AS department_name, d.name_en AS department_name_en
           FROM attendance a JOIN employees e ON e.id = a.employee_id
           LEFT JOIN departments d ON d.id = e.department_id
          WHERE a.company_id = ? AND to_char(a.work_date,'YYYY-MM') = ?
          ORDER BY a.work_date DESC, e.code`, [cid, month]);
            const summary = await db.all(`SELECT e.id AS employee_id, e.code, e.full_name, d.name AS department_name, d.name_en AS department_name_en,
                COUNT(*) FILTER (WHERE a.check_in_min IS NOT NULL)::int AS present_days,
                COUNT(*) FILTER (WHERE a.late_minutes > 0)::int AS late_days,
                COUNT(*) FILTER (WHERE a.status = 'absent')::int AS absent_days,
                COUNT(*) FILTER (WHERE a.status = 'leave')::int AS leave_days,
                COALESCE(SUM(a.late_minutes),0)::int AS late_minutes,
                COALESCE(SUM(a.deduction_amount),0) AS deduction
           FROM employees e
           LEFT JOIN departments d ON d.id = e.department_id
           LEFT JOIN attendance a ON a.employee_id = e.id AND to_char(a.work_date,'YYYY-MM') = ?
          WHERE e.company_id = ? AND e.status = 'active'
          GROUP BY e.id, e.code, e.full_name, d.name, d.name_en ORDER BY e.code`, [month, cid]);
            return json(200, { month, work_schedule: await workScheduleFor(cid), rows: rows.map((r) => decorateAttendance(r)), summary });
        }
        /* HR records a day by hand: a forgotten check-in, an absence, a leave day */
        if (p === '/api/attendance/mark' && method === 'POST') {
            if (!(isOwner || (user && ['hr_admin', 'manager'].includes(user.role))))
                return json(403, { error: 'الصلاحية دي للإدارة بس' });
            const b = reqBody || {};
            const emp = await db.get('SELECT * FROM employees WHERE id = ?', [Number(b.employee_id)]);
            if (!emp || (scope !== null && emp.company_id !== scope))
                return json(404, { error: 'الموظف غير موجود' });
            const day = str(b.work_date) || wallNow().date;
            const status = ['absent', 'half_day', 'leave', 'present'].includes(str(b.status)) ? str(b.status) : 'absent';
            const existing = await attendanceRow(emp.id, day);
            if (status === 'present') {
                if (existing)
                    await db.run('DELETE FROM attendance WHERE id = ?', [existing.id]);
                await audit(user, 'clear_attendance', 'attendance', existing ? existing.id : null, `${emp.code} ${day}`);
                return json(200, { ok: true, cleared: true });
            }
            let rule = null, deduction = 0, note = '';
            const trigger = status === 'half_day' ? 'half_day' : status === 'leave' ? null : 'absence';
            if (trigger) {
                const occurrence = (await monthHits(emp.id, day, 'absent')) + 1;
                rule = await ruleFor(emp.company_id, trigger, 0, occurrence);
                deduction = ruleAmount(rule, emp);
                if (rule)
                    note = rule.label;
            }
            await db.run(`INSERT INTO attendance (company_id,employee_id,work_date,status,deduction_amount,deduction_note,note,deduction_rule_id,deduction_rule_json)
         VALUES (?,?,?::date,?,?,?,?,?,?)
         ON CONFLICT (employee_id, work_date) DO UPDATE SET status=EXCLUDED.status,
           deduction_amount=EXCLUDED.deduction_amount, deduction_note=EXCLUDED.deduction_note,
           note=EXCLUDED.note, deduction_rule_id=EXCLUDED.deduction_rule_id,
           deduction_rule_json=EXCLUDED.deduction_rule_json, updated_at=now()`, [emp.company_id, emp.id, day, status, deduction, note, str(b.note), rule ? rule.id : null, JSON.stringify(ruleSnapshot(rule))]);
            const row = await attendanceRow(emp.id, day);
            await audit(user, 'mark_attendance', 'attendance', row.id, `${emp.code} ${day} ${status}`);
            return json(201, { attendance: decorateAttendance(row), rule, deduction });
        }
        /* HR fills in the times of a day an employee forgot to clock */
        if (p === '/api/attendance/manual' && method === 'POST') {
            if (!(isOwner || (user && ['hr_admin', 'manager'].includes(user.role))))
                return json(403, { error: 'الصلاحية دي للإدارة بس' });
            const b = reqBody || {};
            const emp = await db.get('SELECT * FROM employees WHERE id = ?', [Number(b.employee_id)]);
            if (!emp || (scope !== null && emp.company_id !== scope))
                return json(404, { error: 'الموظف غير موجود' });
            const day = str(b.work_date) || wallNow().date;
            const inMin = hhmm(b.check_in), outMin = hhmm(b.check_out);
            const f = {};
            if (inMin === null)
                f.check_in = 'اكتب وقت الحضور بالشكل ٠٩:٠٠';
            if (outMin !== null && inMin !== null && outMin <= inMin)
                f.check_out = 'وقت الانصراف لازم يكون بعد الحضور';
            if (Object.keys(f).length)
                return json(422, { error: 'فيه بيانات محتاجة تصحيح', fields: f });
            const out = await applyAttendance(emp, day, inMin, outMin, str(b.note), user);
            return json(201, out);
        }
        return json(404, { error: 'not found' });
    }
    catch (err) {
        if (err && err.code === 'MONTH_CLOSED')
            return json(409, { error: err.message });
        console.error(err);
        return json(500, { error: 'حصل خطأ في السيرفر', detail: String(err && err.message || err) });
    }
}
/* first run: create the owner account. Password comes from OWNER_PASSWORD, or a random
   one is generated and printed once so a fresh install is never open by default. */
async function ensureOwnerUser() {
    const n = (await db.get('SELECT COUNT(*)::int AS c FROM users')).c;
    if (n)
        return null;
    const password = process.env.OWNER_PASSWORD || crypto.randomBytes(9).toString('base64url');
    await db.run('INSERT INTO users (username,password_hash,full_name,role,theme,lang) VALUES (?,?,?,?,?,?)', ['admin', hashPassword(password), 'مدير النظام', 'owner', 'theme-clean', 'ar']);
    return { username: 'admin', password, generated: !process.env.OWNER_PASSWORD };
}
/* startup: schema, seed, defaults - called once by the Nest bootstrap */
async function boot() {
    await db.init();
    await seed();
    await ensurePolicies();
    await ensureLeaveTypes();
    const owner = await ensureOwnerUser();
    if (owner && owner.generated)
        console.log(`owner account created: ${owner.username} / ${owner.password} (change it on first login)`);
    return db.mode;
}
module.exports = { dispatch, init: boot, db };
