FROM node:24-bookworm-slim AS build
# Shared domain files in /app/src also resolve dependencies and ESM mode from /app.
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY server/tsconfig.json ./server/
COPY server/src ./server/src
COPY src/domain ./src/domain
RUN pnpm exec tsc -p server/tsconfig.json

FROM node:24-bookworm-slim
WORKDIR /app/server
ENV NODE_ENV=production SYNC_DATA_DIR=/data HOST=0.0.0.0 PORT=8787
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/src/index.js"]
