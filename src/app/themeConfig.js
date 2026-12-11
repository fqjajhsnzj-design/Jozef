import projectThemeJson from '../config/theme.json';

export const DEFAULT_PROJECT_THEME = projectThemeJson;
export const DEFAULT_LOGO_URL = '/assets/aistudio/InShot_20261208_174514243_32c53b9d.png';

export const DEFAULT_THEME_COLORS = {
  primary: projectThemeJson?.colors?.primary || '#0284C7',
  accent: projectThemeJson?.colors?.accent || '#0EA5E9',
  balance: projectThemeJson?.colors?.balance || '#10B981',
  background: projectThemeJson?.colors?.background || '#F8FAFC',
  surface: projectThemeJson?.colors?.surface || '#FFFFFF',
  card: projectThemeJson?.colors?.card || '#FFFFFF',
  border: projectThemeJson?.colors?.border || '#BAE6FD',
  outline: projectThemeJson?.colors?.outline || '#0EA5E9',
  text: projectThemeJson?.colors?.text || '#0F172A',
  muted_text: projectThemeJson?.colors?.muted_text || '#475569',
  button_bg: projectThemeJson?.colors?.button_bg || '#0EA5E9',
  button_text: projectThemeJson?.colors?.button_text || '#FFFFFF',
  category_title: projectThemeJson?.colors?.category_title || '#0F172A',
  product_title: projectThemeJson?.colors?.product_title || '#0F172A',
  product_price: projectThemeJson?.colors?.product_price || '#0284C7',
  spinner_arc: projectThemeJson?.colors?.spinner_arc || projectThemeJson?.spinner?.arcColor || '#0EA5E9',
  spinner_gem: projectThemeJson?.colors?.spinner_gem || projectThemeJson?.spinner?.gemColor || '#0284C7',
};

export const DARK_MODE_SAFE_OVERRIDES = {
  background: '#05070B',
  surface: '#0B0F17',
  card: '#111827',
  border: '#1E293B',
  outline: '#38BDF8',
  text: '#F8FAFC',
  muted_text: '#CBD5E1',
  category_title: '#FFFFFF',
  product_title: '#FFFFFF',
  product_price: '#38BDF8',
};

export const THEME_COLOR_KEYS = Object.keys(DEFAULT_THEME_COLORS);

const CSS_VAR_MAP = {
  primary: '--es-primary',
  accent: '--es-accent',
  balance: '--es-balance',
  background: '--es-bg',
  surface: '--es-surface',
  card: '--es-card',
  border: '--es-border',
  outline: '--es-outline',
  text: '--es-text',
  muted_text: '--es-muted-text',
  button_bg: '--es-btn-bg',
  button_text: '--es-btn-text',
  category_title: '--es-cat-title',
  product_title: '--es-prod-title',
  product_price: '--es-prod-price',
  spinner_arc: '--es-spinner-arc',
  spinner_gem: '--es-spinner-gem',
};

export function isValidHexColor(val) {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

export function resolveEffectiveThemeColors(settings = {}) {
  const fromSettings = settings?.theme_colors_json && typeof settings.theme_colors_json === 'object'
    ? settings.theme_colors_json
    : {};
  const merged = { ...DEFAULT_THEME_COLORS };
  for (const key of THEME_COLOR_KEYS) {
    if (isValidHexColor(fromSettings[key])) {
      merged[key] = fromSettings[key].trim().toUpperCase();
    }
  }
  return merged;
}

export function applyDynamicThemeCssVars(settings = {}) {
  if (typeof document === 'undefined') return;
  const resolved = resolveEffectiveThemeColors(settings);
  const isDark = document.documentElement.classList.contains('dark');
  const effective = isDark ? { ...resolved, ...DARK_MODE_SAFE_OVERRIDES } : resolved;
  const rootStyle = document.documentElement.style;
  for (const [key, cssVar] of Object.entries(CSS_VAR_MAP)) {
    const hex = effective[key];
    if (isValidHexColor(hex)) {
      rootStyle.setProperty(cssVar, hex);
    }
  }
  rootStyle.setProperty(
    '--es-spinner-track',
    isDark ? '#1E293B' : (projectThemeJson?.spinner?.ringTrackColor || '#E0F2FE')
  );
}

export function buildThemeConfigSnapshot(settings = {}) {
  const colors = resolveEffectiveThemeColors(settings);
  const homeCols = [3, 4, 5].includes(Number(settings?.home_columns))
    ? Number(settings.home_columns)
    : Number(projectThemeJson?.homeColumns || 4);
  return {
    version: Number(projectThemeJson?.version || 1),
    storeName: String(settings?.store_name || 'JOZEF CARD'),
    defaultTheme: settings?.default_theme === 'dark' ? 'dark' : 'light',
    homeColumns: homeCols,
    logoUrl: String(settings?.site_logo_url || projectThemeJson?.logoUrl || DEFAULT_LOGO_URL).trim(),
    colors,
    spinner: {
      arcColor: colors.spinner_arc,
      gemColor: colors.spinner_gem,
      ringTrackColor: projectThemeJson?.spinner?.ringTrackColor || '#E0F2FE',
    },
  };
}
