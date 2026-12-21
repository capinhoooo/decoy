import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import type { CommitmentErrors, CommitmentInput } from '@/lib/commitment'
import { Card, PageShell, SectionTitle } from '@/components/ui/Card'
import DecoyMark from '@/components/DecoyMark'
import CardRow from '@/components/home/CardRow'
import { useHuntCards } from '@/components/cards/pages'
import SectionHeading from '@/components/home/SectionHeading'
import { Button, LinkButton } from '@/components/ui/Button'
import { AddressLink } from '@/components/ui/AddressLink'
import { Cmd, CodeBlock, Kv } from '@/components/ui/Code'
import { SourceChip } from '@/components/ui/Status'
import { useErrorMap, useFleet, useProofs } from '@/hooks/queries'
import HuntFlow from '@/components/actions/HuntFlow'
import { fetchCommitment } from '@/lib/api'
import { errorGuide } from '@/lib/errors'
import { formatUnits } from '@/lib/amount'
import { randomSalt, validateCommitment } from '@/lib/commitment'

export const Route = createFileRoute('/hunt')({
  head: () => ({ meta: [{ title: 'Hunt | Decoy' }] }),
  component: HuntPage,
})

const INTERFACE = `// The only function the tripwire calls on your contract.
pub fn run(env: Env, target: Address);

// Pre-authorize the pool's nested token pull before you deposit.
env.authorize_as_current_contract(vec![&env, InvokerContractAuthEntry::Contract(SubContractInvocation {
    context: ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("transfer"),
        args: (env.current_contract_address(), target.clone(), amt).into_val(&env),
    },
    sub_invocations: vec![&env],
})]);`

const steps = [
  {
    n: '01',
    title: 'Commit',
    body: 'Read the fleet and copy the reference exploit. A commitment binds your address, the exploit and a salt. The first hunter to commit to a wasm hash owns it.',
    cmds: ['stellar decoy status', 'stellar decoy scaffold my-exploit'],
  },
  {
    n: '02',
    title: 'Deploy',
    body: 'Hunt commits, deploys the exploit, waits one ledger and simulates the claim. It sends only if the simulation passes. Add --no-claim to fund the exploit first.',
    cmds: [
      'stellar decoy hunt --wasm target/wasm32v1-none/release/my_exploit.wasm',
    ],
  },
  {
    n: '03',
    title: 'Claim',
    body: 'One transaction runs your exploit on the decoy, pays the bounty and switches every pool to the frozen build.',
    cmds: ['stellar decoy claim --exploit C...'],
  },
]

const tableCodes = [1, 3, 4, 5, 10, 13, 14, 18, 19, 1000]

const field =
  'h-14 w-full rounded-2xl border-0 bg-mist px-4 font-mono text-sm text-abyss ring-1 ring-abyss/15 placeholder:text-deep/50 focus-visible:ring-2 focus-visible:ring-tide'

function CommitmentForm() {
  const [values, setValues] = useState<CommitmentInput>({
    hunter: '',
    exploit: '',
    salt: '',
  })
  const [errs, setErrs] = useState<CommitmentErrors>({})
  const m = useMutation({
    mutationFn: (v: CommitmentInput) =>
      fetchCommitment(v.hunter.trim(), v.exploit.trim(), v.salt.trim()),
  })

  const set =
    (k: keyof CommitmentInput) => (e: React.ChangeEvent<HTMLInputElement>) => {
      setValues((v) => ({ ...v, [k]: e.target.value }))
      setErrs((x) => ({ ...x, [k]: undefined }))
    }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const found = await validateCommitment(values)
    setErrs(found)
    if (Object.keys(found).length === 0) m.mutate(values)
  }

  const inputs = [
    { k: 'hunter', label: 'Hunter (G... or C...)', ph: 'G...' },
    { k: 'exploit', label: 'Exploit contract (C...)', ph: 'C...' },
    { k: 'salt', label: 'Salt (64 hex characters)', ph: '64 hex characters' },
  ] as const

  return (
    <Card>
      <form
        onSubmit={(e) => void submit(e)}
        noValidate
        className="flex flex-col gap-5"
      >
        {inputs.map(({ k, label, ph }) => (
          <div key={k}>
            <label htmlFor={`c-${k}`} className="mb-2 block text-sm text-deep">
              {label}
            </label>
            <div className="flex gap-3">
              <input
                id={`c-${k}`}
                name={k}
                value={values[k]}
                onChange={set(k)}
                placeholder={ph}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={errs[k] ? true : undefined}
                aria-describedby={errs[k] ? `c-${k}-err` : undefined}
                className={field}
              />
              {k === 'salt' && (
                <Button
                  variant="light"
                  className="h-14 ring-1 ring-abyss/15"
                  onClick={() => {
                    setValues((v) => ({ ...v, salt: randomSalt() }))
                    setErrs((x) => ({ ...x, salt: undefined }))
                  }}
                >
                  Random
                </Button>
              )}
            </div>
            {errs[k] && (
              <p
                id={`c-${k}-err`}
                role="alert"
                className="mt-2 text-sm text-abyss"
              >
                {errs[k]}
              </p>
            )}
          </div>
        ))}
        <div>
          <Button type="submit" disabled={m.isPending}>
            {m.isPending ? 'Computing...' : 'Compute commitment'}
          </Button>
        </div>
      </form>
      <div aria-live="polite" className="mt-6">
        {m.isError && (
          <p role="alert" className="rounded-2xl bg-mist p-4 text-abyss">
            {m.error instanceof Error
              ? m.error.message
              : 'The commitment could not be computed.'}
          </p>
        )}
        {m.data && (
          <div className="rounded-2xl bg-mist p-4">
            <SourceChip source={m.data.source} />
            <dl className="mt-2">
              <Kv label="Commitment">
                <span className="font-mono text-sm break-all">
                  {m.data.data.commitment}
                </span>
              </Kv>
              <Kv label="Committed at">
                {m.data.data.committedAt === null
                  ? 'Not committed on chain yet'
                  : `Ledger ${m.data.data.committedAt.toLocaleString('en-US')}`}
              </Kv>
            </dl>
          </div>
        )}
      </div>
    </Card>
  )
}

