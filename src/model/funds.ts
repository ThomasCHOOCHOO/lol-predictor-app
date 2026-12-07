import { americanToDecimal } from './boardSnapshot';
import { loadLedger, type LedgerBet } from './clv';
import { getSavedBalances, type SavedBalances } from './settings';

/**
 * Live money at each book, tracked inside the app:
 *   balance = what you saved in More
 *           - every stake approved after that (unless you marked it Not placed)
 *           + stake x decimal for each of those you marked Won.
 * Lost bets just stay deducted. Re-save in More after a deposit or withdrawal.
 */
export function trackedBalances(saved: SavedBalances, bets: LedgerBet[]): Record<string, number> {
  const out: Record<string, number> = { ...saved.balances };
  const since = Date.parse(saved.asOf);
  for (const b of bets) {
    if (b.placed === false || b.stake === null || !(b.book in out)) continue;
    if (!(Date.parse(b.placedAt) > since)) continue;
    out[b.book] -= b.stake;
    if (b.result === 'W') out[b.book] += b.stake * (americanToDecimal(b.american) ?? 1);
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}

export async function getTrackedBalances(): Promise<Record<string, number>> {
  const [saved, bets] = await Promise.all([getSavedBalances(), loadLedger()]);
  return trackedBalances(saved, bets);
}
