export const COUNTRIES = [
  // Arab countries first
  { code: 'SY', name_ar: 'سوريا', name_en: 'Syria', dial_code: '+963', aliases: ['سورية', 'الجمهورية العربية السورية'] },
  { code: 'SA', name_ar: 'السعودية', name_en: 'Saudi Arabia', dial_code: '+966', aliases: ['المملكة العربية السعودية', 'ksa'] },
  { code: 'AE', name_ar: 'الإمارات', name_en: 'United Arab Emirates', dial_code: '+971', aliases: ['الامارات', 'الإمارات العربية المتحدة', 'uae'] },
  { code: 'EG', name_ar: 'مصر', name_en: 'Egypt', dial_code: '+20', aliases: ['جمهورية مصر العربية'] },
  { code: 'JO', name_ar: 'الأردن', name_en: 'Jordan', dial_code: '+962', aliases: ['الاردن'] },
  { code: 'IQ', name_ar: 'العراق', name_en: 'Iraq', dial_code: '+964', aliases: [] },
  { code: 'LB', name_ar: 'لبنان', name_en: 'Lebanon', dial_code: '+961', aliases: [] },
  { code: 'KW', name_ar: 'الكويت', name_en: 'Kuwait', dial_code: '+965', aliases: [] },
  { code: 'QA', name_ar: 'قطر', name_en: 'Qatar', dial_code: '+974', aliases: [] },
  { code: 'BH', name_ar: 'البحرين', name_en: 'Bahrain', dial_code: '+973', aliases: [] },
  { code: 'OM', name_ar: 'عُمان', name_en: 'Oman', dial_code: '+968', aliases: ['عمان', 'سلطنة عمان'] },
  { code: 'YE', name_ar: 'اليمن', name_en: 'Yemen', dial_code: '+967', aliases: [] },
  { code: 'PS', name_ar: 'فلسطين', name_en: 'Palestine', dial_code: '+970', aliases: [] },
  { code: 'MA', name_ar: 'المغرب', name_en: 'Morocco', dial_code: '+212', aliases: [] },
  { code: 'DZ', name_ar: 'الجزائر', name_en: 'Algeria', dial_code: '+213', aliases: ['الجزاير'] },
  { code: 'TN', name_ar: 'تونس', name_en: 'Tunisia', dial_code: '+216', aliases: [] },
  { code: 'LY', name_ar: 'ليبيا', name_en: 'Libya', dial_code: '+218', aliases: [] },
  { code: 'SD', name_ar: 'السودان', name_en: 'Sudan', dial_code: '+249', aliases: [] },
  { code: 'SO', name_ar: 'الصومال', name_en: 'Somalia', dial_code: '+252', aliases: [] },
  { code: 'MR', name_ar: 'موريتانيا', name_en: 'Mauritania', dial_code: '+222', aliases: [] },
  { code: 'DJ', name_ar: 'جيبوتي', name_en: 'Djibouti', dial_code: '+253', aliases: [] },
  { code: 'KM', name_ar: 'جزر القمر', name_en: 'Comoros', dial_code: '+269', aliases: [] },

  // Regional & Global countries
  { code: 'TR', name_ar: 'تركيا', name_en: 'Turkey', dial_code: '+90', aliases: ['turkiye'] },
  { code: 'DE', name_ar: 'ألمانيا', name_en: 'Germany', dial_code: '+49', aliases: ['المانيا'] },
  { code: 'US', name_ar: 'الولايات المتحدة (أمريكا)', name_en: 'United States', dial_code: '+1', aliases: ['امريكا', 'أمريكا', 'الولايات المتحدة', 'usa', 'us'] },
  { code: 'CA', name_ar: 'كندا', name_en: 'Canada', dial_code: '+1', aliases: [] },
  { code: 'GB', name_ar: 'بريطانيا', name_en: 'United Kingdom', dial_code: '+44', aliases: ['المملكة المتحدة', 'انجلترا', 'uk'] },
  { code: 'FR', name_ar: 'فرنسا', name_en: 'France', dial_code: '+33', aliases: [] },
  { code: 'NL', name_ar: 'هولندا', name_en: 'Netherlands', dial_code: '+31', aliases: [] },
  { code: 'SE', name_ar: 'السويد', name_en: 'Sweden', dial_code: '+46', aliases: [] },
  { code: 'NO', name_ar: 'النرويج', name_en: 'Norway', dial_code: '+47', aliases: [] },
  { code: 'DK', name_ar: 'الدنمارك', name_en: 'Denmark', dial_code: '+45', aliases: [] },
  { code: 'AT', name_ar: 'النمسا', name_en: 'Austria', dial_code: '+43', aliases: [] },
  { code: 'CH', name_ar: 'سويسرا', name_en: 'Switzerland', dial_code: '+41', aliases: [] },
  { code: 'BE', name_ar: 'بلجيكا', name_en: 'Belgium', dial_code: '+32', aliases: [] },
  { code: 'IT', name_ar: 'إيطاليا', name_en: 'Italy', dial_code: '+39', aliases: ['ايطاليا'] },
  { code: 'ES', name_ar: 'إسبانيا', name_en: 'Spain', dial_code: '+34', aliases: ['اسبانيا'] },
  { code: 'GR', name_ar: 'اليونان', name_en: 'Greece', dial_code: '+30', aliases: [] },
  { code: 'RU', name_ar: 'روسيا', name_en: 'Russia', dial_code: '+7', aliases: [] },
  { code: 'UA', name_ar: 'أوكرانيا', name_en: 'Ukraine', dial_code: '+380', aliases: ['اوكرانيا'] },
  { code: 'MY', name_ar: 'ماليزيا', name_en: 'Malaysia', dial_code: '+60', aliases: [] },
  { code: 'ID', name_ar: 'إندونيسيا', name_en: 'Indonesia', dial_code: '+62', aliases: ['اندونيسيا'] },
  { code: 'PK', name_ar: 'باكستان', name_en: 'Pakistan', dial_code: '+92', aliases: [] },
  { code: 'IN', name_ar: 'الهند', name_en: 'India', dial_code: '+91', aliases: [] },
  { code: 'CN', name_ar: 'الصين', name_en: 'China', dial_code: '+86', aliases: [] },
  { code: 'JP', name_ar: 'اليابان', name_en: 'Japan', dial_code: '+81', aliases: [] },
  { code: 'KR', name_ar: 'كوريا الجنوبية', name_en: 'South Korea', dial_code: '+82', aliases: [] },
  { code: 'AU', name_ar: 'أستراليا', name_en: 'Australia', dial_code: '+61', aliases: ['استراليا'] },
  { code: 'BR', name_ar: 'البرازيل', name_en: 'Brazil', dial_code: '+55', aliases: [] },
];

export function normalizeCountryQuery(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

export function findMatchingCountries(query) {
  const q = normalizeCountryQuery(query);
  if (!q) return COUNTRIES;
  const qDigits = q.replace(/[^\d+]/g, '');
  return COUNTRIES.filter((c) => {
    const hay = [
      normalizeCountryQuery(c.name_ar),
      normalizeCountryQuery(c.name_en),
      c.code.toLowerCase(),
      c.dial_code,
      ...(c.aliases || []).map(normalizeCountryQuery),
    ];
    return hay.some((item) => item.includes(q) || (qDigits && c.dial_code.includes(qDigits)));
  });
}

export function resolveCountryExact(query) {
  const q = normalizeCountryQuery(query);
  if (!q) return null;
  const qDial = q.startsWith('+') ? q : /^\d{1,4}$/.test(q) ? `+${q}` : '';
  for (const c of COUNTRIES) {
    if (
      normalizeCountryQuery(c.name_ar) === q ||
      normalizeCountryQuery(c.name_en) === q ||
      c.code.toLowerCase() === q ||
      (c.aliases || []).some((a) => normalizeCountryQuery(a) === q)
    ) {
      return c;
    }
  }
  if (qDial && qDial !== '+1') {
    const byDial = COUNTRIES.filter((c) => c.dial_code === qDial);
    if (byDial.length === 1) return byDial[0];
  }
  return null;
}
