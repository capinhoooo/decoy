FROM oven/bun:1.4.4-slim

# Prisma's schema engine needs openssl; the slim image only ships ca-certificates.
RUN apt-get update -qq \
  && apt-get install -qq -y --no-install-recommends openssl \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PRISMA_HIDE_UPDATE_MESSAGE=1 \
    PROOFS_PATH=/proofs/testnet.json

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY prisma.config.ts tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
# generate does not connect; the config only needs DATABASE_URL to be defined.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build bunx prisma generate

USER bun
EXPOSE 3700
# The database only exists at run time, so migrations apply on start.
CMD ["sh", "-c", "bunx prisma migrate deploy && exec bun run src/index.ts"]
