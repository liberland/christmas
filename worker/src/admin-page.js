/** Organisers' page at /admin: every reservation, the ticket chosen, and Confirm / Free buttons. */
export const ADMIN_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Gala seating · admin</title>
<style>
  :root { color-scheme: light dark; --bg: #fbf7ef; --fg: #241a17; --muted: #6d5f57; --line: #e3d7c3; --accent: #7a2433; --ok: #1f6b45; }
  @media (prefers-color-scheme: dark) { :root { --bg: #15110f; --fg: #f3ece2; --muted: #b2a59a; --line: #3a302b; --accent: #e3a3ad; --ok: #7fd3a4; } }
  body { margin: 0; padding: 24px 16px 60px; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 1100px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  p { color: var(--muted); margin: 4px 0 16px; }
  form, .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 16px; }
  input, select { font: inherit; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; }
  button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--accent); background: transparent; color: var(--accent); cursor: pointer; }
  button.ok { border-color: var(--ok); color: var(--ok); }
  .wrap { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; min-width: 760px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
  .s-sold { color: var(--ok); font-weight: 600; }
  .s-held { color: var(--accent); font-weight: 600; }
  .s-expired, .s-released { color: var(--muted); }
  #err { color: var(--accent); }
</style>
</head>
<body>
<main>
  <h1>Grand Christmas Gala · seat reservations</h1>
  <p>Names typed by guests (or given here) are shown publicly on the seat plan. Each row is one reservation: the seat, the ticket the person chose, and whether they clicked “Pay”. “Auto-assigned” means they bought without choosing a seat and got a random free one. Seats paid through the “Pay” button are confirmed automatically when Stripe reports the payment (once the Stripe webhook is set up, see worker/README.md); every payment Stripe reports is listed under <b>Payments from Stripe</b>. Otherwise, when you see the matching payment in Stripe, press <b>Confirm paid</b>. Unconfirmed reservations lapse after 24 hours.</p>
  <form id="login"><input id="token" type="password" placeholder="Admin token" autocomplete="current-password" required><button>Open</button></form>
  <div class="bar" hidden id="bar"><span id="counts"></span><select id="filter"><option value="">All</option><option value="held">Reserved (unpaid)</option><option value="sold">Sold</option><option value="ended">Lapsed / given up</option></select><button type="button" id="reload">Refresh</button><span id="err" role="alert"></span></div>
  <form class="bar" hidden id="assign"><b>Give a seat to someone:</b><input id="a-seat" placeholder="Seat, e.g. A3" size="8" required><input id="a-name" placeholder="Name"><select id="a-ticket"><option value="speaker">Speaker</option><option value="guest">Guest</option><option value="reserved">Hold back (e.g. awaiting payment)</option></select><label><input type="checkbox" id="a-show"> show name on the public plan</label><button>Assign</button></form>
  <div class="wrap" id="paywrap" hidden><h2 style="font-size:17px;margin:8px 0">Payments from Stripe</h2><table id="paytable"><thead><tr><th>Paid</th><th>Name</th><th>E-mail</th><th>Ticket</th><th>Seat</th></tr></thead><tbody></tbody></table><h2 style="font-size:17px;margin:20px 0 8px">Reservations</h2></div>
  <div class="wrap"><table hidden id="table"><thead><tr><th>Seat</th><th>Name</th><th>Ticket</th><th>Status</th><th>Reserved</th><th>Clicked “Pay”</th><th>Lapses</th><th></th></tr></thead><tbody></tbody></table></div>
</main>
<script>
  const $ = (s) => document.querySelector(s);
  let token = sessionStorage.getItem('gala-admin') || '';
  const names = { general: 'General $100', eresident: 'E-Resident $50', citizen: 'Citizen (free)', vip: 'VIP $200', speaker: 'Speaker', guest: 'Guest (assigned)', reserved: 'Held back by organisers' };
  const when = (t) => (t ? new Date(t).toLocaleString() : '—');
  async function api(path, body) {
    const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || r.status);
    return d;
  }
  async function load() {
    $('#err').textContent = '';
    try {
      const d = await api('/admin/data');
      sessionStorage.setItem('gala-admin', token);
      $('#login').hidden = true; $('#bar').hidden = false; $('#assign').hidden = false; $('#table').hidden = false;
      $('#counts').textContent = d.counts.sold + ' sold · ' + d.counts.held + ' reserved · ' + (d.counts.total - d.counts.sold - d.counts.held) + ' free of ' + d.counts.total;
      const pb = $('#paytable tbody'); pb.textContent = '';
      $('#paywrap').hidden = !d.payments.length;
      for (const p of d.payments) {
        const tr = document.createElement('tr');
        [when(p.at), p.name || '—', p.email || '—', names[p.ticket] || (p.amount / 100) + ' ' + (p.currency || ''), p.seat ? p.seat + ' (confirmed automatically)' : 'no seat — ' + (p.how || 'no matching reservation; give a seat below')].forEach((c, i) => { const td = document.createElement('td'); td.textContent = c; if (i === 4) td.className = p.seat ? 's-sold' : 's-held'; tr.append(td); });
        pb.append(tr);
      }
      const f = $('#filter').value;
      const rows = d.holds.filter((h) => !f || (f === 'ended' ? h.status === 'expired' || h.status === 'released' : h.status === f));
      const tb = $('tbody'); tb.textContent = '';
      for (const h of rows) {
        const tr = document.createElement('tr');
        const cells = [h.seat + (h.vip ? ' (VIP)' : '') + (h.auto ? ' · auto-assigned' : ''), h.name || '—', names[h.ticket] || h.ticket, h.status + (h.paidViaStripe ? ' (Stripe)' : ''), when(h.reservedAt), h.payClicks ? when(h.payClickedAt) + (h.payClicks > 1 ? ' (' + h.payClicks + '×)' : '') : 'no', when(h.expiresAt)];
        cells.forEach((c, i) => { const td = document.createElement('td'); td.textContent = c; if (i === 3) td.className = 's-' + h.status; tr.append(td); });
        const td = document.createElement('td');
        const act = (label, path, cls, ask) => { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = async () => { if (ask && !confirm(ask)) return; try { await api('/' + path, { seat: h.seat, holdId: h.holdId }); load(); } catch (e) { $('#err').textContent = e.message; } }; td.append(b, ' '); };
        if (h.status !== 'sold') act('Confirm paid', 'admin/confirm', 'ok', h.status === 'held' ? '' : 'This reservation has lapsed. Confirm seat ' + h.seat + ' as paid anyway (if it is still free)?');
        if (h.status === 'held' || h.status === 'sold') act('Free seat', 'admin/release', '', 'Free seat ' + h.seat + '?');
        tr.append(td); tb.append(tr);
      }
    } catch (e) {
      if (e.message === 'forbidden') { sessionStorage.removeItem('gala-admin'); $('#login').hidden = false; $('#err').textContent = ''; alert('Wrong admin token.'); }
      else $('#err').textContent = 'Error: ' + e.message;
    }
  }
  $('#login').onsubmit = (e) => { e.preventDefault(); token = $('#token').value.trim(); load(); };
  $('#assign').onsubmit = async (e) => { e.preventDefault(); try { await api('/admin/assign', { seat: $('#a-seat').value.trim().toUpperCase(), name: $('#a-name').value, ticket: $('#a-ticket').value, showName: $('#a-show').checked }); $('#assign').reset(); load(); } catch (err) { $('#err').textContent = 'Error: ' + err.message; } };
  $('#reload').onclick = load; $('#filter').onchange = load;
  if (token) load();
  setInterval(() => token && !$('#bar').hidden && load(), 60000);
</script>
</body>
</html>`;
