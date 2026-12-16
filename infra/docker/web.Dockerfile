# VEYRA Sales web app (Next.js). Build from the repository root:
#   docker build -f infra/docker/web.Dockerfile --build-arg API_ORIGIN=http://api.internal:4000 -t veyra-sales-web .
# API_ORIGIN is where the web server proxies /api/v1 (the browser only ever talks to the web origin).
# Next.js fixes rewrites at build time, so it is a build argument, not a runtime variable.

FROM node:22-bookworm-slim AS build
ARG API_ORIGIN
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1 API_ORIGIN=$API_ORIGIN
RUN test -n "$API_ORIGIN" || (echo "Set --build-arg API_ORIGIN" && exit 1)
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile --filter "@veyra-sales/web..." --filter veyra-sales
RUN pnpm --filter @veyra-sales/money run build \
 && pnpm --filter @veyra-sales/country-packs run build \
 && pnpm --filter @veyra-sales/web run build
RUN pnpm --filter @veyra-sales/web deploy --prod --legacy /out && cp -r apps/web/.next /out/.next

FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
