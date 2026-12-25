// Scheduled: one events-indexer pass (Netlify caps scheduled runs at 30 s; the cursor resumes the next run).
import { runtime } from '../../src/netlify.ts';

export default async (): Promise<void> => {
  await runtime().events();
};

export const config = { schedule: '*/5 * * * *' };
