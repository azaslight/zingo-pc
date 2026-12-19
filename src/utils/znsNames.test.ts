import { renderHook, waitFor } from "@testing-library/react";
import {
  cachedZnsNames,
  lookupZnsNames,
  useZnsNames,
  znsChainSupported,
  znsFullList,
  znsLabel,
  _clearZnsNamesCacheForTests,
} from "./znsNames";
import { ServerChainNameEnum } from "../components/appstate";

jest.mock("../electronBridge");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ipcRenderer } = require("../electronBridge");

const TEST = ServerChainNameEnum.testChainName;
const MAIN = ServerChainNameEnum.mainChainName;
const A = "utest1alice";
const B = "utest1bob";
const C = "utest1carol";

/** Lets pending effects and promise callbacks run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("znsNames", () => {
  beforeEach(() => {
    _clearZnsNamesCacheForTests();
    ipcRenderer.invoke.mockReset();
  });

  describe("labels", () => {
    it.each([
      [undefined, ""],
      [[], ""],
      [["alice"], "alice.zcash"],
      [["alice", "bob"], "alice.zcash +1"],
      [["alice", "bob", "carol"], "alice.zcash +2"],
    ])("znsLabel(%j) === %j", (names, expected) => {
      expect(znsLabel(names as string[] | undefined)).toBe(expected);
    });

    it("writes every name in full", () => {
      expect(znsFullList(["alice", "bob"])).toBe("alice.zcash, bob.zcash");
      expect(znsFullList(undefined)).toBe("");
    });

    it("knows which chains have a registry", () => {
      expect(znsChainSupported(MAIN)).toBe(true);
      expect(znsChainSupported(TEST)).toBe(true);
      expect(znsChainSupported(ServerChainNameEnum.regtestChainName)).toBe(false);
      expect(znsChainSupported(undefined)).toBe(false);
    });
  });

  describe("lookupZnsNames", () => {
    it("asks main once for the addresses, and caches names and no-names alike", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, names: { [A]: ["alice"] } });
      expect(await lookupZnsNames([A, B, A], TEST)).toBe(true);
      expect(ipcRenderer.invoke).toHaveBeenCalledWith("zns:names-for-addresses", [A, B], TEST);
      expect(cachedZnsNames(A, TEST)).toEqual(["alice"]);
      expect(cachedZnsNames(B, TEST)).toEqual([]);

      // Both are answered now, so a second look asks nothing.
      expect(await lookupZnsNames([A, B], TEST)).toBe(false);
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    });

    it("only asks about what is not cached yet", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, names: {} });
      await lookupZnsNames([A], TEST);
      await lookupZnsNames([A, C], TEST);
      expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("zns:names-for-addresses", [C], TEST);
    });

    it("keeps the networks apart", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, names: { [A]: ["alice"] } });
      await lookupZnsNames([A], TEST);
      expect(cachedZnsNames(A, MAIN)).toBeUndefined();
    });

    it("does not cache a failure, so the next screen tries again", async () => {
      ipcRenderer.invoke.mockResolvedValueOnce({ ok: false, reason: "network" });
      expect(await lookupZnsNames([A], TEST)).toBe(false);
      expect(cachedZnsNames(A, TEST)).toBeUndefined();

      ipcRenderer.invoke.mockRejectedValueOnce(new Error("ipc gone"));
      expect(await lookupZnsNames([A], TEST)).toBe(false);
      expect(cachedZnsNames(A, TEST)).toBeUndefined();
    });

    it("asks nothing on a chain without a registry", async () => {
      expect(await lookupZnsNames([A], ServerChainNameEnum.regtestChainName)).toBe(false);
      expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    });

    it("ignores a malformed answer for an address", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, names: { [A]: "alice" } });
      await lookupZnsNames([A], TEST);
      expect(cachedZnsNames(A, TEST)).toEqual([]);
    });
  });

  describe("useZnsNames", () => {
    it("starts empty, then fills in the addresses that have names", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, names: { [A]: ["alice", "zed"] } });
      const { result } = renderHook(() => useZnsNames([A, B, undefined], TEST));
      expect(result.current.size).toBe(0);
      await waitFor(() => expect(result.current.get(A)).toEqual(["alice", "zed"]));
      expect(result.current.has(B)).toBe(false);
    });

    it("does not look again when the same addresses come in a new array", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, names: {} });
      const { rerender } = renderHook(({ list }) => useZnsNames(list, TEST), { initialProps: { list: [A, B] } });
      await waitFor(() => expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1));
      rerender({ list: [B, A] });
      await flush();
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    });

    it("asks nothing without a chain or without addresses", async () => {
      renderHook(() => useZnsNames([A], undefined));
      renderHook(() => useZnsNames([], TEST));
      await flush();
      expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    });
  });
});
