/**
 * Extends the tag, every pool's instance and code, and all checkpoints (tripwire `bump`).
 * Then extends what the owner depends on but nobody here owns: the smart account,
 * its policy and verifiers, and their code. Permissionless; the admin pays the rent.
 */
import { Contract, xdr } from "@stellar/stellar-sdk";
import { extendTtl, invoke, loadKeys, readProofs, server, submit } from "./lib/chain";

const DAY = 17_280;
/** Through judging (mid-January) even if no daily run happens. */
const GOVERNANCE_TTL = 30 * DAY;

const proofs = readProofs();
if (!proofs?.contracts?.tripwire) throw new Error("run `bun run deploy` first");
const { admin } = await loadKeys(["admin"]);
await submit(admin!, invoke(proofs.contracts.tripwire, "bump", []), "bump");

const g = proofs.governance;
if (g?.account) {
  const ids: string[] = [g.account, g.thresholdPolicy, g.verifier, g.mlDsa?.verifier].filter(Boolean);
  const keys: xdr.LedgerKey[] = [];
  for (const id of ids) {
    keys.push(new Contract(id).getFootprint());
    const inst = await server.getContractInstance(id);
    const exe = inst.executable as any;
    if (exe.type === "contractExecutableWasm") {
      keys.push(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(exe.wasmHash.value) })));
    }
  }
  await extendTtl(admin!, keys, GOVERNANCE_TTL, `extend owner account, policy and verifiers to ${GOVERNANCE_TTL / DAY} days`);
}
