// Zcash names for the addresses on screen — renderer side.
//
// Main answers from a downloaded copy of the whole registry
// (public/znsDirectory.js), so asking about an address here sends that
// address nowhere. This module batches the addresses a screen shows into one
// IPC call and keeps the answers for a few minutes, the "no name" answers
// included, so scrolling a long history does not ask about the same address
// twice.

import { useEffect, useMemo, useState } from "react";
import { ServerChainNameEnum } from "../components/appstate";
import { ipcRenderer } from "../electronBridge";

const CACHE_TTL_MS = 5 * 60 * 1000;

type CacheEntry = { names: string[]; expiresAt: number };
const cache: Map<string, CacheEntry> = new Map();
const listeners: Set<() => void> = new Set();

export type ZnsNamesResult =
  | { ok: true; names: Record<string, string[]>; stale?: boolean }
  | { ok: false; reason: "network" | "unsupported-chain" | "invalid-input" };

const keyOf = (chain: string, address: string): string => `${chain}:${address}`;

/** True for the chains the registry exists on. */
export const znsChainSupported = (chain: ServerChainNameEnum | string | undefined): boolean =>
  chain === ServerChainNameEnum.mainChainName || chain === ServerChainNameEnum.testChainName;

/** The names cached for an address, or undefined when it was never looked up or the answer is old. */
export function cachedZnsNames(address: string, chain: ServerChainNameEnum | string): string[] | undefined {
  const entry = cache.get(keyOf(chain, address));
  return entry && entry.expiresAt > Date.now() ? entry.names : undefined;
}

/**
 * Looks up the addresses not already cached, in one call. Resolves to
 * whether anything new was learned. Failures are not cached, so the next
 * screen that asks tries again.
 */
export async function lookupZnsNames(addresses: string[], chain: ServerChainNameEnum | string): Promise<boolean> {
  if (!znsChainSupported(chain)) return false;
  const wanted = [...new Set(addresses.filter((a) => !!a && cachedZnsNames(a, chain) === undefined))];
  if (wanted.length === 0) return false;
  let result: ZnsNamesResult;
  try {
    result = await ipcRenderer.invoke("zns:names-for-addresses", wanted, chain);
  } catch {
    return false;
  }
  if (!result?.ok) return false;
  const expiresAt = Date.now() + CACHE_TTL_MS;
  for (const a of wanted) {
    const names = Array.isArray(result.names?.[a]) ? result.names[a] : [];
    cache.set(keyOf(chain, a), { names, expiresAt });
  }
  listeners.forEach((l) => l());
  return true;
}

/**
 * What a row shows for an address's names: the first, with how many more
 * there are, as "alice.zcash" or "alice.zcash +1". Empty when there are none.
 */
export function znsLabel(names: readonly string[] | undefined): string {
  if (!names || names.length === 0) return "";
  const first = `${names[0]}.zcash`;
  return names.length > 1 ? `${first} +${names.length - 1}` : first;
}

/** Every name, written in full: "alice.zcash, bob.zcash". */
export const znsFullList = (names: readonly string[] | undefined): string =>
  (names ?? []).map((n) => `${n}.zcash`).join(", ");

/**
 * Names for the given addresses, by address. Starts empty and fills in when
 * the lookup answers; addresses without a name are not in the map.
 */
export function useZnsNames(
  addresses: readonly (string | undefined)[],
  chain: ServerChainNameEnum | string | undefined,
): ReadonlyMap<string, string[]> {
  const [version, setVersion] = useState<number>(0);
  // A stable key, so a new array with the same addresses does not look again.
  const key = useMemo(() => [...new Set(addresses.filter((a): a is string => !!a))].sort().join("\n"), [addresses]);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);

  useEffect(() => {
    if (!chain || !znsChainSupported(chain) || key === "") return;
    lookupZnsNames(key.split("\n"), chain);
  }, [key, chain]);

  return useMemo(() => {
    const out = new Map<string, string[]>();
    if (!chain || key === "") return out;
    for (const a of key.split("\n")) {
      const names = cachedZnsNames(a, chain);
      if (names && names.length > 0) out.set(a, names);
    }
    return out;
    // `version` re-reads the cache when a lookup lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, chain, version]);
}

/** Test-only: drop all cached entries. */
export function _clearZnsNamesCacheForTests(): void {
  cache.clear();
}
