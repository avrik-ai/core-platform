# The one-command playground and reference console (constitution Principle VII). See compose.yaml.
# The image applies no seed data: only compose's one-off seed tasks do, with CORE_PLATFORM_ALLOW_SEED.
FROM node:24-slim
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm console:build
EXPOSE 3000
CMD ["pnpm", "start"]
