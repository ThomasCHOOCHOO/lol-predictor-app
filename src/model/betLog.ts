import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Local log of APPROVE / SKIP taps on the Kelly tab. APPROVE means the user
 * chose to open the book for this bet. It does NOT mean the bet was placed:
 * only the book knows that, and the user confirms the stake there.
 */
export interface BetDecision {
  ts: string;
  decision: 'APPROVE' | 'SKIP';
  book: string;
  match: string;
  side: string;
  american: number;
  modelP: number;
  edge: number;
  kellyLabel: string;
  stake: number | null;
  linkKind: string | null;
}

const KEY = 'bet_decisions_v1';
const MAX = 500;

export async function loadBetDecisions(): Promise<BetDecision[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export async function appendBetDecision(d: BetDecision): Promise<void> {
  const all = await loadBetDecisions();
  all.push(d);
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(all.slice(-MAX)));
  } catch {
    /* storage unavailable: the tap still works, it just isn't logged */
  }
}
