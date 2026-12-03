FROM node:22.23.3-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY dependency-patches/ ./dependency-patches/
COPY packages/ ./packages/
COPY scripts/aibert-dev/start-sharing-relay.mjs ./scripts/aibert-dev/
RUN pnpm --filter @aibert/agent-net-relay... install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @aibert/agent-net-relay exec esbuild /src/scripts/aibert-dev/start-sharing-relay.mjs \
    --bundle --platform=node --target=node22 --format=esm --outfile=/out/relay.mjs \
    --external:bufferutil --external:utf-8-validate \
    --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"

FROM node:22.23.3-bookworm-slim
COPY --from=build /out/relay.mjs /app/relay.mjs
RUN install -d -m 0700 -o node -g node /var/lib/aibert-relay
USER node
ENTRYPOINT ["node", "/app/relay.mjs"]
