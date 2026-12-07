# core-platform's images (feature 008, research R16).
#
# - runtime (the default, published as ghcr.io/avrik-ai/core-platform): the reference console as Next's standalone
#   server, plus the `core-platform` command for one-off migrations, seeding and audit retention. Production
#   dependencies only, no development credentials, and seeding refused unless CORE_PLATFORM_ALLOW_SEED=true with
#   NODE_ENV other than production (constitution Principle VII).
# - dev: the full workspace with dev dependencies, for this repository's compose file (the playground, the example
#   module's migrations and seed). compose.yaml builds it with `target: dev`.
#
# The build stage runs on the build machine's platform: its output is plain JavaScript and WASM, so only the runtime
# stage runs per target platform (linux/amd64 and linux/arm64).

# Base images are named by digest as well as tag, so a build gets the image that was checked, not whatever the tag
# points to that day. To move to a newer one: `docker buildx imagetools inspect node:24-slim`, and put its digest here.
FROM --platform=$BUILDPLATFORM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# Placeholders for the build only: the console refuses to start without real values (examples/console/settings.ts).
RUN DATABASE_URL=postgres://build@127.0.0.1:9/none \
    CORE_PLATFORM_BASE_URL=http://localhost:3000 \
    CORE_PLATFORM_AUTH_SECRET=build-time-placeholder-never-used-to-serve \
    CORE_PLATFORM_STANDALONE=1 pnpm console:build \
  && node scripts/build-cli.ts \
  && rm -rf examples/console/.next/standalone/node_modules/.pnpm/sharp* \
            examples/console/.next/standalone/node_modules/.pnpm/@img+* \
  && pnpm licenses list --json > /tmp/licenses.json \
  && node scripts/image-notices.ts examples/console/.next/standalone THIRD_PARTY_NOTICES-image.md --listing /tmp/licenses.json

FROM deps AS dev
COPY . .
RUN DATABASE_URL=postgres://build@127.0.0.1:9/none \
    CORE_PLATFORM_BASE_URL=http://localhost:3000 \
    CORE_PLATFORM_AUTH_SECRET=build-time-placeholder-never-used-to-serve \
    sh -c "pnpm build && pnpm console:build"
EXPOSE 3000
CMD ["pnpm", "start"]

FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runtime
ARG VERSION=0.0.0
ARG REVISION=unknown
ARG CREATED=unknown
LABEL org.opencontainers.image.source="https://github.com/avrik-ai/core-platform" \
      org.opencontainers.image.title="core-platform" \
      org.opencontainers.image.description="The core-platform reference console and its migrate and seed commands" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.created="$CREATED"
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# The standalone server and the modules it traced, then its static files.
COPY --from=build --chown=node:node /app/examples/console/.next/standalone ./
COPY --from=build --chown=node:node /app/examples/console/.next/static ./examples/console/.next/static
COPY --from=build --chown=node:node /app/examples/console/public ./examples/console/public
# The CLI reads migrations from ../src/db/migrations and loads cedar-wasm as an installed package.
COPY --from=build --chown=node:node /app/dist/cli.mjs ./dist/cli.mjs
COPY --from=build --chown=node:node /app/src/db/migrations ./src/db/migrations
COPY --from=build --chown=node:node /app/LICENSE /app/THIRD_PARTY_NOTICES.md /app/THIRD_PARTY_NOTICES-image.md ./
RUN ln -s "/app/$(ls -d node_modules/.pnpm/@cedar-policy+cedar-wasm@*/node_modules/@cedar-policy)" node_modules/@cedar-policy \
  && printf '#!/bin/sh\nexec node /app/dist/cli.mjs "$@"\n' > /usr/local/bin/core-platform \
  && chmod +x /usr/local/bin/core-platform \
  && mkdir -p /var/lib/core-platform && chown node:node /var/lib/core-platform
# What each console instance has seen of the database, which is how it notices one put back from an older copy
# (docs/security.md). Mount a volume here that outlasts the container.
ENV CORE_PLATFORM_STATE_DIR=/var/lib/core-platform
VOLUME /var/lib/core-platform
USER node
EXPOSE 3000
CMD ["node", "examples/console/server.js"]
