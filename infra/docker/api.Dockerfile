# VEYRA Sales API, background worker and migrations (docs/deployment/DEPLOYMENT.md).
# Build from the repository root:
#   docker build -f infra/docker/api.Dockerfile --target api -t veyra-sales-api .
#   docker build -f infra/docker/api.Dockerfile --target migrate -t veyra-sales-migrate .
# The same api image runs the HTTP API and, with JOBS_ENABLED=true, the background worker.

FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY database ./database
COPY apps/api ./apps/api
RUN pnpm install --frozen-lockfile --filter "@veyra-sales/api..." --filter "@veyra-sales/database" --filter veyra-sales
RUN pnpm --filter @veyra-sales/money run build \
 && pnpm --filter @veyra-sales/country-packs run build \
 && pnpm --filter @veyra-sales/contracts run build \
 && pnpm --filter @veyra-sales/api run build
# A self-contained copy of the API with production dependencies only.
RUN pnpm --filter @veyra-sales/api deploy --prod --legacy /out

# One-off migration task: run with DATABASE_OWNER_URL and DB_APP_PASSWORD from the secret manager.
FROM build AS migrate
WORKDIR /repo/database
USER node
CMD ["node", "--import", "tsx", "scripts/migrate.ts", "up"]

FROM node:22-bookworm-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
