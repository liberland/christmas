/**
 * Cloudflare Worker: seat reservations for the Grand Christmas Gala.
 * All requests go to one Durable Object, which handles them one at a time, so two people
 * can never take the same seat. See worker/README.md for setup.
 */
import { handle } from './api.js';

export class Seating {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }
  fetch(request) {
    return handle(request, this.env, this.state.storage);
  }
}

export default {
  fetch(request, env) {
    return env.SEATING.get(env.SEATING.idFromName('gala-2026')).fetch(request);
  },
};
