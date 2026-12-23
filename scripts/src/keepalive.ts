/** Extends the tag, every pool's instance and code, and all checkpoints to max TTL. Permissionless. */
import { invoke, loadKeys, readProofs, submit } from "./lib/chain";

const proofs = readProofs();
if (!proofs?.contracts?.tripwire) throw new Error("run `bun run deploy` first");
const { admin } = await loadKeys(["admin"]);
await submit(admin, invoke(proofs.contracts.tripwire, "bump", []), "bump");
