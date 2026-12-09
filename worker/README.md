# Seating service (seat reservations)

A small Cloudflare Worker that powers the seat plan on the ticket card:

- 6 rows × 8 chairs (48). Row A, facing the stage, is VIP ($200, its own Stripe link).
- Anyone can see which chairs are free, reserved or sold.
- Picking a chair and a ticket **holds** it for 24 hours. The ticket buttons then change to
  **Pay** and **Give up reservation**.
- Stripe tells the service when a hold is paid (webhook). The chair becomes **sold**.
- At most 3 unpaid holds per IP address, so one person cannot block the room.

Until `seating.apiUrl` is set in `src/data/event.ts`, the page has no seat plan and the
ticket buttons link straight to Stripe, as before. The page also falls back to the plain buttons
whenever the service cannot be reached.

The service runs on Cloudflare's free plan: Workers plus a SQLite-backed Durable Object.

## Set up (once)

1. **Cloudflare:** create a free account. Then, from this folder:

   ```bash
   npx wrangler login
   npx wrangler deploy
   ```

   The deploy prints the address, e.g. `https://christmas-seating.<account>.workers.dev`.

2. **Secrets:**

   ```bash
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler secret put IP_SALT
   ```

   Use a long random string for each.

3. **Stripe, VIP link:** create a Payment Link for "VIP Seat" at **$200 USD** (quantity 1).
   Set its URL as `VIP_PAYMENT_URL` in `wrangler.toml` and deploy again. Until then, VIP chairs
   are shown but cannot be booked.

4. **Stripe, webhook:** in Developers → Webhooks, add an endpoint at
   `https://<worker address>/stripe/webhook` for the events `checkout.session.completed`
   and `checkout.session.async_payment_succeeded`. Copy its signing secret into the Worker:

   ```bash
   npx wrangler secret put STRIPE_WEBHOOK_SECRET
   ```

5. **Website:** set `seating.apiUrl` in `src/data/event.ts` to the Worker address and merge.

## Prices and links

Ticket amounts and Stripe links are in `src/config.js`. A seat is confirmed only if Stripe
reports at least that amount in USD. If someone pays the wrong amount, or pays after their
hold lapsed and someone else took the chair, the payment is listed under `conflicts` in the
admin view, to resolve by hand (e.g. refund or another chair).

## For the organisers

```bash
# who holds or bought which chair (e-mail from Stripe), and any conflicts
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<worker address>/admin

# free a chair, e.g. after a refund
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"seat":"C4"}' https://<worker address>/admin/release
```

## Tests

`npm test` (repository root) runs `worker/test/` and drives the real service through the
page in a browser.
