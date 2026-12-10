/**
 * Seating for the Grand Christmas Gala: 6 rows × 8 chairs. Row A faces the stage (speakers);
 * row B is VIP. `vipRows` lists the VIP row letters.
 * Change the layout here only before any seat is sold.
 */
export const LAYOUT = { rows: 6, cols: 8, vipRows: ['B'], aisleAfter: 4 };

/** How long a reservation is held before it lapses (unless paid). */
export const HOLD_MS = 24 * 60 * 60 * 1000;

/** Most seats that can be held (unpaid) at once from one IP address. */
export const MAX_HOLDS_PER_IP = 3;

/**
 * Ticket types and their Stripe Payment Links. The service never talks to Stripe: it only
 * remembers which ticket a person chose for their seat and sends them to that plain link.
 * Organisers confirm a seat by hand once they see the payment (worker/README.md).
 * The VIP link is set with the VIP_PAYMENT_URL variable, as it does not exist yet.
 */
/** Last moment of the citizen and e-resident prices (Monday 14 December 2026, end of day, Prague). Keep in step with src/data/event.ts. */
export const DISCOUNT_UNTIL = Date.parse('2026-12-14T23:59:59+01:00');

export const TICKETS = {
  general: { price: 100, url: 'https://buy.stripe.com/14A28q5fgdOb0B07d6a3u0a' },
  eresident: { price: 50, url: 'https://buy.stripe.com/eVq28qePQ5hF5Vk2WQa3u0c', until: DISCOUNT_UNTIL },
  citizen: { price: 0, url: 'https://buy.stripe.com/28EcN47no4dB1F4692a3u0b', until: DISCOUNT_UNTIL },
  vip: { price: 200, url: null },
};
