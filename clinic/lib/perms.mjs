// Role -> permission set. Server-side gate for every mutating route.
const PERMS = {
  owner: ['*'],
  doctor: [
    'dashboard.view', 'appointments.view', 'appointments.create', 'appointments.move',
    'appointments.status', 'queue.view', 'queue.act', 'patients.view', 'patients.create',
    'patients.edit', 'visits.create', 'visits.edit', 'vitals.write', 'allergies.write',
    'attachments.write', 'prescriptions.write', 'schedule.view', 'screen.view', 'earnings.self',
    'diseases.view'
  ],
  reception: [
    'dashboard.view', 'appointments.view', 'appointments.create', 'appointments.move',
    'appointments.status', 'appointments.cancel', 'queue.view', 'queue.act', 'patients.view',
    'patients.create', 'patients.edit', 'attachments.write', 'visits.create', 'screen.view',
    'schedule.view', 'money.view', 'money.create', 'money.pay', 'import.manage'
  ],
  nurse: [
    'dashboard.view', 'appointments.view', 'queue.view', 'queue.act', 'patients.view',
    'vitals.write', 'allergies.write', 'attachments.write', 'screen.view'
  ],
  accountant: [
    'dashboard.view', 'patients.view', 'queue.view', 'appointments.view',
    'money.view', 'money.create', 'money.pay', 'money.void', 'expenses.manage',
    'cash.close', 'reports.view'
  ]
};

// Patient-list export. Decided by the owner on 17 Dec: only the owner account exports.
// Doctors, reception and every other staff role are refused, server side. A doctor who
// subscribes on his own is the owner of his own clinic, so he is covered by the owner rule.
export function canExportPatients(user) {
  return !!user && user.role === 'owner';
}

export function can(user, perm) {
  if (!user) return false;
  if (perm === 'platform.manage') return user.is_platform_admin === true;
  const set = PERMS[user.role] || [];
  return set.includes('*') || set.includes(perm);
}

// Human-readable description of a permission, used by the roles matrix on /staff.
export const PERM_LABELS = {
  'dashboard.view': 'لوحة اليوم', 'diseases.view': 'كتالوج الأمراض', 'appointments.view': 'عرض المواعيد',
  'appointments.create': 'حجز موعد', 'appointments.move': 'تحريك موعد',
  'appointments.status': 'تغيير حالة الموعد', 'appointments.cancel': 'إلغاء موعد',
  'queue.view': 'عرض الطابور', 'queue.act': 'نداء المريض', 'screen.view': 'شاشة الانتظار',
  'patients.view': 'ملفات المرضى', 'patients.create': 'إضافة مريض', 'patients.edit': 'تعديل مريض',
  'visits.create': 'تسجيل زيارة', 'visits.edit': 'تعديل زيارة', 'vitals.write': 'العلامات الحيوية',
  'allergies.write': 'الحساسية', 'attachments.write': 'مرفقات', 'prescriptions.write': 'روشتة',
  'schedule.view': 'جداول الأطباء', 'staff.manage': 'إدارة الفريق', 'audit.view': 'سجل التعديلات',
  'settings.manage': 'إعدادات العيادة', 'money.view': 'الحسابات', 'money.create': 'إنشاء فاتورة',
  'money.pay': 'تحصيل', 'money.void': 'إلغاء فاتورة', 'expenses.manage': 'المصروفات',
  'cash.close': 'تقفيل الكاش', 'reports.view': 'التقارير', 'import.manage': 'استيراد المرضى',
  'earnings.self': 'أرباحي'
};

export function permsOf(role) {
  const set = PERMS[role] || [];
  if (set.includes('*')) return Object.keys(PERM_LABELS);
  return set.filter((p) => PERM_LABELS[p]);
}

export function requirePerm(perm) {
  return (req, res, next) => {
    if (can(req.user, perm)) return next();
    res.status(403).render('error', {
      title: req.t('errors.forbidden_title'),
      message: req.t('errors.forbidden')
    });
  };
}

export const ROLES = ['owner', 'doctor', 'reception', 'nurse', 'accountant'];
