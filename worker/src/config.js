/**
 * Seating for the Grand Christmas Gala: 6 rows × 8 chairs. Row A faces the stage and is VIP.
 * Change the layout here only before any seat is sold.
 */
export const LAYOUT = { rows: 6, cols: 8, vipRows: 1, aisleAfter: 4 };

/** How long a reservation is held before it lapses (unless paid). */
export const HOLD_MS = 24 * 60 * 60 * 1000;

/** Most seats that can be held (unpaid) at once from one IP address. */
export const MAX_HOLDS_PER_IP = 3;

export const CURRENCY = 'usd';

/**
 * Ticket types. `amount` is in cents and is what Stripe must report as paid before a seat is
 * confirmed. `url` is the Stripe Payment Link; the VIP link is set with the VIP_PAYMENT_URL
 * variable (see worker/README.md) because it does not exist yet.
 */
export const TICKETS = {
  general: { amount: 10000, url: 'https://buy.stripe.com/14A28q5fgdOb0B07d6a3u0a' },
  eresident: { amount: 5000, url: 'https://buy.stripe.com/eVq28qePQ5hF5Vk2WQa3u0c' },
  citizen: { amount: 0, url: 'https://buy.stripe.com/28EcN47no4dB1F4692a3u0b' },
  vip: { amount: 20000, url: null },
};
