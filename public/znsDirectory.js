// Zcash names for addresses, answered on this computer.
//
// History wants to say "Sent to alice.zcash" instead of "Sent to u1fk…6gt6".
// The resolver offers `reverse_lookup` for that, but every call would hand it
// one of the user's counterparties: asked for each row of a history, the
// resolver would learn who this wallet pays, and when the wallet looked.
//
// The registry is small (a few hundred names on mainnet, ~140 KB), so the
// whole list is downloaded instead, and the address → names question is
// answered here, from memory. The resolver sees a client fetch the list, the
// same request the SDK already makes every 30 seconds to resolve names
// privately; it never sees an address.
//
// A name is a claim, not an identity: whoever registers a name chooses the
// address it points to, and nothing stops two names from pointing at one
// address. So this module returns every live name for an address, sorted,
// and the UI says "registered as", keeps a saved contact above it, and shows
// all of them in the detail.
//
// Kept out of electron.js so it can be tested without Electron.

const ZNS_NAME_RE = /^[a-z0-9]{1,62}$/;

/** How long a downloaded list answers before it is fetched again. */
const DEFAULT_TTL_MS = 5 * 60 * 1000;
/** A failed download is not retried sooner than this, so a dead network is not hammered. */
const DEFAULT_RETRY_MS = 30 * 1000;
/** One call never asks about more addresses than a long history holds. */
const MAX_ADDRESSES_PER_CALL = 2000;
/** Longer than any Zcash address, unified ones with every receiver included. */
const MAX_ADDRESS_LENGTH = 1024;

/** The registration's expiry in seconds since the epoch, or null when it never expires. */
function expirySeconds(reg) {
  const raw = reg.expires_at ?? reg.expiresAt;
  if (raw === undefined || raw === null || raw === "none" || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Address → its live names, sorted, from the resolver's list of
 * registrations. Entries without a valid name or an address are skipped, and
 * so are expired ones: an expired name may be claimed by someone else next.
 */
function buildReverseIndex(registrations, nowSeconds) {
  const index = new Map();
  if (!Array.isArray(registrations)) return index;
  for (const reg of registrations) {
    if (!reg || typeof reg !== "object") continue;
    const name = typeof reg.name === "string" ? reg.name.trim().toLowerCase() : "";
    const address = typeof reg.address === "string" ? reg.address.trim() : "";
    if (!ZNS_NAME_RE.test(name) || address.length === 0) continue;
    const expires = expirySeconds(reg);
    if (expires !== null && expires <= nowSeconds) continue;
    const names = index.get(address);
    if (names) {
      if (!names.includes(name)) names.push(name);
    } else {
      index.set(address, [name]);
    }
  }
  for (const names of index.values()) names.sort();
  return index;
}

/** The addresses worth looking up: strings of a plausible length, each once. */
function cleanAddresses(addresses) {
  if (!Array.isArray(addresses)) return null;
  const out = new Set();
  for (const a of addresses) {
    if (typeof a !== "string") continue;
    const t = a.trim();
    if (t.length === 0 || t.length > MAX_ADDRESS_LENGTH) continue;
    out.add(t);
    if (out.size >= MAX_ADDRESSES_PER_CALL) break;
  }
  return [...out];
}

/**
 * A directory for one network.
 *
 * `fetchAll` downloads every registration (an array of the resolver's
 * records). The list is kept for `ttlMs`; when a refresh fails the last good
 * list keeps answering, marked stale, rather than names vanishing from the
 * history because the network blinked.
 */
function createZnsDirectory({ fetchAll, ttlMs = DEFAULT_TTL_MS, retryMs = DEFAULT_RETRY_MS, now = Date.now }) {
  if (typeof fetchAll !== "function") throw new Error("createZnsDirectory: fetchAll is required");
  let index = null;
  let fetchedAt = 0;
  let failedAt = 0;
  let inflight = null;

  function refresh() {
    inflight ??= Promise.resolve()
      .then(() => fetchAll())
      .then((registrations) => {
        if (!Array.isArray(registrations)) throw new Error("ZNS: the name list is not a list");
        index = buildReverseIndex(registrations, Math.floor(now() / 1000));
        fetchedAt = now();
        failedAt = 0;
      })
      .catch((error) => {
        failedAt = now();
        throw error;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  /** Makes sure a list is at hand. Resolves to "fresh", "stale", or throws when there is none. */
  async function ensure() {
    const t = now();
    if (index && t - fetchedAt < ttlMs) return "fresh";
    const mayRetry = failedAt === 0 || t - failedAt >= retryMs;
    if (mayRetry || inflight) {
      try {
        await refresh();
        return "fresh";
      } catch (error) {
        if (index) return "stale";
        throw error;
      }
    }
    if (index) return "stale";
    throw new Error("ZNS: the name list could not be downloaded");
  }

  /**
   * Live names for each address that has any. Addresses with none are left
   * out, so the answer is as small as the matches.
   */
  async function namesFor(addresses) {
    const wanted = cleanAddresses(addresses);
    if (wanted === null) return { ok: false, reason: "invalid-input" };
    let freshness;
    try {
      freshness = await ensure();
    } catch {
      return { ok: false, reason: "network" };
    }
    const names = {};
    for (const a of wanted) {
      const found = index.get(a);
      if (found) names[a] = [...found];
    }
    return { ok: true, names, stale: freshness === "stale", fetchedAt };
  }

  return { namesFor, _size: () => (index ? index.size : 0) };
}

module.exports = {
  createZnsDirectory,
  buildReverseIndex,
  cleanAddresses,
  expirySeconds,
  DEFAULT_TTL_MS,
  MAX_ADDRESSES_PER_CALL,
  MAX_ADDRESS_LENGTH,
};
