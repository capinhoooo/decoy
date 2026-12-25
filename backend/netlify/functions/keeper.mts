// Scheduled: one keeper pass, poke or trip_breach when the chain allows it. Permissionless.
import { runtime } from '../../src/netlify.ts';

export default async (): Promise<void> => {
  const rt = runtime();
  if (rt.config.keeperEnabled) await rt.keeper();
};

export const config = { schedule: '*/15 * * * *' };
