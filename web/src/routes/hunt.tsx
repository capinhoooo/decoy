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

