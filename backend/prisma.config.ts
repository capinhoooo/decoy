import { config } from 'dotenv';
import { defineConfig, env } from 'prisma/config';

// The Prisma CLI does not load .env itself; in Docker the env comes from compose.
config({ quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DATABASE_URL') },
});
