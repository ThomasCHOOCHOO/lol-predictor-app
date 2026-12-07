import type { BookmakerOdds, OddsEvent } from './odds';

/**
 * Phone alert -> app link. The scheduled checker (scripts/bet_alerts.mjs)
 * puts the priced match into the link it sends, so tapping "Approve in app"
 * opens the Bets sheet for that exact pick without spending an odds request.
 * Approve in the sheet then logs CLV and opens the book, same as a normal slip.
 *
 * Payload: base64url(JSON {v, s, n, e}) in ?alert=. Only display data: every
 * book link is re-checked by betLinks.isBookUrl before it can be opened.
 */

export interface AlertPayload {
  side: 'home' | 'away';
  bestOf: number;
  event: OddsEvent;
}

function toB64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** Keep the link short: only the bet's book and Pinnacle (for the agreement check and CLV). */
export function encodeAlert(p: AlertPayload, keepBooks: string[]): string {
  const keep = new Set([...keepBooks, 'pinnacle']);
  const e: OddsEvent = {
    ...p.event,
    bookmakers: p.event.bookmakers.filter((b) => keep.has(b.key)),
  };
  return toB64Url(JSON.stringify({ v: 1, s: p.side, n: p.bestOf, e }));
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 1 ? v : null;
}
function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

export function decodeAlert(raw: string | null | undefined): AlertPayload | null {
  if (!raw || raw.length > 8000) return null;
  let j: any;
  try {
    j = JSON.parse(fromB64Url(raw));
  } catch {
    return null;
  }
  if (!j || j.v !== 1 || (j.s !== 'home' && j.s !== 'away')) return null;
  const e = j.e;
  if (!e || typeof e.id !== 'string' || typeof e.homeTeam !== 'string' || typeof e.awayTeam !== 'string') return null;
  const books: BookmakerOdds[] = (Array.isArray(e.bookmakers) ? e.bookmakers : [])
    .filter((b: any) => b && typeof b.key === 'string')
    .map((b: any) => ({
      key: b.key,
      title: str(b.title) ?? b.key,
      home: num(b.home),
      away: num(b.away),
      lastUpdate: str(b.lastUpdate),
      source: 'oddspapi' as const,
      matchUrl: str(b.matchUrl),
      homeSlip: str(b.homeSlip),
      awaySlip: str(b.awaySlip),
    }))
    .filter((b: BookmakerOdds) => b.home !== null || b.away !== null);
  const bestOf = j.n === 1 || j.n === 3 || j.n === 5 ? j.n : 3;
  return {
    side: j.s,
    bestOf,
    event: {
      id: e.id,
      commenceTime: str(e.commenceTime) ?? '',
      homeTeam: e.homeTeam,
      awayTeam: e.awayTeam,
      bookmakers: books,
    },
  };
}

/** Test alerts (workflow "test" run) open the sheet but never write to the CLV ledger. */
export function isTestEvent(id: string): boolean {
  return id.startsWith('test:');
}
