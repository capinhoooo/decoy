import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { SavedCommit } from '@/lib/commits'
import ActionStatus from '@/components/actions/ActionStatus'
import WalletBar, { useWalletBlock } from '@/components/actions/WalletBar'
import WalletScope from '@/components/wallet/WalletScope'
import { useWalletApi } from '@/components/wallet/context'
import { Button } from '@/components/ui/Button'
import { Card, SectionTitle } from '@/components/ui/Card'
import { AddressLink } from '@/components/ui/AddressLink'
import { useStatus } from '@/hooks/queries'
import { useContractAction } from '@/hooks/useContractAction'
import { fetchCommitment } from '@/lib/api'
import { randomSalt } from '@/lib/commitment'
import { loadCommits, removeCommit, saveCommit } from '@/lib/commits'
import { errorGuide } from '@/lib/errors'
import { shorten } from '@/lib/explorer'

const CONTRACT = /^C[A-Z2-7]{55}$/
const SALT = /^[0-9a-f]{64}$/i
const field =
  'h-14 w-full rounded-2xl border-0 bg-mist px-4 font-mono text-sm text-abyss ring-1 ring-abyss/15 placeholder:text-deep/50 focus-visible:ring-2 focus-visible:ring-tide'

const notWasmGuide = errorGuide.find((g) => g.code === 19)

