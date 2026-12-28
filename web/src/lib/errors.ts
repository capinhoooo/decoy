export interface ErrorMap {
  tripwire: Record<string, string>
  pool: Record<string, string>
}

// Local copy of GET /v1/errors, used until the API answers or when it is offline.
export const localErrorMap: ErrorMap = {
  tripwire: {
    '1': 'NotArmed',
    '2': 'NotIdentical',
    '3': 'ProductionAlreadyBreached',
    '4': 'NotBreached',
    '5': 'GreedyExploit',
    '6': 'NotInFleet',
    '7': 'NoBreach',
    '8': 'TooEarly',
    '9': 'UnpublishedWasm',
    '10': 'BountyUnfunded',
    '11': 'NoPending',
    '12': 'FleetFull',
    '13': 'NoCommit',
    '14': 'CommitTooFresh',
    '15': 'InvalidConfig',
    '17': 'EmptyFleet',
    '18': 'NotFirstCommit',
    '19': 'NotWasmExploit',
  },
  pool: {
    '2': 'Slippage',
    '3': 'ZeroAmount',
    '4': 'Insufficient',
    '5': 'TooLarge',
    '1000': 'EnforcedPause',
  },
}

export interface ErrorGuide {
  code: number
  meaning: string
  fix: string
  pool?: boolean
}

export const errorGuide: Array<ErrorGuide> = [
  {
    code: 1,
    meaning: 'The fleet is frozen or patching.',
    fix: 'Wait for the patch and a new decoy.',
  },
  {
    code: 3,
    meaning: 'Someone drained production directly.',
    fix: 'Anyone can call trip_breach(pool).',
  },
  {
    code: 4,
    meaning: 'The decoy value per share did not fall.',
    fix: 'Your exploit does not work yet.',
  },
  {
    code: 5,
    meaning: 'A production pool also moved.',
    fix: 'Touch only the target.',
  },
  {
    code: 7,
    meaning: 'The pool is not below its checkpoint.',
    fix: 'Nothing to trip.',
  },
  {
    code: 10,
    meaning: 'The tripwire holds less than the bounty.',
    fix: 'Report it to the operator.',
  },
  {
    code: 13,
    meaning: 'No commit for this hunter, exploit and salt.',
    fix: 'Commit first.',
  },
  {
    code: 14,
    meaning: 'The commit is in the current ledger.',
    fix: 'Wait one ledger.',
  },
  {
    code: 18,
    meaning: 'Another hunter committed to this wasm first.',
    fix: 'Write your own exploit.',
  },
  {
    code: 19,
    meaning: 'The exploit is not a plain Wasm contract.',
    fix: 'Deploy it from your own wasm.',
  },
  {
    code: 1000,
    meaning: 'Pool error: the pool is frozen.',
    fix: 'Withdraw still works.',
    pool: true,
  },
]

// Claimer errors (zk/anon_claim_contract), shown for the browser commit.
const anonErrors: Record<number, string> = {
  300: 'InvalidPublicInputs',
  301: 'NonCanonical',
  302: 'UnknownRoot',
  303: 'NotAnnounced',
  304: 'RootTooNew',
  305: 'RecipientMismatch',
  306: 'ScopeMismatch',
  307: 'ExploitMismatch',
  308: 'NullifierUsed',
  309: 'ProofRejected',
  310: 'TreeFull',
  311: 'InvalidLeaf',
  312: 'InvalidVk',
  313: 'NoUsableRoot',
}

export interface DecodedError {
  code: number | null
  name: string | null
  message: string
}

const CONTRACT_ERR = /Error\(Contract, #(\d+)\)/
const AUTH_ERR = /Error\(Auth, [A-Za-z]+\)/

/** Turns a simulation or host error string into a named error with a short hint. */
export function decodeError(
  raw: string,
  map: ErrorMap,
  scope: 'tripwire' | 'pool' = 'tripwire',
): DecodedError {
  const m = CONTRACT_ERR.exec(raw)
  if (m?.[1]) {
    const code = Number(m[1])
    const anon = anonErrors[code]
    if (anon) return { code, name: anon, message: `#${code} ${anon}` }
    const table = code >= 1000 ? map.pool : map[scope]
    const name = table[String(code)] ?? null
    const hint = errorGuide.find((g) => g.code === code)
    const label = name ? `#${code} ${name}` : `#${code}`
    return {
      code,
      name,
      message: hint ? `${label}. ${hint.meaning} ${hint.fix}` : label,
    }
  }
  if (AUTH_ERR.test(raw)) {
    return {
      code: null,
      name: 'Auth',
      message:
        'Authorization failed. If the exploit pulls tokens, it must pre-authorize the nested transfer with authorize_as_current_contract.',
    }
  }
  return {
    code: null,
    name: null,
    message: raw.replace(/\s+/g, ' ').slice(0, 240),
  }
}
