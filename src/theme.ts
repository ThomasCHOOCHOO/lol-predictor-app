import { StyleSheet } from 'react-native';

/*
  VOICE   work: a betting slip you approve with one thumb
  IDEA    a bookmaker's bet slip: one pick, one price, one stake, one button
  PICTURE the match card itself, verdict drawn as a full-width slip
  COLOUR  near-black ground, white ink, one green for BET, greys for everything else
  TYPE    system sans, heavy weights for teams, odds and stakes
  LAYOUT  phone first: one column, 4 tabs, big tap targets, inputs hidden in More
*/
export const C = {
  bg: '#0A0B0D',
  card: '#15171B',
  card2: '#1E2126',
  border: '#272A31',
  text: '#F4F5F7',
  dim: '#A3A8B3',
  faint: '#6C717C',
  blue: '#6EA8FE',
  red: '#FF6B6B',
  green: '#2BD67B',
  amber: '#F5B544',
  gray: '#8A8F99',
};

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
