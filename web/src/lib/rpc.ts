// Browser-side read-only fallback. Mirrors the backend's reads with null-source simulations.
// The browser needs the npm polyfill, not the node: builtin.
// eslint-disable-next-line node/prefer-node-protocol
import { Buffer } from 'buffer'
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Networks,
  StrKey,
  TransactionBuilder,
  contract,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import type {
  CommitmentView,
  Executable,
  FleetStatus,
  FleetView,
  PendingPatch,
  PoolView,
  Ratio,
  Sourced,
  StatusView,
  TripwireConfig,
  TtlReport,
} from '@/lib/types'
import { env } from '@/env'
import { staticProofs } from '@/lib/proofs'

// The SDK expects a global Buffer in browsers.
const g = globalThis as { Buffer?: typeof Buffer }
g.Buffer ??= Buffer

export const server = new rpc.Server(env.VITE_RPC_URL)
export const tripwireId =
  env.VITE_TRIPWIRE_ID ?? staticProofs.contracts.tripwire
/** True on a build pointed at a fleet other than the one proofs/testnet.json records. */
export const isRehearsal = tripwireId !== staticProofs.contracts.tripwire
export const hex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

let inflight = 0
const waiting: Array<() => void> = []
// Public RPC rejects bursts, so keep a few simulations in flight at a time.
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (inflight >= 4) await new Promise<void>((r) => waiting.push(r))
  inflight++
  try {
    return await fn()
  } finally {
    inflight--
    waiting.shift()?.()
  }
}

export async function read(
  id: string,
  method: string,
  args: Array<xdr.ScVal> = [],
): Promise<unknown> {
  return slot(async () => {
    const tx = new TransactionBuilder(new Account(contract.NULL_ACCOUNT, '0'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(new Contract(id).call(method, ...args))
      .setTimeout(60)
      .build()
    const sim = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim))
      throw new Error(`${method}: ${sim.error}`)
    if (!sim.result) throw new Error(`${method}: empty result`)
    return scValToNative(sim.result.retval)
  })
}

export const addr = (a: string) => new Address(a).toScVal()

function decodeStatus(v: unknown): FleetStatus {
  const [tag, reason, ledger] = v as [string, [string, string?]?, number?]
  if (tag === 'Armed') return { state: 'armed' }
  if (tag === 'Frozen' && reason) {
    return {
      state: 'frozen',
      reason: reason[0] === 'Claimed' ? 'claimed' : 'breach',
      by: String(reason[1] ?? ''),
      ledger: Number(ledger),
    }
  }
  throw new Error('unexpected status shape')
}

async function readConfig(): Promise<TripwireConfig> {
  const c = (await read(tripwireId, 'config')) as {
    tag: string
    frozen_hash: Uint8Array
    bounty_token: string
    bounty: bigint
    patch_delay_secs: bigint
    registry: string
    registry_name: string
  }
  return {
    tag: c.tag,
    frozenHash: hex(c.frozen_hash),
    bountyToken: c.bounty_token,
    bounty: c.bounty.toString(),
    patchDelaySecs: Number(c.patch_delay_secs),
    registry: c.registry,
    registryName: c.registry_name,
  }
}

async function readPending(): Promise<PendingPatch | null> {
  const p = (await read(tripwireId, 'pending')) as {
    hash: Uint8Array
    version: string
    eta: bigint
  } | null
  return p
    ? { hash: hex(p.hash), version: p.version, eta: Number(p.eta) }
    : null
}

const tagKey = (owner: string, tag: string) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(owner).toScAddress(),
      key: xdr.ScVal.scvExecutableTag(tag),
      durability: xdr.ContractDataDurability.persistent,
    }),
  )

function describe(exe: xdr.ContractExecutable): Executable {
  switch (exe.type) {
    case 'contractExecutableExternalRef':
      return {
        type: 'externalRef',
        owner: Address.fromScAddress(
          exe.externalRef.executableOwner,
        ).toString(),
        tag: exe.externalRef.tag.toString(),
      }
    case 'contractExecutableWasm':
      return { type: 'wasm', hash: hex(exe.wasmHash.value) }
    default:
      return { type: 'stellarAsset' }
  }
}

interface Entries {
  latestLedger: number
  instances: Map<string, { executable: Executable; live: number | null }>
  tagLive: number | null
}

async function readEntries(
  ids: Array<string>,
  owner: string,
  tag: string,
): Promise<Entries> {
  const res = await server.getLedgerEntries(
    ...ids.map((id) => new Contract(id).getFootprint()),
    tagKey(owner, tag),
  )
  const instances: Entries['instances'] = new Map()
  let tagLive: number | null = null
  for (const e of res.entries) {
    if (e.val.type !== 'contractData') continue
    const d = e.val.contractData
    if (d.val.type === 'scvContractInstance') {
      instances.set(Address.fromScAddress(d.contract).toString(), {
        executable: describe(d.val.instance.executable),
        live: e.liveUntilLedgerSeq ?? null,
      })
    } else if (d.key.type === 'scvExecutableTag') {
      tagLive = e.liveUntilLedgerSeq ?? null
    }
  }
  return { latestLedger: res.latestLedger, instances, tagLive }
}

function ttlFrom(
  entries: Entries,
  pools: Array<string>,
  sentinel: string,
  tagHash: string | null,
): TtlReport {
  const live = (id: string) => entries.instances.get(id)?.live ?? null
  const all = [
    live(tripwireId),
    entries.tagLive,
    live(sentinel),
    ...pools.map(live),
  ].filter((v): v is number => v !== null)
  return {
    latestLedger: entries.latestLedger,
    tripwireInstance: live(tripwireId),
    tagEntry: entries.tagLive,
    // Code entries are not read in the browser fallback.
    code: null,
    codeHash: tagHash,
    sentinelInstance: live(sentinel),
    sentinelCode: null,
    sentinelCodeHash: null,
    pools: pools.map((address) => ({
      address,
      liveUntilLedgerSeq: live(address),
    })),
    minLedgersLeft: all.length ? Math.min(...all) - entries.latestLedger : null,
    missing: [],
  }
}

const tagHashOf = async (): Promise<string | null> => {
  const h = (await read(tripwireId, 'tag_hash')) as Uint8Array | null
  return h ? hex(h) : null
}

export async function readStatus(): Promise<Sourced<StatusView>['data']> {
  const [
    status,
    pending,
    config,
    tagHash,
    identical,
    versions,
    owner,
    pools,
    sentinel,
  ] = await Promise.all([
    read(tripwireId, 'status').then(decodeStatus),
    readPending(),
    readConfig(),
    tagHashOf(),
    read(tripwireId, 'identical').then(Boolean),
    read(tripwireId, 'versions').then((v) => (v as Array<number>).map(Number)),
    read(tripwireId, 'get_owner').then((o) => (o ? String(o) : null)),
    read(tripwireId, 'fleet') as Promise<Array<string>>,
    read(tripwireId, 'sentinel').then(String),
  ])
  const entries = await readEntries(
    [tripwireId, sentinel, ...pools],
    tripwireId,
    config.tag,
  )
  return {
    deployed: true,
    tripwire: tripwireId,
    source: 'proofs',
    latestLedger: entries.latestLedger,
    status,
    pending,
    config,
    tagHash,
    identical,
    versions,
    owner,
    sentinel,
    ttl: ttlFrom(entries, pools, sentinel, tagHash),
  }
}

const ratio = (v: unknown): Ratio => {
  const [num, den] = v as [bigint, bigint]
  return { num: num.toString(), den: den.toString() }
}

export async function readFleet(): Promise<Sourced<FleetView>['data']> {
  const [pools, config, status, tagHash, sentinel] = await Promise.all([
    read(tripwireId, 'fleet') as Promise<Array<string>>,
    readConfig(),
    read(tripwireId, 'status').then(decodeStatus),
    tagHashOf(),
    read(tripwireId, 'sentinel').then(String),
  ])
  const [entries, versions] = await Promise.all([
    readEntries([tripwireId, sentinel, ...pools], tripwireId, config.tag),
    read(tripwireId, 'versions')
      .then((v) => (v as Array<number>).map(Number))
      .catch(() => null),
  ])

  const views = await Promise.all(
    pools.map(async (address, index): Promise<PoolView> => {
      const inst = entries.instances.get(address) ?? null
      const exe = inst?.executable ?? null
      const followsTag =
        exe?.type === 'externalRef' &&
        exe.owner === tripwireId &&
        exe.tag === config.tag
      const [hash, state, health, ckpt, paused, breached] =
        await Promise.allSettled([
          exe?.type === 'externalRef'
            ? server
                .getExternalRefWasmHash(
                  new xdr.ContractExecutableExternalRef({
                    executableOwner: new Address(exe.owner).toScAddress(),
                    tag: exe.tag,
                  }),
                )
                .then(hex)
            : Promise.resolve(exe?.type === 'wasm' ? exe.hash : null),
          read(address, 'state'),
          read(address, 'decoy_health'),
          read(tripwireId, 'checkpoint', [addr(address)]),
          read(address, 'paused'),
          read(tripwireId, 'is_breached', [addr(address)]),
        ])
      const ok = <T>(r: PromiseSettledResult<T>) =>
        r.status === 'fulfilled' ? r.value : null
      const s = ok(state) as [bigint, bigint, bigint] | null
      const failed = [state, health, ckpt, paused, breached].some(
        (r) => r.status === 'rejected',
      )
      return {
        address,
        index,
        role: index === 0 ? 'decoy' : 'production',
        executable: exe,
        followsTag,
        resolvedHash: ok(hash),
        version: versions?.[index] || null,
        state: s
          ? {
              reserveA: s[0].toString(),
              reserveB: s[1].toString(),
              totalShares: s[2].toString(),
            }
          : null,
        health: health.status === 'fulfilled' ? ratio(health.value) : null,
        checkpoint: ckpt.status === 'fulfilled' ? ratio(ckpt.value) : null,
        paused: paused.status === 'fulfilled' ? Boolean(paused.value) : null,
        breached:
          breached.status === 'fulfilled' ? Boolean(breached.value) : null,
        liveUntilLedgerSeq: inst?.live ?? null,
        error: !inst
          ? 'instance entry not found'
          : failed
            ? 'some reads failed'
            : null,
      }
    }),
  )

  return {
    deployed: true,
    tripwire: tripwireId,
    tag: { owner: tripwireId, name: config.tag },
    tagHash,
    latestLedger: entries.latestLedger,
    status,
    sentinel,
    ttl: ttlFrom(entries, pools, sentinel, tagHash),
    pools: views,
  }
}

export async function readCommitment(
  hunter: string,
  exploit: string,
  salt: string,
): Promise<CommitmentView> {
  const bytes = xdr.ScVal.scvBytes(Buffer.from(salt.toLowerCase(), 'hex'))
  const raw = (await read(tripwireId, 'commitment_of', [
    addr(hunter),
    addr(exploit),
    bytes,
  ])) as Uint8Array
  const commitment = hex(raw)
  const at = await read(tripwireId, 'committed_at', [
    xdr.ScVal.scvBytes(Buffer.from(commitment, 'hex')),
  ])
  return {
    tripwire: tripwireId,
    commitment,
    committedAt: at === null || at === undefined ? null : Number(at),
  }
}

/** Wasm hash of a deployed contract, or a reason it has none. */
export async function readExploitHash(
  id: string,
): Promise<
  | { ok: true; hash: string }
  | { ok: false; reason: 'invalid' | 'missing' | 'notWasm' }
> {
  if (!StrKey.isValidContract(id)) return { ok: false, reason: 'invalid' }
  const res = await server.getLedgerEntries(new Contract(id).getFootprint())
  for (const e of res.entries) {
    if (e.val.type !== 'contractData') continue
    const d = e.val.contractData
    if (d.val.type !== 'scvContractInstance') continue
    const exe = describe(d.val.instance.executable)
    return exe.type === 'wasm'
      ? { ok: true, hash: exe.hash }
      : { ok: false, reason: 'notWasm' }
  }
  return { ok: false, reason: 'missing' }
}

export async function latestLedger(): Promise<number> {
  return (await server.getLatestLedger()).sequence
}
