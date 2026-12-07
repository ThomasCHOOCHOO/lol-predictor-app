import { StyleSheet } from 'react-native';

/*
  VOICE   work: a betting slip you approve with one thumb
  IDEA    a bookmaker's bet slip: one pick, one price, one stake, one button
  PICTURE the match card itself, verdict drawn as a full-width slip
  COLOUR  near-black ground, white ink, one green for BET, greys for everything else
  TYPE    system sans, heavy weights for teams, odds and stakes
  LAYOUT  phone first: one column, 4 tabs, big tap targets, inputs hidden in More
*/
type Palette = {
  bg: string; card: string; card2: string; border: string; text: string; dim: string; faint: string;
  blue: string; red: string; green: string; amber: string; gray: string; onGreen: string; light: boolean;
};

export const PALETTES: Record<string, Palette> = {
  navy: {
    bg: '#0F1E3D', card: '#18294F', card2: '#22366A', border: '#2D4380', text: '#F4F7FF', dim: '#AFBCE0', faint: '#8895C0',
    blue: '#7DB4FF', red: '#FF7A7A', green: '#3BE39B', amber: '#FFC857', gray: '#8E9AC0', onGreen: '#052417', light: false,
  },
  violet: {
    bg: '#1C1238', card: '#2A1C52', card2: '#36266A', border: '#47358A', text: '#F7F3FF', dim: '#C2B5E8', faint: '#9A8CC8',
    blue: '#8FB8FF', red: '#FF7A90', green: '#2EE6C5', amber: '#F5C451', gray: '#9A8FC2', onGreen: '#05261F', light: false,
  },
  light: {
    bg: '#EEF2FB', card: '#FFFFFF', card2: '#E3E9F7', border: '#D3DBEE', text: '#0F1B33', dim: '#4C5A78', faint: '#5F6B85',
    blue: '#2F5BFF', red: '#C42B31', green: '#0A7F4F', amber: '#9A5800', gray: '#6B7690', onGreen: '#FFFFFF', light: true,
  },
  // Colourful options (OKLCH-scaled, every text pair >= WCAG AA 4.5:1 on its surface)
  cobalt: {
    bg: '#2456D3', card: '#0F359B', card2: '#1844B9', border: '#3569E7', text: '#FFFFFF', dim: '#CADBFD', faint: '#CCDDFF',
    blue: '#50D9EF', red: '#FF9F9F', green: '#4AEFA7', amber: '#FFD16B', gray: '#CFDDF8', onGreen: '#002A18', light: false,
  },
  lagoon: {
    bg: '#047879', card: '#045353', card2: '#066565', border: '#068C8C', text: '#FFFFFF', dim: '#C5F6F5', faint: '#BDF8F8',
    blue: '#7DCFFE', red: '#FF9F9F', green: '#91E956', amber: '#FFD16B', gray: '#CFF6F5', onGreen: '#142807', light: false,
  },
  sorbet: {
    bg: '#F7DEFD', card: '#FFFFFF', card2: '#F5D4FD', border: '#E6C3EE', text: '#26102C', dim: '#75567C', faint: '#745A7A',
    blue: '#2055E1', red: '#C2152F', green: '#00723F', amber: '#945101', gray: '#6B5E6E', onGreen: '#FFFFFF', light: true,
  },
  grape: {
    bg: '#7A2AB9', card: '#540985', card2: '#6817A1', border: '#8C3FCE', text: '#FFFFFF', dim: '#D8C9EC', faint: '#D7C4EE',
    blue: '#7DCFFE', red: '#FF9F9F', green: '#4AEFA7', amber: '#FFD16B', gray: '#D2C6E2', onGreen: '#002A18', light: false,
  },
  sunset: {
    bg: '#B93917', card: '#862001', card2: '#A12905', border: '#CE4D2D', text: '#FFFFFF', dim: '#FEDED5', faint: '#FEDED5',
    blue: '#7DCFFE', red: '#FF9F9F', green: '#70EC90', amber: '#FFD16B', gray: '#FEDED5', onGreen: '#062911', light: false,
  },
  mint: {
    bg: '#C7F9E1', card: '#FFFFFF', card2: '#B4F6D8', border: '#9FE6C7', text: '#002115', dim: '#397059', faint: '#43715D',
    blue: '#255CE8', red: '#C92035', green: '#057743', amber: '#9C5603', gray: '#586D63', onGreen: '#FFFFFF', light: true,
  },
};

export const THEME = process.env.EXPO_PUBLIC_THEME && PALETTES[process.env.EXPO_PUBLIC_THEME] ? process.env.EXPO_PUBLIC_THEME : 'light';
export const C: Palette = PALETTES[THEME];

export const S = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  scroll: { padding: 16, paddingBottom: 48, width: '100%', maxWidth: 640, alignSelf: 'center' },
  card: {
    backgroundColor: C.card,
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
  },
  h1: { color: C.text, fontSize: 30, fontWeight: '800', letterSpacing: -0.6, marginBottom: 4 },
  h2: { color: C.text, fontSize: 18, fontWeight: '700', marginBottom: 8 },
  label: { color: C.dim, fontSize: 13, fontWeight: '600', marginBottom: 6 },
  body: { color: C.text, fontSize: 16, lineHeight: 22 },
  dim: { color: C.dim, fontSize: 14, lineHeight: 20 },
  faint: { color: C.faint, fontSize: 13, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center' },
  input: {
    backgroundColor: C.card2,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    color: C.text,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  btn: {
    backgroundColor: C.text,
    borderRadius: 14,
    minHeight: 52,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  btnText: { color: C.bg, fontSize: 16, fontWeight: '800' },
  chip: {
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: C.card2,
    marginRight: 8,
    justifyContent: 'center',
  },
  chipText: { color: C.dim, fontSize: 14, fontWeight: '600' },
  chipActive: { backgroundColor: C.text },
  chipTextActive: { color: C.bg },
});
