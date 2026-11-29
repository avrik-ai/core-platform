# The product console's image (docs/products.md). One image runs the console and every one-off task in compose.yaml:
# `pnpm exec core-platform migrate` runs the platform's migrations from the installed package, so they always match
# the platform code the console runs (core-platform research R18).
#
# CORE_PLATFORM_VERSION must equal the @avrik-ai/core-platform version in package.json; the build fails otherwise, so the
# two pins can't drift. A .npmrc next to this file, if any, is used to install and isn't kept in the image.

FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/opt/corepack
COPY package.json ./
# pnpm, at the packageManager version, is kept in the image, so the one-off tasks don't download it.
RUN corepack enable && corepack install && mkdir -p /opt/corepack && chown -R node:node /opt/corepack

FROM base AS build
ARG CORE_PLATFORM_VERSION
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* .npmrc* ./
RUN pinned="$(node -p 'require("./package.json").dependencies["@avrik-ai/core-platform"]')" \
  && if [ -n "$CORE_PLATFORM_VERSION" ] && [ "$pinned" != "$CORE_PLATFORM_VERSION" ]; then \
       echo "package.json pins @avrik-ai/core-platform $pinned, but CORE_PLATFORM_VERSION is $CORE_PLATFORM_VERSION. Change both together." >&2; \
       exit 1; \
     fi \
  && if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install; fi
COPY . .
# Placeholders for the build only: the server refuses to start without real values (settings.ts).
RUN DATABASE_URL=postgres://build@127.0.0.1:9/none \
    CORE_PLATFORM_BASE_URL=http://localhost:3000 \
    CORE_PLATFORM_AUTH_SECRET=build-time-placeholder-never-used-to-serve \
    pnpm build \
  && pnpm prune --prod \
  && rm -rf .next/cache .npmrc

FROM base AS runtime
# The image has production dependencies only, so pnpm mustn't treat the missing dev dependencies as out of date and
# install them before `pnpm exec` and `pnpm <script>`.
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    pnpm_config_verify_deps_before_run=false
COPY --from=build --chown=node:node /app ./
# What each console instance has seen of the database, which is how it notices one put back from an older copy
# (docs/security.md in @avrik-ai/core-platform). Mount a volume here that outlasts the container.
RUN mkdir -p /var/lib/core-platform && chown node:node /var/lib/core-platform
ENV CORE_PLATFORM_STATE_DIR=/var/lib/core-platform
VOLUME /var/lib/core-platform
USER node
EXPOSE 3000
CMD ["pnpm", "start"]
