import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, server } from "../src/lib/chain";
import { checkLeaves, fetchLeaves, fetchLeavesApi, randomField, treeRoots, type ChainTree, type Leaf } from "../src/lib/zk";

// Real committed events of the testnet claimer in proofs/zk.json, as the backend stores them.
const fx = JSON.parse(readFileSync(resolve(ROOT, "backend/test/fixtures/zk-claimer-events.json"), "utf8"));
const zk = JSON.parse(readFileSync(resolve(ROOT, "proofs/zk.json"), "utf8"));
const CLAIMER: string = fx.claimer;
const real: Leaf[] = (fx.events as any[])
  .filter((e) => scValToNative(xdr.ScVal.fromXDR(e.topic[0], "base64")) === "committed")
  .map((e) => {
    const v = scValToNative(xdr.ScVal.fromXDR(e.value, "base64")) as { index: number; leaf: Uint8Array; root: Uint8Array };
    const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    return { index: Number(v.index), leaf: hex(v.leaf), root: hex(v.root), ledger: Number(e.ledger), txHash: e.txHash };
  });
const chain: ChainTree = { nextIndex: 3, latestRoot: zk.zk.root };

/** n synthetic leaves with roots from zkwit, as an honest index would store them. */
function synthetic(n: number): Leaf[] {
  const leaves = Array.from({ length: n }, () => randomField());
  const roots = treeRoots(leaves);
  return leaves.map((leaf, index) => ({ index, leaf, root: roots[index]!, ledger: 100 + index, txHash: "ab".repeat(32) }));
}

/** A stand-in for GET /v1/zk/leaves that pages like the backend; `mutate` plays a lying API. */
function fakeApi(claimer: string, leaves: Leaf[], mutate: (page: any) => any = (p) => p) {
  const calls: string[] = [];
  const srv = Bun.serve({
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      calls.push(u.pathname + u.search);
      if (u.pathname !== "/v1/zk/leaves") return new Response("{}", { status: 404 });
      const from = Number(u.searchParams.get("from") ?? 0);
      const limit = Number(u.searchParams.get("limit") ?? 1000);
      const page = leaves.slice(from, from + limit);
      return Response.json(mutate({ claimer, leaves: page, nextIndex: from + page.length }));
    },
  });
  return { url: `http://127.0.0.1:${srv.port}`, calls, stop: () => srv.stop(true) };
}

describe("treeRoots recomputes the claimer's on-chain roots", () => {
  test("the three testnet leaves give the three recorded roots, ending at the root the claim proved", () => {
    expect(real.map((l) => l.index)).toEqual([0, 1, 2]);
    expect(treeRoots(real.map((l) => l.leaf))).toEqual(real.map((l) => l.root));
    expect(real[2]!.root).toBe(zk.zk.root);
  });
});

describe("checkLeaves", () => {
  test("accepts the real tree", () => {
    expect(() => checkLeaves(real, chain, "api")).not.toThrow();
  });

  test("a swapped leaf no longer matches its stored root", () => {
    const bad = real.map((l, i) => (i === 1 ? { ...l, leaf: randomField() } : l));
    expect(() => checkLeaves(bad, chain, "api")).toThrow(/leaf 1 root/);
  });

  test("a consistent fake tree (roots recomputed by the liar) fails on the chain's latest_root", () => {
    const fake = synthetic(3);
    expect(() => checkLeaves(fake, chain, "api")).toThrow(/not the claimer's latest_root/);
  });

  test("a dropped leaf, a missing index or an extra leaf is refused", () => {
    expect(() => checkLeaves(real.slice(0, 2), chain, "api")).toThrow(/2 leaves, the claimer holds 3/);
    expect(() => checkLeaves([real[0]!, real[2]!], chain, "api")).toThrow(/leaf 1 is missing/);
    const extra = synthetic(4);
    expect(() => checkLeaves(extra, chain, "api")).toThrow(/4 leaves, the claimer holds 3/);
  });

  test("reordered leaves are refused", () => {
    const swapped = [real[1]!, real[0]!, real[2]!].map((l, index) => ({ ...l, index }));
    expect(() => checkLeaves(swapped, chain, "api")).toThrow(/root/);
  });

  test("an empty tree matches only an empty claimer", () => {
    expect(() => checkLeaves([], { nextIndex: 0, latestRoot: null }, "api")).not.toThrow();
    expect(() => checkLeaves([], chain, "api")).toThrow();
  });
});

describe("fetchLeavesApi", () => {
  test("pages past 1,000 leaves and returns them in index order", async () => {
    const many = synthetic(1001);
    const api = fakeApi(CLAIMER, many);
    try {
      const got = await fetchLeavesApi(api.url, CLAIMER);
      expect(got).toEqual(many);
      expect(api.calls).toEqual(["/v1/zk/leaves?from=0&limit=1000", "/v1/zk/leaves?from=1000&limit=1000"]);
      expect(() => checkLeaves(got, { nextIndex: 1001, latestRoot: many[1000]!.root }, "api")).not.toThrow();
    } finally {
      api.stop();
    }
  });

  test("another claimer, malformed leaves or a nextIndex that skips are refused", async () => {
    for (const [mutate, msg] of [
      [(p: any) => ({ ...p, claimer: zk.contracts.tripwire }), /serves claimer/],
      [(p: any) => ({ ...p, leaves: p.leaves.map((l: Leaf) => ({ ...l, leaf: "zz" })) }), /malformed leaf/],
      [(p: any) => ({ ...p, nextIndex: p.nextIndex + 5 }), /nextIndex/],
    ] as const) {
      const api = fakeApi(CLAIMER, real, mutate);
      try {
        await expect(fetchLeavesApi(api.url, CLAIMER)).rejects.toThrow(msg);
      } finally {
        api.stop();
      }
    }
  });
});

describe("fetchLeaves: RPC, else the API, never unchecked", () => {
  const original = { getHealth: server.getHealth, getEvents: server.getEvents };
  const DEPLOY = 6482334;
  let rpcCalls = 0;
  beforeAll(() => {
    Object.assign(server, {
      getEvents: async () => {
        rpcCalls++;
        throw new Error("RPC getEvents should not be called");
      },
    });
  });
  afterEach(() => {
    rpcCalls = 0;
  });
  afterAll(() => Object.assign(server, original));
  const retention = (oldestLedger: number) => Object.assign(server, { getHealth: async () => ({ status: "healthy", latestLedger: oldestLedger + 120_960, oldestLedger }) });
  const tree = async () => chain;

  test("past RPC retention without DECOY_API: a clear error, no guess", async () => {
    retention(DEPLOY + 200_000);
    await expect(fetchLeaves(CLAIMER, DEPLOY, { api: undefined, tree })).rejects.toThrow(/set DECOY_API/);
    expect(rpcCalls).toBe(0);
  });

  test("past RPC retention with DECOY_API: the API's leaves, checked against the chain", async () => {
    retention(DEPLOY + 200_000);
    const api = fakeApi(CLAIMER, real);
    try {
      expect(await fetchLeaves(CLAIMER, DEPLOY, { api: api.url, tree })).toEqual(real);
    } finally {
      api.stop();
    }
  });

  test("a lying API is refused even when it is the only source", async () => {
    retention(DEPLOY + 200_000);
    const fake = synthetic(3);
    const api = fakeApi(CLAIMER, fake);
    try {
      await expect(fetchLeaves(CLAIMER, DEPLOY, { api: api.url, tree })).rejects.toThrow(/not the claimer's latest_root/);
    } finally {
      api.stop();
    }
  });

  test("an API that lags the chain is refused (the prover would miss leaves)", async () => {
    retention(DEPLOY + 200_000);
    const api = fakeApi(CLAIMER, real.slice(0, 2));
    try {
      await expect(fetchLeaves(CLAIMER, DEPLOY, { api: api.url, tree })).rejects.toThrow(/2 leaves, the claimer holds 3/);
    } finally {
      api.stop();
    }
  });

  test("DECOY_API is preferred while RPC still retains the events", async () => {
    retention(DEPLOY - 10);
    const api = fakeApi(CLAIMER, real);
    try {
      expect(await fetchLeaves(CLAIMER, DEPLOY, { api: api.url, tree })).toEqual(real);
      expect(rpcCalls).toBe(0);
    } finally {
      api.stop();
    }
  });
});
