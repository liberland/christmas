# Seating service (seat reservations)

A small Cloudflare Worker behind the seat plan on the ticket card.
It runs at **https://christmas-seating.justice-552.workers.dev**.

- 6 rows × 8 chairs (48). Row A, facing the stage, is for the speakers (seated by the organisers);
  row B is VIP ($200).
- Everyone can see which chairs are free, reserved or sold.
- Picking a chair and then a ticket **reserves** the chair for 24 hours. The buttons change to
  **Pay** and **Give up reservation**.
- **Pay** opens the same Stripe Payment Link as the plain ticket buttons, with the reservation's
  reference added (`?client_reference_id=…`). When the checkout is paid, Stripe calls the
  service's webhook and the chair is **sold automatically**.
- A ticket bought without choosing a chair gets a random free one; its payment is matched when
  it is the only open reservation of that ticket type, otherwise an organiser assigns it.
- An organiser can still confirm a chair by hand. Unconfirmed reservations lapse after 24 hours.
- At most 3 unpaid reservations per IP address, so one person cannot block the room.

The page falls back to the plain ticket buttons whenever the service cannot be reached.
Setting `seating.apiUrl` to `null` in `src/data/event.ts` switches the seat plan off.

## For the organisers: the admin page

Open **https://christmas-seating.justice-552.workers.dev/admin** and enter the admin token.
Each row is one reservation: the chair, the ticket chosen, whether and when "Pay" was clicked,
and when it lapses. **Payments from Stripe** lists every payment Stripe reported (name, e-mail,
ticket, and the chair it confirmed, or "no seat" when it could not be matched). For anything
not confirmed automatically, press **Confirm paid** when the payment shows up in Stripe.
**Free seat** releases a chair, e.g. after a refund.

## Stripe webhook (one-time setup, by someone with access to the Stripe account)

1. Stripe Dashboard → **Developers → Webhooks** (Workbench → Webhooks) → **Add destination / Add endpoint**.
2. Endpoint URL: `https://christmas-seating.justice-552.workers.dev/stripe/webhook`
3. Events: `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
4. Save, then reveal the endpoint's **Signing secret** (`whsec_…`).
5. Put it in the Worker as the secret `STRIPE_WEBHOOK_SECRET`: Cloudflare Dashboard → Workers &
   Pages → **christmas-seating** → Settings → Variables and Secrets → Add → type *Secret*
   (or `npx wrangler secret put STRIPE_WEBHOOK_SECRET` here). Never paste it into a chat or a file.

Until the secret is set the webhook answers 503 and nothing changes: confirming by hand still works.
Stripe resends a failed webhook for up to 3 days, so payments made before the setup are not
reported; confirm those by hand.

## VIP chairs

The VIP row (B) is on sale only once a payment link for the VIP ticket ($200) exists. Put it in
`VIP_PAYMENT_URL` in `wrangler.toml` and deploy again. Until then, VIP chairs are shown as
"on sale soon".

## Deploy / change

From this folder, with a Cloudflare API token from the "Edit Cloudflare Workers" template:

```bash
CLOUDFLARE_ACCOUNT_ID=5526c71803b86a6efa3e40edc15da55b npx wrangler deploy
```

The secrets are already set: `ADMIN_TOKEN` (the password of the admin page) and `IP_SALT`;
`STRIPE_WEBHOOK_SECRET` once the Stripe webhook is set up (above).
To replace one, run `npx wrangler secret put NAME`. Layout, hold time and the per-IP limit
are in `src/config.js`, along with the ticket links and prices.

## Tests

`npm test` at the repository root runs `worker/test/` and drives the real service through
the page in a browser.
