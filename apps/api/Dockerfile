FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/map-core/package.json packages/map-core/
COPY apps/api/package.json apps/api/

RUN npm ci --workspace=@fleetos/shared-types --workspace=@fleetos/api

COPY packages/shared-types packages/shared-types
COPY apps/api apps/api

RUN npm run build --workspace=@fleetos/shared-types \
  && npm run prisma:generate --workspace=@fleetos/api \
  && npm run build --workspace=@fleetos/api

FROM node:22-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/map-core/package.json packages/map-core/
COPY apps/api/package.json apps/api/

RUN npm ci --omit=dev --workspace=@fleetos/shared-types --workspace=@fleetos/api

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Upgrade base Alpine OS packages (busybox/openssl/zlib/musl) and strip unused build package managers (npm/yarn/corepack)
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*

COPY --from=prod-deps /app/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/packages/shared-types/package.json ./packages/shared-types/
COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma

USER node
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/v1/health/ready || exit 1

CMD ["node", "apps/api/dist/main.js"]
