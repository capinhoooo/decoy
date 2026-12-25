// Scheduled: bump() on its 6 h schedule or early on a low TTL, then the owner's account,
// policy and verifiers when under 7 days. The last bump lives in the database.
import { runtime } from '../../src/netlify.ts';

export default async (): Promise<void> => {
  const rt = runtime();
  if (rt.config.keeperEnabled) await rt.keepalive();
};

export const config = { schedule: '0 * * * *' };
