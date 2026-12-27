FROM node:22-bookworm-slim AS build
WORKDIR /app

RUN npm install --global pnpm@11.24.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/ ./packages/
COPY apps/web/ ./apps/web/
RUN pnpm --filter @music/web... install --frozen-lockfile

ARG PUBLIC_API_BASE_URL=http://localhost:4322
ENV ASTRO_DEPLOY_TARGET=node \
    PUBLIC_API_BASE_URL=$PUBLIC_API_BASE_URL
RUN pnpm --filter @music/web build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4321

WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
WORKDIR /app/apps/web
USER node
EXPOSE 4321

CMD ["node", "dist/server/entry.mjs"]
