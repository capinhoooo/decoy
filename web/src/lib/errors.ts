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

