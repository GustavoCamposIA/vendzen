# Imagens de produção do Leadify (ADR 0025). Contexto de build: a raiz do repositório.
#   docker build -f infra/Dockerfile --target web    -t leadify-web .
#   docker build -f infra/Dockerfile --target worker -t leadify-worker .
# A imagem não leva segredo nem domínio: tudo vem do ambiente em tempo de execução.

ARG NODE_IMAGE=node:22-slim

# --- dependências (cache enquanto o lockfile não muda) ------------------------
FROM ${NODE_IMAGE} AS deps
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc* ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/channels/package.json packages/channels/
COPY packages/ai/package.json packages/ai/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

# --- código + build do Next em modo standalone --------------------------------
FROM deps AS build
COPY . .
ENV LEADIFY_STANDALONE=1
RUN pnpm --filter web build

# --- web: só o servidor standalone ---------------------------------------------
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

# --- worker (e ferramentas: admin:grant) ---------------------------------------
# Roda o TypeScript com tsx, como em dev; leva o monorepo (pacotes internos são código-fonte).
FROM deps AS worker
ENV NODE_ENV=production WORKER_HEARTBEAT_FILE=/tmp/worker-heartbeat
COPY --chown=node:node packages packages
COPY --chown=node:node apps/worker apps/worker
COPY --chown=node:node tsconfig.base.json ./
USER node
WORKDIR /repo/apps/worker
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const s=require('fs').statSync(process.env.WORKER_HEARTBEAT_FILE);process.exit(Date.now()-s.mtimeMs<120000?0:1)"
CMD ["node", "--import", "tsx", "src/main.ts"]
