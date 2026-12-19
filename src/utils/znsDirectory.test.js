/* eslint-disable @typescript-eslint/no-require-imports */
const {
  createZnsDirectory,
  buildReverseIndex,
  cleanAddresses,
  expirySeconds,
  MAX_ADDRESSES_PER_CALL,
  MAX_ADDRESS_LENGTH,
} = require("../../public/znsDirectory");

const NOW_S = 1_800_000_000;
const UA_ALICE = "utest1alice000000000000000000000000000000000000000000000000000000000000";
const UA_BOB = "utest1bob00000000000000000000000000000000000000000000000000000000000000";
const UA_NOBODY = "utest1nobody000000000000000000000000000000000000000000000000000000000";

// The resolver's records, as `resolve {}` returns them (snake_case).
const reg = (name, address, expires_at = "none") => ({
  name,
  address,
  txid: "00".repeat(32),
  height: 1,
  last_action: "claim",
  expires_at,
});

describe("expirySeconds", () => {
  it.each([
    [{ expires_at: "none" }, null],
    [{ expires_at: "" }, null],
    [{}, null],
    [{ expires_at: "0" }, null],
    [{ expires_at: "garbage" }, null],
    [{ expires_at: "1829098142" }, 1829098142],
    // The SDK's normalized records carry it camelCased.
    [{ expiresAt: "1829098142" }, 1829098142],
  ])("%j -> %s", (input, expected) => {
    expect(expirySeconds(input)).toBe(expected);
  });
});

describe("buildReverseIndex", () => {
  it("maps each address to its names", () => {
    const index = buildReverseIndex([reg("alice", UA_ALICE), reg("bob", UA_BOB)], NOW_S);
    expect(index.get(UA_ALICE)).toEqual(["alice"]);
    expect(index.get(UA_BOB)).toEqual(["bob"]);
    expect(index.has(UA_NOBODY)).toBe(false);
  });

  it("keeps every name of an address that has several, sorted", () => {
    const index = buildReverseIndex([reg("zed", UA_ALICE), reg("alice", UA_ALICE), reg("alice", UA_ALICE)], NOW_S);
    expect(index.get(UA_ALICE)).toEqual(["alice", "zed"]);
  });

  it("drops expired names but keeps ones that never expire or expire later", () => {
    const index = buildReverseIndex(
      [
        reg("old", UA_ALICE, String(NOW_S - 1)),
        reg("edge", UA_ALICE, String(NOW_S)),
        reg("later", UA_ALICE, String(NOW_S + 60)),
        reg("forever", UA_ALICE, "none"),
      ],
      NOW_S,
    );
    expect(index.get(UA_ALICE)).toEqual(["forever", "later"]);
  });

  it("skips records that are not names the protocol allows", () => {
    const index = buildReverseIndex(
      [
        reg("Alice", UA_ALICE), // normalized to lower case, kept
        reg("al.ice", UA_BOB),
        reg("", UA_BOB),
        reg("a".repeat(63), UA_BOB),
        reg("bob", ""),
        { name: 5, address: UA_BOB },
        null,
        "alice",
      ],
      NOW_S,
    );
    expect([...index.entries()]).toEqual([[UA_ALICE, ["alice"]]]);
  });

  it("answers an empty map for anything that is not a list", () => {
    expect(buildReverseIndex(null, NOW_S).size).toBe(0);
    expect(buildReverseIndex({ items: [] }, NOW_S).size).toBe(0);
  });
});

describe("cleanAddresses", () => {
  it("trims, de-duplicates and drops what cannot be an address", () => {
    expect(cleanAddresses([` ${UA_ALICE} `, UA_ALICE, "", 7, null, "x".repeat(MAX_ADDRESS_LENGTH + 1)])).toEqual([
      UA_ALICE,
    ]);
  });

  it("refuses anything but a list", () => {
    expect(cleanAddresses("utest1…")).toBeNull();
    expect(cleanAddresses(undefined)).toBeNull();
  });

  it("caps one call", () => {
    const many = Array.from({ length: MAX_ADDRESSES_PER_CALL + 50 }, (_, i) => `utest1${i}`);
    expect(cleanAddresses(many)).toHaveLength(MAX_ADDRESSES_PER_CALL);
  });
});

describe("createZnsDirectory", () => {
  let clock;
  const now = () => clock;
  beforeEach(() => {
    clock = NOW_S * 1000;
  });

  it("answers only the addresses that have names, and never passes an address to the fetch", async () => {
    const fetchAll = jest.fn().mockResolvedValue([reg("alice", UA_ALICE), reg("bob", UA_BOB)]);
    const dir = createZnsDirectory({ fetchAll, now });
    const answer = await dir.namesFor([UA_ALICE, UA_NOBODY]);
    expect(answer).toEqual({ ok: true, names: { [UA_ALICE]: ["alice"] }, stale: false, fetchedAt: clock });
    // The download is the same for every wallet: it takes no arguments at all.
    expect(fetchAll).toHaveBeenCalledTimes(1);
    expect(fetchAll.mock.calls[0]).toEqual([]);
  });

  it("downloads once for concurrent callers and reuses the list until it is old", async () => {
    const fetchAll = jest.fn().mockResolvedValue([reg("alice", UA_ALICE)]);
    const dir = createZnsDirectory({ fetchAll, now, ttlMs: 1000 });
    await Promise.all([dir.namesFor([UA_ALICE]), dir.namesFor([UA_BOB]), dir.namesFor([UA_ALICE])]);
    expect(fetchAll).toHaveBeenCalledTimes(1);
    clock += 999;
    await dir.namesFor([UA_ALICE]);
    expect(fetchAll).toHaveBeenCalledTimes(1);
    clock += 1;
    await dir.namesFor([UA_ALICE]);
    expect(fetchAll).toHaveBeenCalledTimes(2);
  });

  it("picks up a name registered since the last download", async () => {
    const fetchAll = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([reg("alice", UA_ALICE)]);
    const dir = createZnsDirectory({ fetchAll, now, ttlMs: 1000 });
    expect((await dir.namesFor([UA_ALICE])).names).toEqual({});
    clock += 1000;
    expect((await dir.namesFor([UA_ALICE])).names).toEqual({ [UA_ALICE]: ["alice"] });
  });

  it("reports a network failure when there has never been a list", async () => {
    const fetchAll = jest.fn().mockRejectedValue(new Error("offline"));
    const dir = createZnsDirectory({ fetchAll, now });
    expect(await dir.namesFor([UA_ALICE])).toEqual({ ok: false, reason: "network" });
  });

  it("does not retry a failed download sooner than the retry delay", async () => {
    const fetchAll = jest.fn().mockRejectedValue(new Error("offline"));
    const dir = createZnsDirectory({ fetchAll, now, retryMs: 5000 });
    await dir.namesFor([UA_ALICE]);
    await dir.namesFor([UA_ALICE]);
    expect(fetchAll).toHaveBeenCalledTimes(1);
    clock += 5000;
    await dir.namesFor([UA_ALICE]);
    expect(fetchAll).toHaveBeenCalledTimes(2);
  });

  it("keeps answering from the last good list, marked stale, when a refresh fails", async () => {
    const fetchAll = jest
      .fn()
      .mockResolvedValueOnce([reg("alice", UA_ALICE)])
      .mockRejectedValueOnce(new Error("offline"));
    const dir = createZnsDirectory({ fetchAll, now, ttlMs: 1000 });
    await dir.namesFor([UA_ALICE]);
    clock += 1000;
    const answer = await dir.namesFor([UA_ALICE]);
    expect(answer.ok).toBe(true);
    expect(answer.stale).toBe(true);
    expect(answer.names).toEqual({ [UA_ALICE]: ["alice"] });
  });

  it("treats an answer that is not a list as a failure", async () => {
    const fetchAll = jest.fn().mockResolvedValue({ error: "nope" });
    const dir = createZnsDirectory({ fetchAll, now });
    expect(await dir.namesFor([UA_ALICE])).toEqual({ ok: false, reason: "network" });
  });

  it("refuses input that is not a list without downloading anything", async () => {
    const fetchAll = jest.fn().mockResolvedValue([]);
    const dir = createZnsDirectory({ fetchAll, now });
    expect(await dir.namesFor("utest1…")).toEqual({ ok: false, reason: "invalid-input" });
    expect(fetchAll).not.toHaveBeenCalled();
  });

  it("hands out copies, so a caller cannot change what the next one sees", async () => {
    const dir = createZnsDirectory({ fetchAll: async () => [reg("alice", UA_ALICE)], now });
    const first = await dir.namesFor([UA_ALICE]);
    first.names[UA_ALICE].push("mallory");
    expect((await dir.namesFor([UA_ALICE])).names[UA_ALICE]).toEqual(["alice"]);
  });

  it("requires a fetch function", () => {
    expect(() => createZnsDirectory({})).toThrow(/fetchAll/);
  });
});
