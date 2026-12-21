import { useColorScheme } from 'react-native';
import { useAuthOptional } from './authBridge';

const light = {
  bg: '#FFFFFF', surface: '#F6F6F4', surfaceAlt: '#EFEFEC', text: '#111111', textMuted: '#6B6B66',
  border: '#E4E4DF', primary: '#1F5C4A', primaryText: '#FFFFFF', expense: '#B4232A', income: '#1F7A4D',
  transfer: '#3B5BDB', warning: '#9A6700', warningBg: '#FFF6DB', danger: '#B4232A', dangerBg: '#FDECEC', infoBg: '#EEF3FF',
};
const dark: typeof light = {
  bg: '#0E0F0E', surface: '#171917', surfaceAlt: '#20231F', text: '#F2F2EE', textMuted: '#9A9C95',
  border: '#2B2E29', primary: '#7FD1B0', primaryText: '#0E0F0E', expense: '#FF8A8A', income: '#7FD1A0',
  transfer: '#9DB4FF', warning: '#F5C451', warningBg: '#2E2716', danger: '#FF8A8A', dangerBg: '#331A1A', infoBg: '#1B2233',
};
export type Colors = typeof light;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };
export const type = {
  display: { fontSize: 34, fontWeight: '700' as const, letterSpacing: -0.5 },
  title: { fontSize: 22, fontWeight: '700' as const },
  heading: { fontSize: 17, fontWeight: '600' as const },
  body: { fontSize: 16, fontWeight: '400' as const },
  small: { fontSize: 13, fontWeight: '400' as const },
  label: { fontSize: 13, fontWeight: '600' as const, letterSpacing: 0.2 },
};
export const MIN_TOUCH = 44;

export function useColors(): Colors {
  const system = useColorScheme();
  const pref = useAuthOptional()?.prefs?.theme ?? 'system';
  const mode = pref === 'system' ? system : pref;
  return mode === 'dark' ? dark : light;
}
