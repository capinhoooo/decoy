#!/usr/bin/env bash
# Builds the attacker fixtures for the claimer's vk-pinning test: a key and a ZK proof
# of a circuit with anon_claim's public inputs and no statement, paying a thief.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACT="${HERE}/../anon_claim_contract"
NARGO="${NARGO:-nargo}"
BB="${BB:-$(command -v bb || echo "${HOME}/.bb/bb")}"
[[ "$("${NARGO}" --version | sed -n 's/^nargo version = //p')" == "1.0.0" && "$("${BB}" --version)" == "6.1.0" ]] \
  || { echo "need nargo 1.0.0 and bb 6.1.0" >&2; exit 1; }

cargo run --quiet --manifest-path "${CONTRACT}/Cargo.toml" --example forged_witness
cd "${HERE}"
"${NARGO}" execute
out=target/zk
rm -rf "${out}"
"${BB}" write_vk -t evm -b target/forged_claim.json -o "${out}"
"${BB}" prove -t evm -b target/forged_claim.json -w target/forged_claim.gz -k "${out}/vk" -o "${out}"
"${BB}" verify -t evm -k "${out}/vk" -p "${out}/proof" -i "${out}/public_inputs"
cp "${out}/vk" "${CONTRACT}/fixtures/forged.vk"
cp "${out}/proof" "${CONTRACT}/fixtures/forged.proof"
cp "${out}/public_inputs" "${CONTRACT}/fixtures/forged_public_inputs"
