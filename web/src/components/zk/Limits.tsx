import { Card } from '@/components/ui/Card'
import { Kv } from '@/components/ui/Code'
import { recorded } from '@/lib/zk'

const notes = [
  'The verifier is beta: ultrahonk_soroban_verifier 0.2.0-beta.1 is unaudited. The claimer and circuit had an internal security review, not a third-party audit.',
  'The testnet run shows the mechanics, not anonymity. One operator played every role, and the anonymity set was 3: the hunter\u2019s note and two fillers.',
  'A real fleet will see few hunters, so the set stays small. A claim also follows an announcement and the note precedes it, which leaks timing.',
  'This hides who found the bug, not the bug. The exploit still runs in public.',
  'Exploits with constructor arguments are not supported.',
]

export default function Limits() {
  const t = recorded.zk.toolchain
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <h3 className="mb-3 text-2xl tracking-[-0.02em]">Read this first</h3>
        <ul className="flex flex-col gap-3 text-base leading-6">
          {notes.map((x) => (
            <li key={x} className="flex gap-3">
              <span
                aria-hidden="true"
                className="mt-2.5 size-1.5 shrink-0 rounded-full bg-tide"
              />
              {x}
            </li>
          ))}
        </ul>
      </Card>
      <Card className="self-start">
        <h3 className="mb-2 text-2xl tracking-[-0.02em]">Proving stack</h3>
        <dl>
          <Kv label="Circuit">Noir {t.nargo}</Kv>
          <Kv label="Prover">bb {t.bb}</Kv>
          <Kv label="On-chain verifier">{t.verifier}</Kv>
          <Kv label="Hash">Poseidon2 on BN254, tree depth 20</Kv>
        </dl>
      </Card>
    </div>
  )
}
