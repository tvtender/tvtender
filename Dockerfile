# Built by GitHub Actions (the VPS has too little RAM to run `next build`).

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npx prisma generate && npm run build

FROM base AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# Prisma CLI for `migrate deploy` at startup; keep in sync with package.json.
RUN npm install -g prisma@6.19.3 && npm cache clean --force

COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
# The Prisma client itself comes with the standalone build, cut down to what is used. (All of node_modules/@prisma would
# add 117 MB: engines for the command line, which has its own above, and drivers for other databases.)
COPY --from=builder --chown=node:node /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=node:node /app/node_modules/bcryptjs ./node_modules/bcryptjs
COPY --chown=node:node prisma ./prisma
# Shown on Admin → Settings → About this server (the build workflow passes the commit).
ARG APP_COMMIT=dev
ENV APP_COMMIT=$APP_COMMIT
# Set only by the release workflow (the tag's version); other builds show as development builds.
ARG APP_VERSION=
ENV APP_VERSION=$APP_VERSION
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node docker-entrypoint.sh ./

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["sh", "./docker-entrypoint.sh"]
