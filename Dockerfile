# syntax=docker/dockerfile:1

# ---- Stage 1: build everything (workspace) ----
FROM node:25-alpine AS builder
WORKDIR /app
RUN npm install -g pnpm@9
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
RUN pnpm -r build

# ---- Stage 2: prune to production deps ----
FROM node:25-alpine AS deps
WORKDIR /app
RUN npm install -g pnpm@9
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --prod

# ---- Stage 3: runtime ----
FROM node:25-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV WEB_DIST=/app/apps/web/dist
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages ./packages
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=deps /app/packages/db/node_modules ./packages/db/node_modules
COPY package.json pnpm-workspace.yaml ./
RUN ln -s /app/packages/db/node_modules/postgres /app/node_modules/postgres
EXPOSE 3000
CMD ["sh", "-c", "node --import tsx scripts/migrate.ts && node apps/api/dist/server.js"]
