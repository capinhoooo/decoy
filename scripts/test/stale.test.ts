import { describe, expect, test } from "bun:test";
import { isStaleSimulation } from "../src/lib/chain";

describe("isStaleSimulation", () => {
  test("a resource limit or a footprint miss from an older simulation is retried; other failures are not", () => {
    expect(isStaleSimulation('{"result":{"tx_failed":[{"op_inner":{"invoke_host_function":"resource_limit_exceeded"}}]}}', "[]")).toBe(true);
    // Real testnet announce 0576a50e: the hunter's new root was not in the simulated footprint.
    expect(isStaleSimulation('{"invoke_host_function":"trapped"}', '[{"data":["trying to access contract data key outside of the footprint"]}]')).toBe(true);
    expect(isStaleSimulation('{"invoke_host_function":"trapped"}', '[{"data":["Error(Contract, #308)"]}]')).toBe(false);
  });
});
