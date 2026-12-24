<div align="center">

<img src="web/public/brand/mark.svg" alt="Decoy" width="120" height="120" />

# Decoy

**On Stellar, the hack is the off switch.**

Decoy is an on-chain bug bounty that is also a circuit breaker. A fleet of pools shares one executable through a CAP-85 tag. One pool is a funded decoy. A whitehat who breaks the decoy calls `claim`, and in that single transaction the exploit runs, the contract checks that only the decoy lost value, pays the bounty, and repoints the shared tag to a frozen build, so every pool in the fleet stops taking swaps and deposits while withdrawals stay open. Patches come back through a timelock and are applied only if the Stellar Registry lists the same Wasm hash. A permissionless keeper freezes the fleet if anyone drains a pool without claiming.

![network](https://img.shields.io/badge/network-Stellar%20testnet-0B2A3D)
![protocol](https://img.shields.io/badge/protocol-30%20Bell-0B2A3D)
![CAP 85](https://img.shields.io/badge/CAP%2085-shared%20executables-1E7EA0)
![soroban sdk](https://img.shields.io/badge/soroban%20sdk-30.0.0-1E7EA0)
![tests](https://img.shields.io/badge/tests-252%20passing-4DB6D6)
![license](https://img.shields.io/badge/license-Apache%202.0-4DB6D6)

Run it: [one command](#run-locally) · Check it without us: [`bun run verify`](#b-no-backend-at-all) · [Proofs](proofs/testnet.json)

</div>

## Contents

- [The problem](#the-problem)
- [The solution](#the-solution)
- [What each party gets](#what-each-party-gets)
- [Adopt Decoy](#adopt-decoy)
- [Try it in two minutes](#try-it-in-two-minutes)
- [The full lifecycle, one real claim](#the-full-lifecycle-one-real-claim)
- [Live deployment](#live-deployment)
- [Live evidence](#live-evidence)
- [The stack](#the-stack)
- [How Stellar is used](#how-stellar-is-used)
- [Repo layout](#repo-layout)
- [Run locally](#run-locally)
- [If something is down](#if-something-is-down)
- [Architecture](#architecture)
- [Claims and how to check them](#claims-and-how-to-check-them)
- [What it costs](#what-it-costs)
- [What is real and what is not](#what-is-real-and-what-is-not)
- [Security](#security)
- [Hackathon](#hackathon)
- [Screenshots](#screenshots)
- [Disclaimers, license, AI use](#disclaimers)

