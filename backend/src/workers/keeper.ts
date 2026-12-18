import type { DeploymentSource } from '../lib/deployment.ts';
import type { Logger } from '../lib/logger.ts';
import { ContractCallError } from '../lib/stellar/errors.ts';
import type { KeeperKey } from '../lib/stellar/keeper-key.ts';
import type { Soroban } from '../lib/stellar/soroban.ts';
import { Tripwire, grew, poolHealth, type FleetStatus, type Health } from '../lib/stellar/tripwire.ts';

export interface PoolReading {
  pool: string;
  breached: boolean;
  health: Health;
  checkpoint: Health;
}

export type KeeperAction = { type: 'trip_breach'; pool: string } | { type: 'poke'; pool: string };

/**
 * One breach freezes the whole fleet, so it wins over every poke. Pokes only
 * go out when value per share strictly rose, since an equal poke is a paid no-op.
 */
export function planKeeper(status: FleetStatus, readings: PoolReading[]): KeeperAction[] {
  if (status.state !== 'armed') return [];
  const hit = readings.find((r) => r.breached);
  if (hit) return [{ type: 'trip_breach', pool: hit.pool }];
  return readings
    .filter((r) => grew(r.health, r.checkpoint))
    .map((r) => ({ type: 'poke' as const, pool: r.pool }));
}

interface KeeperDeps {
  deployments: DeploymentSource;
  soroban: Soroban;
  key: KeeperKey;
  log: Logger;
}

/** Both calls are permissionless: the keeper is a convenience, not a trust assumption. */
export function createKeeper({ deployments, soroban, key, log }: KeeperDeps) {
  return async (): Promise<void> => {
    const d = deployments.current();
    if (!d) return;
    const tw = new Tripwire(soroban, d.tripwireId);
    const status = await tw.status();
    if (status.state !== 'armed') {
      log.debug({ status }, 'keeper: fleet not armed, nothing to do');
      return;
    }
    const pools = await tw.fleet();
    const readings: PoolReading[] = [];
    for (const pool of pools) {
      try {
        const [breached, health, checkpoint] = await Promise.all([
          tw.isBreached(pool),
          poolHealth(soroban, pool),
          tw.checkpoint(pool),
        ]);
        readings.push({ pool, breached, health, checkpoint });
      } catch (err) {
        log.warn({ err, pool }, 'keeper: pool read failed, skipping it this round');
      }
    }

    const actions = planKeeper(status, readings);
    if (actions.length === 0) {
      log.debug({ pools: pools.length }, 'keeper: no pool grew, nothing to send');
      return;
    }
    const signer = await key.get();
    if (!signer) return;
    for (const a of actions) {
      try {
        const tx =
          a.type === 'trip_breach' ? await tw.tripBreach(signer, a.pool) : await tw.poke(signer, a.pool);

        const msg = a.type === 'trip_breach' ? 'keeper: breach tripped, fleet frozen' : 'keeper: poked';
        (a.type === 'trip_breach' ? log.warn : log.info).call(log, { pool: a.pool, ...tx }, msg);
      } catch (err) {
        // Someone else may have tripped or poked first; the chain is the arbiter.
        const known = err instanceof ContractCallError && err.contractError !== null;
        (known ? log.warn : log.error).call(log, { err, action: a }, 'keeper: action failed');
      }
    }
  };
}
