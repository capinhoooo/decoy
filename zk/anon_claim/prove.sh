#!/usr/bin/env bash
# Builds the sample witness, proves it with bb (UltraHonk, ZK flavour, Keccak transcript)
# and copies vk, proof and public inputs into ../anon_claim_contract/fixtures.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACT="${HERE}/../anon_claim_contract"
NARGO="${NARGO:-nargo}"
BB="${BB:-$(command -v bb || echo "${HOME}/.bb/bb")}"

# The pair NethermindEth/rs-soroban-ultrahonk 0.2.0-beta.1 is tested with.
want_nargo="1.0.0"
want_bb="6.1.0"
got_nargo="$("${NARGO}" --version | sed -n 's/^nargo version = //p')"
got_bb="$("${BB}" --version)"
if [[ "${got_nargo}" != "${want_nargo}" || "${got_bb}" != "${want_bb}" ]]; then
  echo "need nargo ${want_nargo} and bb ${want_bb}, found nargo ${got_nargo} and bb ${got_bb}" >&2
  echo "install: noirup -v ${want_nargo}; bbup -v ${want_bb}" >&2
  exit 1
fi

echo "== witness inputs"
cargo run --quiet --manifest-path "${CONTRACT}/Cargo.toml" --example gen_witness

cd "${HERE}"
echo "== nargo test"
"${NARGO}" test
echo "== nargo execute"
"${NARGO}" execute

json=target/anon_claim.json
gz=target/anon_claim.gz
out=target/zk
rm -rf "${out}" target/non_zk

echo "== bb (target evm = UltraKeccakZKFlavor)"
"${BB}" gates -b "${json}" | tee target/gates.json
"${BB}" write_vk -t evm -b "${json}" -o "${out}"
start=$(date +%s)
"${BB}" prove -t evm -b "${json}" -w "${gz}" -k "${out}/vk" -o "${out}"
echo "prove took $(( $(date +%s) - start ))s"
"${BB}" verify -t evm -k "${out}/vk" -p "${out}/proof" -i "${out}/public_inputs"

# Flip one byte of the recipient (public input 2): bb must reject the same proof.
cp "${out}/public_inputs" target/public_inputs.tampered
at=$((2 * 32 + 31))
byte=$(od -An -tu1 -j "${at}" -N1 "${out}/public_inputs" | tr -d ' ')
printf "\\x$(printf %02x $((byte ^ 1)))" | dd of=target/public_inputs.tampered bs=1 seek="${at}" conv=notrunc status=none
if "${BB}" verify -t evm -k "${out}/vk" -p "${out}/proof" -i target/public_inputs.tampered >/dev/null 2>&1; then
  echo "bb accepted the proof for another recipient" >&2
  exit 1
fi
echo "bb rejects the proof for another recipient: ok"

# A non-hiding proof of the same statement; the contract must refuse it.
"${BB}" prove -t evm-no-zk -b "${json}" -w "${gz}" -k "${out}/vk" -o target/non_zk

mkdir -p "${CONTRACT}/fixtures"
cp "${out}/vk" "${out}/public_inputs" "${CONTRACT}/fixtures/"
cp "${out}/proof" "${CONTRACT}/fixtures/zk.proof"
cp target/non_zk/proof "${CONTRACT}/fixtures/non_zk.proof"
wc -c "${CONTRACT}/fixtures/vk" "${CONTRACT}/fixtures/zk.proof" "${CONTRACT}/fixtures/non_zk.proof" "${CONTRACT}/fixtures/public_inputs"
