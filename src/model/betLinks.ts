/**
 * Bet links: open the user's own sportsbook at the bet, so placing it is one
 * tap plus the book's own confirm. The app NEVER places a bet, never logs in,
 * never touches a book account. It only opens a URL in the browser / book app
 * after the user taps APPROVE on the Kelly tab (per-bet APPROVE/SKIP).
 *
 * Link priority for one side of one match at one book:
 *   1. betslip: per-outcome deep link from the odds feed (OddsPapi
 *      players["0"].betslip), when the feed gives a URL. Prefills the pick.
 *   2. match:   the match page at the book (OddsPapi fixturePath).
 *   3. book:    the book's Ontario home page (fallback, user finds the match).
 *
 * Every feed URL must be https on that book's own domain, so a bad feed value
 * can never send the user to some other site.
 */

export type BetLinkKind = 'betslip' | 'match' | 'book';

export interface BetLink {
  url: string;
  kind: BetLinkKind;
}

/** Ontario sites for the user's five books (fallback when the feed has no link). */
export const ONTARIO_BOOK_HOME: Record<string, string> = {
  pinnacle: 'https://www.pinnacle.ca/',
  bet365: 'https://www.on.bet365.ca/',
  betway: 'https://betway.ca/',
  betrivers: 'https://on.betrivers.ca/',
  draftkings: 'https://sportsbook.draftkings.com/',
};

/** Domains a feed link for each book may point at (host or any subdomain). */
const BOOK_DOMAINS: Record<string, string[]> = {
  pinnacle: ['pinnacle.ca', 'pinnacle.com'],
  bet365: ['bet365.ca', 'bet365.com'],
  betway: ['betway.ca', 'betway.com'],
  betrivers: ['betrivers.ca', 'betrivers.com'],
  draftkings: ['draftkings.com'],
};

function hostOf(url: string): string | null {
  const m = /^https:\/\/([^/?#:@\s]+)(?::443)?(?:[/?#]|$)/i.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

/** True when url is https and on one of this book's own domains. */
export function isBookUrl(bookKey: string, url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const domains = BOOK_DOMAINS[bookKey];
  if (!domains) return false;
  const host = hostOf(url);
  if (!host) return false;
  return domains.some((d) => host === d || host.endsWith('.' + d));
}

/**
 * OddsPapi returns links for the US / international sites (betway.com,
 * co.betrivers.com, www.bet365.com). Rewrite them to the Ontario site.
 * Checked from Ontario 2026-12-08 on live CS2 matches:
 *   - Betway: same event id. betway.com/g/en/sports/evt/ID -> betway.ca/ca-on/en-ca/sports/event/ID
 *     (opens the match; feed price matched the Ontario page exactly).
 *   - BetRivers (Kambi): same event and outcome ids on on.betrivers.ca. The feed's betslip
 *     template "?coupon={pickType}|OUTCOME|{wagerAmounts}|replace" opens the slip with the
 *     pick added and no stake (verified). Feed price was within 1 cent of Ontario.
 *   - bet365: same hash route on www.on.bet365.ca. Feed price matched Ontario exactly when
 *     logged in (-175/+125), and the rewritten link opened the match (logged in; esports is hidden logged out).
 * Returns null for a URL it cannot place, so the caller falls back.
 */
export function toOntarioUrl(bookKey: string, url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (bookKey === 'betway') {
    if (/^https:\/\/betway\.ca\/ca-on\//i.test(u)) return u;
    const m = /^https:\/\/(?:www\.)?betway\.com\/g\/[a-z-]+\/sports\/evt\/(\d+)/i.exec(u);
    return m ? `https://betway.ca/ca-on/en-ca/sports/event/${m[1]}` : null;
  }
  if (bookKey === 'betrivers') {
    if (/^https:\/\/on\.betrivers\.ca\//i.test(u) && !u.includes('{')) return u;
    const m = /^https:\/\/[a-z]{2}\.betrivers\.com\/\?page=sportsbook#\/?event\/(\d+)(?:\?coupon=[^|]*\|(\d+)\|)?/i.exec(u);
    if (!m) return null;
    const base = `https://on.betrivers.ca/?page=sportsbook#event/${m[1]}`;
    return m[2] ? `${base}?coupon=single|${m[2]}||replace` : base;
  }
  if (bookKey === 'bet365') {
    if (/^https:\/\/www\.on\.bet365\.ca\//i.test(u)) return u;
    const m = /^https:\/\/www\.bet365\.com\/(#\/[A-Z]{2}\/[A-Za-z0-9/]+)$/.exec(u);
    return m ? `https://www.on.bet365.ca/${m[1]}` : null;
  }
  return isBookUrl(bookKey, u) ? u : null;
}

export interface BookLinks {
  matchUrl?: string | null;
  homeSlip?: string | null;
  awaySlip?: string | null;
}

/** Best link for one side at one book, or null when the book has none. */
export function resolveBetLink(bookKey: string, links: BookLinks, side: 'home' | 'away'): BetLink | null {
  const slip = toOntarioUrl(bookKey, side === 'home' ? links.homeSlip : links.awaySlip);
  if (slip && isBookUrl(bookKey, slip)) return { url: slip, kind: 'betslip' };
  const match = toOntarioUrl(bookKey, links.matchUrl);
  if (match && isBookUrl(bookKey, match)) return { url: match, kind: 'match' };
  const home = ONTARIO_BOOK_HOME[bookKey];
  return home ? { url: home, kind: 'book' } : null;
}

export function betLinkNote(kind: BetLinkKind): string {
  if (kind === 'betslip') return 'Opens the bet slip with this pick. Check the price, enter the stake, confirm at the book.';
  if (kind === 'match') return 'Opens this match at the book. Tap the pick, enter the stake, confirm at the book.';
  return 'No match link in the feed. Opens the book; find the match under Esports > League of Legends.';
}
