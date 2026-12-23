# Vite runs on Node here: under Bun on Linux the build exceeded a 4 GB Docker VM.
FROM node:24.9.0-slim AS build
COPY --from=oven/bun:1.4.4-slim /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# Public values, baked into the client bundle and the CSP at build time.
ARG VITE_API_URL=http://localhost:3700
ARG VITE_RPC_URL=https://soroban-testnet.stellar.org
ENV VITE_API_URL=$VITE_API_URL \
    VITE_RPC_URL=$VITE_RPC_URL
# Without ../proofs in the build context, slim-proofs keeps the committed src/data copy.
ENV NODE_OPTIONS=--max-old-space-size=2048
RUN bun scripts/slim-proofs.ts && node node_modules/vite/bin/vite.js build

FROM oven/bun:1.4.4-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3200
COPY --from=build /app/.output ./.output
USER bun
EXPOSE 3200
CMD ["bun", ".output/server/index.mjs"]
