FROM node:22-bookworm-slim AS dependencies
WORKDIR /app

RUN npm install --global pnpm@11.24.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/ ./packages/
COPY apps/api/ ./apps/api/
RUN pnpm --filter @music/api... install --prod --frozen-lockfile

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=development \
    PORT=4322 \
    PGLITE_DATA_DIR=/var/lib/discovery-music/pglite

RUN install -d -o node -g node /var/lib/discovery-music
COPY --from=dependencies --chown=node:node /app /app
WORKDIR /app/apps/api
USER node
EXPOSE 4322

CMD ["node", "--import", "tsx", "src/dev.ts"]
