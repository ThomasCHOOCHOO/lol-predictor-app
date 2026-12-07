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

export interface BookLinks {
  matchUrl?: string | null;
  homeSlip?: string | null;
  awaySlip?: string | null;
}

/** Best link for one side at one book, or null when the book has none. */
export function resolveBetLink(bookKey: string, links: BookLinks, side: 'home' | 'away'): BetLink | null {
  const slip = side === 'home' ? links.homeSlip : links.awaySlip;
  if (isBookUrl(bookKey, slip)) return { url: slip.trim(), kind: 'betslip' };
  if (isBookUrl(bookKey, links.matchUrl)) return { url: links.matchUrl.trim(), kind: 'match' };
  const home = ONTARIO_BOOK_HOME[bookKey];
  return home ? { url: home, kind: 'book' } : null;
}

export function betLinkNote(kind: BetLinkKind): string {
  if (kind === 'betslip') return 'Opens the bet slip with this pick. Check the price, enter the stake, confirm at the book.';
  if (kind === 'match') return 'Opens this match at the book. Tap the pick, enter the stake, confirm at the book.';
  return 'No match link in the feed. Opens the book; find the match under Esports > League of Legends.';
}
