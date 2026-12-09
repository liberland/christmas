# Seating service (seat reservations)

A small Cloudflare Worker behind the seat plan on the ticket card.
It runs at **https://christmas-seating.justice-552.workers.dev**.

- 6 rows × 8 chairs (48). Row A, facing the stage, is for the speakers (seated by the organisers);
  row B is VIP ($200).
- Everyone can see which chairs are free, reserved or sold.
- Picking a chair and then a ticket **reserves** the chair for 24 hours. The buttons change to
  **Pay** and **Give up reservation**.
- **Pay** opens the same Stripe link as the plain ticket buttons, unchanged. The service is not
  connected to Stripe. It only remembers which ticket was chosen for the chair and when
  "Pay" was clicked.
- An organiser confirms a chair once they see the payment. Unconfirmed reservations lapse after
  24 hours.
- At most 3 unpaid reservations per IP address, so one person cannot block the room.

The page falls back to the plain ticket buttons whenever the service cannot be reached.
Setting `seating.apiUrl` to `null` in `src/data/event.ts` switches the seat plan off.

## For the organisers: the admin page

Open **https://christmas-seating.justice-552.workers.dev/admin** and enter the admin token.
Each row is one reservation: the chair, the ticket chosen, whether and when "Pay" was clicked,
and when it lapses. When the matching payment shows up in Stripe, press **Confirm paid**.
**Free seat** releases a chair, e.g. after a refund.

## VIP chairs

The VIP row (B) is on sale only once a payment link for the VIP ticket ($200) exists. Put it in
`VIP_PAYMENT_URL` in `wrangler.toml` and deploy again. Until then, VIP chairs are shown as
"on sale soon".

## Deploy / change

From this folder, with a Cloudflare API token from the "Edit Cloudflare Workers" template:

```bash
CLOUDFLARE_ACCOUNT_ID=5526c71803b86a6efa3e40edc15da55b npx wrangler deploy
```

The secrets are already set: `ADMIN_TOKEN` (the password of the admin page) and `IP_SALT`.
To replace one, run `npx wrangler secret put NAME`. Layout, hold time and the per-IP limit
are in `src/config.js`, along with the ticket links and prices.

## Tests

`npm test` at the repository root runs `worker/test/` and drives the real service through
the page in a browser.
