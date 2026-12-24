FROM node:24.24.0-bookworm-slim AS build

WORKDIR /src
RUN apt-get update \
    && apt-get install --no-install-recommends --yes g++ make python3 \
    && rm -rf /var/lib/apt/lists/*
COPY . .
RUN npm install --global --no-audit --no-fund "$(node -p 'require("./package.json").packageManager')"
RUN pnpm install --frozen-lockfile \
    && pnpm run build:native-system \
    && pnpm run build:lib:host \
    && pnpm run build:lib:client \
    && pnpm run build:web \
    && pnpm --filter @deepseek-ai/dsh deploy --prod /out/delta

FROM node:24.24.0-bookworm-slim AS runtime

ENV NODE_ENV=production \
    DSH_HOME=/data/delta \
    DELTA_CLI_NAME=delta

RUN apt-get update \
    && apt-get install --no-install-recommends --yes bash ca-certificates git libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /out/delta/ /app/
COPY --chown=node:node docker/web-container-entrypoint.mjs /app/docker/web-container-entrypoint.mjs
RUN mkdir -p /data/delta /workspace \
    && chown -R node:node /data/delta /workspace

VOLUME ["/data/delta"]
WORKDIR /workspace
USER node
EXPOSE 3080
ENTRYPOINT ["node", "/app/docker/web-container-entrypoint.mjs"]
