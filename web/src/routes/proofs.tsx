import { createFileRoute } from '@tanstack/react-router'
import AirCard from '@/components/cards/AirCard'
import {
  ProofClaimScene,
  ProofDrillsScene,
  ProofStampScene,
} from '@/components/cards/pages'
import { shorten } from '@/lib/explorer'
import { AddressLink, Hash, TxLink } from '@/components/ui/AddressLink'
import { Card, PageShell, Pill, SectionTitle } from '@/components/ui/Card'
import {
  ExploreHeader,
  IconDisc,
  Section,
  row,
  tableShell,
  td,
  th,
} from '@/components/ui/Explore'
import { Kv } from '@/components/ui/Code'
import { cnm } from '@/utils/style'
import { useProofs } from '@/hooks/queries'
import LiveVerify from '@/components/proofs/LiveVerify'
import ProofsBlock from '@/components/zk/ProofsBlock'
import WebClaimBlock from '@/components/zk/WebClaimBlock'

export const Route = createFileRoute('/proofs')({
  head: () => ({ meta: [{ title: 'Proofs | Decoy' }] }),
  component: ProofsPage,
})

function ProofsPage() {
  const p = useProofs()
  const c = p.contracts
  const claimLedger = p.transactions.find(
    (t) => t.hash === p.demo.claimTx,
  )?.ledger
  return (
    <PageShell>
      <ExploreHeader before="Every claim," after="on the record">
        <Pill tone="white">Stellar {p.network}</Pill>
        <Pill tone="white">
          generated {p.generatedAt.slice(0, 16).replace('T', ' ')} UTC
        </Pill>
        <Pill tone="white">{p.transactions.length} transactions</Pill>
      </ExploreHeader>

      <Section id="tiles-title" title="Highlights">
        <ul className="grid gap-5 sm:grid-cols-3 lg:gap-8">
          <AirCard
            title="The claim"
            fact="One transaction drained the decoy, paid the bounty and froze it all."
            scene={
              <ProofClaimScene
                tx={shorten(p.demo.claimTx, 6, 4)}
                ledger={claimLedger}
              />
            }
          />
          <AirCard
            title="Registry gate"
            fact={`A patch needs a listed hash and a ${p.patchDelaySecs} second timelock.`}
            tone="light"
            scene={
              <ProofStampScene
                label={`${p.registryName}@${p.lifecycle.publishedVersion}`}
              />
            }
          />
          <AirCard
            title="Keeper drills"
            fact="Two drills froze the fleet with no bounty and no admin key."
            scene={
              <ProofDrillsScene
                a={p.breachDrill.ledgersToFreeze}
                b={p.standaloneKeeperDrill.ledgersToFreeze}
              />
            }
          />
        </ul>
      </Section>

      <div className="mb-16 grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
            Contracts
          </h2>
          <dl>
            <Kv label="Tripwire">
              <AddressLink value={c.tripwire} />
            </Kv>
            <Kv label="Decoy">
              <AddressLink value={c.decoy} />
            </Kv>
            {c.production.map((a, i) => (
              <Kv key={a} label={`Production ${i + 1}`}>
                <AddressLink value={a} />
              </Kv>
            ))}
            {c.previousDecoys.map((a) => (
              <Kv key={a} label="Previous decoy">
                <AddressLink value={a} />
              </Kv>
            ))}
            <Kv label="Registry">
              <AddressLink value={c.registry} />
            </Kv>
            {Object.entries(c.tokens).map(([k, v]) => (
              <Kv key={k} label={`Token ${k}`}>
                <AddressLink value={v} />
              </Kv>
            ))}
            {p.governance && (
              <Kv
                label={`Owner: ${p.governance.rule ?? `${p.governance.threshold} of ${p.governance.signers.length}`}`}
              >
                <AddressLink value={p.governance.account} />
              </Kv>
            )}
            <Kv label={p.governance ? 'Deployer' : 'Admin'}>
              <AddressLink value={p.admin} />
            </Kv>
          </dl>
        </Card>
        <div className="grid gap-6">
          <Card>
            <h2 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
              Wasm hashes
            </h2>
            <dl>
              {Object.entries(p.wasm).map(([k, v]) => (
                <Kv key={k} label={k}>
                  <Hash value={v} />
                </Kv>
              ))}
            </dl>
          </Card>
          <Card>
            <h2 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
              Registry gate
            </h2>
            <dl>
              <Kv label="Registry name">{p.registryName}</Kv>
              <Kv label="Published version">{p.lifecycle.publishedVersion}</Kv>
              <Kv label="Patched hash">
                <Hash value={p.lifecycle.patchedHash} />
              </Kv>
              <Kv label="Timelock">{p.patchDelaySecs} seconds</Kv>
            </dl>
          </Card>
        </div>
      </div>

      <SectionTitle>Drills</SectionTitle>
      <div className="mb-16 grid gap-6 lg:grid-cols-2">
        <Card>
          <h3 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
            Breach drill
          </h3>
          <p className="mb-3">{p.breachDrill.note}</p>
          <dl>
            <Kv label="Drain ledger">
              {p.breachDrill.drainLedger.toLocaleString('en-US')}
            </Kv>
            <Kv label="Trip ledger">
              {p.breachDrill.tripLedger.toLocaleString('en-US')}
            </Kv>
            <Kv label="Ledgers to freeze">{p.breachDrill.ledgersToFreeze}</Kv>
            <Kv label="Keeper interval">{p.breachDrill.keeperIntervalSec} s</Kv>
          </dl>
        </Card>
        <Card>
          <h3 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
            Standalone keeper drill
          </h3>
          <p className="mb-3">
            A second fleet, tripped by the keeper script with no help from the
            backend.
          </p>
          <dl>
            <Kv label="Drain ledger">
              {p.standaloneKeeperDrill.drainLedger.toLocaleString('en-US')}
            </Kv>
            <Kv label="Trip ledger">
              {p.standaloneKeeperDrill.tripLedger.toLocaleString('en-US')}
            </Kv>
            <Kv label="Ledgers to freeze">
              {p.standaloneKeeperDrill.ledgersToFreeze}
            </Kv>
            <Kv label="Command">
              <code className="text-sm break-all">
                {p.standaloneKeeperDrill.command}
              </code>
            </Kv>
          </dl>
        </Card>
      </div>

      <SectionTitle>Verify it yourself</SectionTitle>
      <LiveVerify />

      <SectionTitle>Anonymous claim from the browser</SectionTitle>
      <WebClaimBlock />

      <SectionTitle>Anonymous claims (ZK fleet)</SectionTitle>
      <ProofsBlock />

      <SectionTitle>Every transaction</SectionTitle>
      <div className={tableShell}>
        <table className="w-full min-w-[640px] text-left text-base">
          <caption className="sr-only">Recorded transactions</caption>
          <thead>
            <tr>
              <th scope="col" className={th}>
                Ledger
              </th>
              <th scope="col" className={th}>
                Label
              </th>
              <th scope="col" className={th}>
                Status
              </th>
              <th scope="col" className={cnm(th, 'text-right')}>
                Transaction
              </th>
            </tr>
          </thead>
          <tbody>
            {p.transactions.map((t) => (
              <tr key={t.hash} className={row}>
                <td className={cnm(td, 'font-mono text-sm')}>
                  {t.ledger.toLocaleString('en-US')}
                </td>
                <td className={cnm(td, 'text-abyss')}>
                  <span className="flex items-center gap-3">
                    <IconDisc
                      tone={t.hash === p.demo.claimTx ? 'abyss' : 'sky'}
                    >
                      {t.label.slice(0, 1)}
                    </IconDisc>
                    {t.label}
                  </span>
                </td>
                <td className={td}>{t.status}</td>
                <td className={cnm(td, 'text-right')}>
                  <TxLink hash={t.hash} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PageShell>
  )
}
