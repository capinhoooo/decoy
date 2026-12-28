import { queryOptions, useQuery } from '@tanstack/react-query'
import {
  fetchAlerts,
  fetchErrors,
  fetchEvents,
  fetchFleet,
  fetchProofs,
  fetchStatus,
  fetchVerify,
  fetchZk,
} from '@/lib/api'
import { localErrorMap } from '@/lib/errors'
import { staticProofs } from '@/lib/proofs'
import { recordedView } from '@/lib/zk'

export const statusQuery = queryOptions({
  queryKey: ['status'],
  queryFn: fetchStatus,
  refetchInterval: 10_000,
})

export const fleetQuery = queryOptions({
  queryKey: ['fleet'],
  queryFn: fetchFleet,
  refetchInterval: 15_000,
})

export const proofsQuery = queryOptions({
  queryKey: ['proofs'],
  queryFn: fetchProofs,
  // Static proofs render immediately (and on the server); the API copy replaces them.
  initialData: staticProofs,
  initialDataUpdatedAt: 0,
  staleTime: 60_000,
})

export const eventsQuery = queryOptions({
  queryKey: ['events'],
  queryFn: () => fetchEvents(30),
  refetchInterval: 20_000,
})

export const useStatus = () => useQuery(statusQuery)
export const useFleet = () => useQuery(fleetQuery)
export const useProofs = () => useQuery(proofsQuery).data
export const useEvents = () => useQuery(eventsQuery)

export const alertsQuery = queryOptions({
  queryKey: ['alerts'],
  queryFn: () => fetchAlerts(20),
  refetchInterval: 20_000,
})

export const errorsQuery = queryOptions({
  queryKey: ['errors'],
  queryFn: fetchErrors,
  initialData: localErrorMap,
  initialDataUpdatedAt: 0,
  staleTime: 3_600_000,
})

export const useAlerts = () => useQuery(alertsQuery)
export const useErrorMap = () => useQuery(errorsQuery).data

export const verifyQuery = queryOptions({
  queryKey: ['verify'],
  queryFn: fetchVerify,
  refetchInterval: 30_000,
})

export const useVerify = () => useQuery(verifyQuery)

export const zkQuery = queryOptions({
  queryKey: ['zk'],
  queryFn: fetchZk,
  // The recorded run renders at once (and on the server); a live read replaces it.
  initialData: { view: recordedView(), source: 'recorded' as const },
  initialDataUpdatedAt: 0,
  refetchInterval: 15_000,
})

export const useZk = () => useQuery(zkQuery)
