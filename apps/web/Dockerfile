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

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared-types ./packages/shared-types
COPY --from=builder /app/packages/map-core ./packages/map-core
COPY --from=builder /app/apps/web/.next ./apps/web/.next
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/apps/web/package.json ./apps/web/

USER node
EXPOSE 3000

CMD ["npm", "--workspace", "@fleetos/web", "run", "start"]
