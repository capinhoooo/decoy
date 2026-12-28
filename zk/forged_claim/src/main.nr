// Test-only attacker circuit: anon_claim's six public inputs and no real statement.
// A claimer that takes its key from the deployer accepts proofs of this circuit.
fn main(
    root: pub Field,
    nullifier_hash: pub Field,
    recipient: pub Field,
    tripwire: pub Field,
    wasm_hi: pub Field,
    wasm_lo: pub Field,
) {
    let _ = [root, nullifier_hash, recipient, tripwire, wasm_hi, wasm_lo];
}
