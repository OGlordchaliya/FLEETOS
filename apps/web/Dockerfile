FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/map-core/package.json packages/map-core/
COPY apps/web/package.json apps/web/

RUN npm ci --workspace=@fleetos/shared-types --workspace=@fleetos/map-core --workspace=@fleetos/web

COPY packages/shared-types packages/shared-types
COPY packages/map-core packages/map-core
COPY apps/web apps/web

RUN npm run build --workspace=@fleetos/shared-types \
  && npm run build --workspace=@fleetos/map-core \
  && npm run build --workspace=@fleetos/web

FROM node:22-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/map-core/package.json packages/map-core/
COPY apps/web/package.json apps/web/

RUN npm ci --omit=dev --workspace=@fleetos/shared-types --workspace=@fleetos/map-core --workspace=@fleetos/web

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Upgrade base Alpine OS packages and strip unused runtime package managers (app boots via node directly)
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*

COPY --from=prod-deps /app/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared-types/package.json ./packages/shared-types/
COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/packages/map-core/package.json ./packages/map-core/
COPY --from=builder /app/packages/map-core/dist ./packages/map-core/dist
COPY --from=builder /app/apps/web/.next ./apps/web/.next
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/apps/web/package.json ./apps/web/

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/ || exit 1

CMD ["node", "node_modules/next/dist/bin/next", "start", "apps/web", "-p", "3000"]
