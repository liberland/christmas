/** Stripe webhook signatures (https://docs.stripe.com/webhooks#verify-manually), with Web Crypto. */
const enc = (s) => new TextEncoder().encode(s);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc(msg)));
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function verifyStripeSignature(payload, header, secret, nowMs, toleranceSec = 300) {
  if (!header || !secret) return false;
  let t = null;
  const v1 = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') t = v;
    else if (k === 'v1' && v) v1.push(v);
  }
  if (!t || !v1.length || Math.abs(nowMs / 1000 - Number(t)) > toleranceSec) return false;
  const expected = await hmac(secret, `${t}.${payload}`);
  return v1.some((s) => same(s, expected));
}

/** For tests: the header Stripe would send. */
export async function signStripePayload(payload, secret, tSec) {
  return `t=${tSec},v1=${await hmac(secret, `${tSec}.${payload}`)}`;
}

export async function sha256(s) {
  return hex(await crypto.subtle.digest('SHA-256', enc(s)));
}
