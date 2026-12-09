/**
 * Browser client for the seating service in worker/ (see worker/README.md).
 * The service address comes from `event.seating.apiUrl`, or VITE_SEATING_API at build time.
 * With neither set, the page has no seat map and the ticket buttons link straight to Stripe.
 */
import { event } from '../data/event';

export type SeatState = 'free' | 'held' | 'sold';
export interface Seat {
  id: string;
  vip: boolean;
  state: SeatState;
  /** Shown publicly: the name a guest chose to show, or an organiser gave (speakers). */
  name?: string;
  speaker?: boolean;
}
export interface SeatMap {
  layout: { rows: number; cols: number; vipRows: string[]; aisleAfter: number };
  seats: Seat[];
  counts: { total: number; held: number; sold: number; free: number };
  vip: { available: boolean; price: number };
  holdHours: number;
}
export type TicketKey = 'general' | 'eresident' | 'citizen' | 'vip';
export interface Hold {
  holdId: string;
  seat: string;
  ticket: TicketKey;
  status: 'held' | 'sold' | 'released' | 'expired';
  expiresAt: number;
  payUrl: string | null;
  auto?: boolean;
}

const fromEnv = import.meta.env?.VITE_SEATING_API as string | undefined;
export const SEATING_API: string | null = (fromEnv || event.seating.apiUrl || '').replace(/\/+$/, '') || null;

export class SeatingError extends Error {}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SEATING_API}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new SeatingError('network');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new SeatingError((data as { error?: string }).error || 'generic');
  return data as T;
}

export const getSeats = () => call<SeatMap>('GET', '/seats');
export const createHold = (seat: string, ticket: TicketKey, name?: string) => call<Hold>('POST', '/holds', { seat, ticket, name: name?.trim() || undefined });
/** Ticket bought without choosing a seat: the service reserves a random free one (not VIP). */
export const autoHold = (ticket: TicketKey) => call<Hold>('POST', '/holds', { ticket, auto: true });
export const getHold = (id: string) => call<Hold>('GET', `/holds/${encodeURIComponent(id)}`);
export const releaseHold = (id: string) => call<Hold>('DELETE', `/holds/${encodeURIComponent(id)}`);

/** Records on the seating service that "Pay" was clicked. Nothing is sent to Stripe; the link opens as always. */
export function notePayClick(id: string) {
  fetch(`${SEATING_API}/holds/${encodeURIComponent(id)}/pay`, { method: 'POST', keepalive: true }).catch(() => {});
}

/* The hold id is the only proof that a reservation is yours; it is kept in this browser only. */
const KEY = 'gala-seat-hold';
export function savedHoldId(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function saveHoldId(id: string | null) {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the hold still works until the page is closed */
  }
}
