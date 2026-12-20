import { storeGet, storeSet } from './odds';

/** Dollars held at each book. Drives every stake on the Bets screen. */
const BANKROLL_SLOT = 'bankroll_per_book';
export const DEFAULT_BANKROLL = 100;

export async function getBankroll(): Promise<number> {
  try {
    const v = parseFloat((await storeGet(BANKROLL_SLOT)) ?? '');
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_BANKROLL;
  } catch {
    return DEFAULT_BANKROLL;
  }
}

export async function setBankroll(v: number): Promise<void> {
  if (Number.isFinite(v) && v > 0) await storeSet(BANKROLL_SLOT, String(v));
}

/**
 * Money at each book, as you last entered it (More > Money at each book) with
 * the time you saved it. Bets made after that come off the ledger (funds.ts),
 * so the app keeps the live balance without you re-entering it.
 * Defaults are $0 everywhere: real balances live only on the device (entered
 * in the app) and never in this public repo.
 */
const BALANCES_SLOT = 'book_balances_v2';
export const BALANCE_BOOKS = ['bet365', 'betway', 'betrivers', 'pinnacle', 'draftkings'];
export const DEFAULT_BALANCES: Record<string, number> = { bet365: 0, betway: 0, betrivers: 0, pinnacle: 0, draftkings: 0 };
export const DEFAULT_BALANCES_AS_OF = '2026-12-07T23:30:00Z';

export interface SavedBalances {
  asOf: string;
  balances: Record<string, number>;
}

export function fundedBooks(balances: Record<string, number>): Set<string> {
  return new Set(Object.entries(balances).filter(([, v]) => v >= 1).map(([k]) => k));
}

export async function getSavedBalances(): Promise<SavedBalances> {
  const dflt = { asOf: DEFAULT_BALANCES_AS_OF, balances: { ...DEFAULT_BALANCES } };
  try {
    const raw = await storeGet(BALANCES_SLOT);
    if (!raw) return dflt;
    const j = JSON.parse(raw);
    const out: Record<string, number> = { ...DEFAULT_BALANCES };
    for (const k of BALANCE_BOOKS) {
      const v = j?.balances?.[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
    }
    return { asOf: typeof j?.asOf === 'string' ? j.asOf : DEFAULT_BALANCES_AS_OF, balances: out };
  } catch {
    return dflt;
  }
}

/** Save what the books show right now; later bets are tracked from this moment. */
export async function saveBalancesNow(balances: Record<string, number>): Promise<void> {
  await storeSet(BALANCES_SLOT, JSON.stringify({ asOf: new Date().toISOString(), balances }));
}
