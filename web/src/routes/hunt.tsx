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
import { tripwireId } from '@/lib/rpc'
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

function HuntPage() {
  const proofs = useProofs()
  const fleet = useFleet()
  const errorMap = useErrorMap()
  const decoy = fleet.data?.data.pools[0]?.address ?? proofs.contracts.decoy
  const huntCards = useHuntCards(formatUnits(proofs.bounty))
  return (
    <div className="theme-deep">
      <PageShell>
        <section aria-labelledby="hunt-title" className="mb-16">
          <SectionHeading
            id="hunt-title"
            as="h1"
            before="Break the"
            after="decoy, get paid on chain"
            pill={{ label: 'How it works', to: '/timeline' }}
          />
          <CardRow label="Three steps" cards={huntCards} />
        </section>

        <Card className="mb-16">
          <dl className="grid gap-x-12 lg:grid-cols-3">
            <Kv label="Bounty" className="border-t-0">
              {formatUnits(proofs.bounty)} XLM
            </Kv>
            <Kv label="Decoy (pool 0)" className="border-t-0">
              <AddressLink value={decoy} />
            </Kv>
            <Kv label="Tripwire" className="border-t-0">
              <AddressLink value={tripwireId} />
            </Kv>
          </dl>
        </Card>

        <SectionTitle>Plugin commands</SectionTitle>
        <ol className="mb-16 grid gap-6 lg:grid-cols-3">
          {steps.map((s) => (
            <li key={s.n}>
              <Card className="flex h-full flex-col gap-4">
                <span className="text-sm text-tide">{s.n}</span>
                <h3 className="text-3xl tracking-[-0.03em]">{s.title}</h3>
                <p className="flex-1 text-base leading-6">{s.body}</p>
                <div className="flex flex-col gap-2">
                  {s.cmds.map((c) => (
                    <Cmd key={c}>{c}</Cmd>
                  ))}
                </div>
              </Card>
            </li>
          ))}
        </ol>

        <SectionTitle>The hunter interface</SectionTitle>
        <p className="mb-4 max-w-2xl">
          Your contract exposes one function. The tripwire calls it with the
          decoy as the target. It cannot call the tripwire back: the host
          forbids re-entry.
        </p>
        <CodeBlock className="mb-16">{INTERFACE}</CodeBlock>

        <SectionTitle>When a claim fails</SectionTitle>
        <div className="mb-16 overflow-x-auto rounded-3xl bg-white p-2 sm:p-4">
          <table className="w-full min-w-[640px] text-left text-base">
            <caption className="sr-only">Claim error codes</caption>
            <thead>
              <tr className="text-sm text-deep/80">
                <th scope="col" className="px-4 py-3 font-medium">
                  Code
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Name
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Meaning
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Fix
                </th>
              </tr>
            </thead>
            <tbody>
              {errorGuide
                .filter((g) => tableCodes.includes(g.code))
                .map((g) => (
                  <tr
                    key={g.code}
                    className="min-h-16 border-t border-abyss/10 align-top transition-colors duration-[400ms] ease-spring hover:bg-mist"
                  >
                    <td className="px-4 py-3 font-mono text-abyss">
                      #{g.code}
                    </td>
                    <td className="px-4 py-3 font-mono text-sm text-abyss">
                      {(g.pool ? errorMap.pool : errorMap.tripwire)[
                        String(g.code)
                      ] ?? 'Unknown'}
                    </td>
                    <td className="px-4 py-3 text-deep">{g.meaning}</td>
                    <td className="px-4 py-3 text-deep">{g.fix}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        <HuntFlow />

        <SectionTitle>Commitment calculator</SectionTitle>
        <p className="mb-4 max-w-2xl">
          Computes what the tripwire stores for a commit, using its own
          commitment_of. The server checks the same rules.
        </p>
        <CommitmentForm />
        <section
          aria-labelledby="help-title"
          className="mt-8 mb-6 flex flex-col items-center rounded-3xl bg-lagoon px-6 py-16 text-center text-abyss sm:py-24"
        >
          <h2 id="help-title" className="h-section max-w-[760px] text-abyss">
            Need{' '}
            <DecoyMark
              animate="loop"
              className="inline-block h-[0.8em] w-auto align-[-0.02em] text-abyss"
            />{' '}
            help?
          </h2>
          <div className="mt-10 flex flex-col gap-3 sm:flex-row">
            <LinkButton to="/proofs" variant="dark" size="lg">
              Read the proofs
            </LinkButton>
            <LinkButton to="/fleet" variant="white" size="lg">
              See the live fleet
            </LinkButton>
          </div>
        </section>
      </PageShell>
    </div>
  )
}
