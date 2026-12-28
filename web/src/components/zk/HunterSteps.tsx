import { Card } from '@/components/ui/Card'
import CopyCmd from '@/components/zk/CopyCmd'

const steps = [
  {
    title: 'Make a note',
    body: 'Offline, you draw a random nullifier and secret and bind them to your exploit\u2019s Wasm hash. The note stays in .decoy-zk-note.json on your machine. Never share it.',
    cmds: ['bun run zk:claim note path/to/exploit.wasm'],
  },
  {
    title: 'Commit',
    body: 'The only step that comes from your own account. It adds one leaf to the Merkle tree and says nothing about the exploit.',
    cmds: ['bun run zk:claim commit'],
  },
  {
    title: 'Announce',
    body: 'The relayer announces the Wasm hash before anything is uploaded, so the claimer, not you, becomes first on the tripwire.',
    cmds: ['bun run zk:claim announce'],
  },
  {
    title: 'Upload',
    body: 'Upload the exploit from an account that is not linked to you, then have the relayer deploy it through the claimer. Fund it if it needs capital.',
    cmds: [
      'stellar contract upload --wasm path/to/exploit.wasm --network testnet',
      'bun run zk:claim deploy',
    ],
  },
  {
    title: 'Prove',
    body: 'Builds the witness from live events, proves with nargo 1.0.0 and bb 6.1.0, checks the proof locally and simulates the claim. Nothing is sent.',
    cmds: ['bun run zk:claim claim <recipient>'],
  },
  {
    title: 'Claim through the relayer',
    body: 'The same command with the send flag added. The relayer submits claim_anon and pays the fee, nobody signs, and the bounty lands on the recipient.',
    cmds: ['bun run zk:claim claim <recipient> --send'],
  },
]

export default function HunterSteps() {
  return (
    <>
      <p className="mb-6 max-w-2xl">
        These are the command line steps. The browser flow runs the same steps
        in one tab, and you only sign the commit. Roots and announcements expire
        after a day, so do steps 3 to 6 in one sitting.
      </p>
      <ol className="grid gap-6 lg:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title}>
            <Card className="flex h-full flex-col gap-4">
              <span className="text-sm text-tide">
                {String(i + 1).padStart(2, '0')}
              </span>
              <h3 className="text-3xl tracking-[-0.03em]">{s.title}</h3>
              <p className="flex-1 text-base leading-6">{s.body}</p>
              <div className="flex flex-col gap-2">
                {s.cmds.map((c) => (
                  <CopyCmd key={c}>{c}</CopyCmd>
                ))}
              </div>
            </Card>
          </li>
        ))}
      </ol>
    </>
  )
}
