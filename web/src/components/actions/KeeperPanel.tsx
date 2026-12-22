import type { PoolView } from '@/lib/types'
import ActionStatus from '@/components/actions/ActionStatus'
import WalletBar, { useWalletBlock } from '@/components/actions/WalletBar'
import WalletScope from '@/components/wallet/WalletScope'
import { Button } from '@/components/ui/Button'
import { Card, SectionTitle } from '@/components/ui/Card'
import { AddressLink } from '@/components/ui/AddressLink'
import { useFleet } from '@/hooks/queries'
import { useContractAction } from '@/hooks/useContractAction'
import { ratioAtLeast } from '@/lib/amount'

function pokeBlock(pool: PoolView, armed: boolean): string | null {
  if (!armed) return 'The fleet is frozen.'
  if (!pool.health || !pool.checkpoint) return 'Pool health is unknown.'
  const { health: h, checkpoint: c } = pool
  const equal = BigInt(h.num) * BigInt(c.den) === BigInt(c.num) * BigInt(h.den)
  if (equal || !ratioAtLeast(h, c))
    return 'Value per share has not risen above the checkpoint.'
  return null
}

function tripBlock(pool: PoolView, armed: boolean): string | null {
  if (!armed) return 'The fleet is already frozen.'
  if (pool.breached === null) return 'Breach state is unknown.'
  if (!pool.breached) return 'Pool is not below its checkpoint.'
  return null
}

function Panel() {
  const fleet = useFleet()
  const walletBlock = useWalletBlock()
  const action = useContractAction()
  const pools = fleet.data?.data.pools ?? []
  const armed = fleet.data?.data.status.state === 'armed'

  const call = (label: string, method: string, pool?: string) =>
    void action.run(label, {
      method,
      args: pool ? [{ t: 'address', v: pool }] : [],
    })

  return (
    <Card className="mb-8">
      <h2 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
        Run the keeper yourself
      </h2>
      <p className="mb-5 max-w-3xl">
        These calls are permissionless. Anyone can keep the fleet safe and no
        key from us is involved. You sign with your own testnet wallet, and each
        call is simulated first.
      </p>
      <WalletBar />
      <ul className="mt-5 overflow-hidden rounded-2xl ring-1 ring-abyss/10">
        {pools.map((p) => {
          const poke = walletBlock ?? pokeBlock(p, armed)
          const trip = walletBlock ?? tripBlock(p, armed)
          return (
            <li
              key={p.address}
              className="flex flex-col gap-3 border-t border-abyss/10 p-4 transition-colors duration-200 first:border-t-0 hover:bg-mist lg:flex-row lg:items-center lg:justify-between"
            >
              <p className="min-w-44 text-abyss">
                Pool {p.index}{' '}
                <span className="text-sm text-deep">({p.role})</span>
                <br />
                <AddressLink value={p.address} />
              </p>
              <div className="flex-1 text-sm text-deep">
                <p id={`poke-${p.index}-why`}>
                  {poke
                    ? `Poke: ${poke}`
                    : 'Poke raises the checkpoint to the current value.'}
                </p>
                <p id={`trip-${p.index}-why`}>
                  {trip
                    ? `Trip breach: ${trip}`
                    : 'Trip breach freezes the whole fleet.'}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={poke !== null || action.busy}
                  aria-describedby={`poke-${p.index}-why`}
                  onClick={() =>
                    call(`Poke pool ${p.index}`, 'poke', p.address)
                  }
                >
                  Poke
                </Button>
                <Button
                  size="sm"
                  variant={trip === null ? 'danger' : 'dark'}
                  disabled={trip !== null || action.busy}
                  aria-describedby={`trip-${p.index}-why`}
                  onClick={() =>
                    call(
                      `Trip breach on pool ${p.index}`,
                      'trip_breach',
                      p.address,
                    )
                  }
                >
                  Trip breach
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button
          variant="white"
          className="ring-1 ring-abyss/15"
          disabled={walletBlock !== null || action.busy}
          onClick={() => call('Bump TTLs', 'bump')}
        >
          Bump TTLs
        </Button>
        <span className="text-sm text-deep">
          {walletBlock ??
            'Extends the tag, instance and pool lifetimes. Anyone can call it.'}
        </span>
      </div>
      <ActionStatus state={action.state} success="Sent and confirmed." />
    </Card>
  )
}

export default function KeeperPanel() {
  return (
    <section aria-labelledby="keeper-title">
      <SectionTitle>
        <span id="keeper-title">Keeper actions</span>
      </SectionTitle>
      <WalletScope>
        <Panel />
      </WalletScope>
    </section>
  )
}
