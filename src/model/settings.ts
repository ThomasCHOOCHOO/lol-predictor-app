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
