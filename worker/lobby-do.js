// One small object that knows how busy each location is, and which location each player is in
// (a player has one seat across all locations: joining a second one leaves the first).
import { DurableObject } from 'cloudflare:workers';

const STALE_MS = 75_000; // a room that hasn't reported for this long is shown as empty (e.g. after a deploy)

export class LobbyDO extends DurableObject {
  /**
   * A room reports its seat counts, and optionally a player who just joined (claim) or left (release).
   * Returns the location the claiming player was in before, if it's another one.
   */
  async update(locationId, info, { claim, release } = {}) {
    const st = this.ctx.storage;
    await st.put(`room:${locationId}`, { ...info, at: Date.now() });
    if (claim) {
      const prev = await st.get(`seat:${claim}`);
      await st.put(`seat:${claim}`, locationId);
      return prev && prev !== locationId ? prev : null;
    }
    if (release && (await st.get(`seat:${release}`)) === locationId) await st.delete(`seat:${release}`);
    return null;
  }

  /** Live info per location id. */
  async rooms() {
    const now = Date.now();
    const out = {};
    for (const [key, info] of await this.ctx.storage.list({ prefix: 'room:' })) {
      if (now - info.at < STALE_MS) out[key.slice(5)] = info;
    }
    return out;
  }
}
