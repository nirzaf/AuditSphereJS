FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS manifests
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates fontconfig fonts-liberation fonts-noto-core && rm -rf /var/lib/apt/lists/*
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY package.json bun.lock bunfig.toml .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/ui/package.json apps/ui/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/testing/package.json packages/testing/package.json
COPY packages/observability/package.json packages/observability/package.json

FROM manifests AS build
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --ignore-scripts
COPY apps ./apps
COPY packages ./packages
COPY prisma ./prisma
COPY prisma.config.ts tsconfig*.json angular.json ./
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build bun --bun run build

# BuildKit can provision the sandboxed PDF runtime while the application compiles.
FROM manifests AS compatibility
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --ignore-scripts --production
RUN cd packages/server && bun --bun run playwright install --with-deps --only-shell chromium && chmod -R a+rX /ms-playwright && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/server/dist ./packages/server/dist
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/worker/dist ./apps/worker/dist
COPY --from=build /app/dist ./dist
COPY scripts/compatibility-smoke.ts scripts/pdf-render-smoke.ts ./scripts/
ENV NODE_ENV=production HOST=0.0.0.0 WEB_ROOT=/app/dist
USER bun
CMD ["bun", "apps/api/dist/main.js"]
