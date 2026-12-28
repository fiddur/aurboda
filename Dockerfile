# Combined Aurboda image - web frontend + backend API
# Uses nginx to serve static files and proxy /api to the Node.js backend

# Build stage - builds api-spec and web frontend
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder
RUN npm install -g pnpm@10.33.4
WORKDIR /app

# Copy workspace files
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.json ./
COPY apps/web/package.json apps/web/
COPY apps/backend/package.json apps/backend/
COPY packages/api-spec/package.json packages/api-spec/

# Install all dependencies
RUN pnpm install --frozen-lockfile

# Copy source and build
COPY packages/api-spec/ packages/api-spec/
COPY apps/web/ apps/web/
RUN pnpm --filter @aurboda/api-spec build && pnpm --filter aurboda-web build

# Generate OpenAPI spec and HTML documentation
RUN pnpm --filter @aurboda/api-spec generate:openapi && pnpm --filter @aurboda/api-spec generate:html

# Production stage
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

# Install nginx + fontconfig (librsvg, via sharp, needs a registered font to
# rasterize SVG <text> in server-rendered images — the base image ships none).
# postgresql17-client provides pg_dump for the per-user data export; its major
# must be at least the database server's (postgis/postgis:16 in docker-compose.yml).
# 17 because Alpine 3.25 has no postgresql16-client.
# su-exec starts the backend as the unprivileged node user (entrypoint.sh).
RUN apk add --no-cache nginx fontconfig postgresql17-client su-exec

# Install pnpm
RUN npm install -g pnpm@10.33.4

WORKDIR /app

# Copy workspace files and install production dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/backend/package.json ./apps/backend/
COPY packages/api-spec/package.json ./packages/api-spec/
RUN pnpm install --frozen-lockfile --prod

# Copy built api-spec from builder
COPY --from=builder /app/packages/api-spec/dist ./packages/api-spec/dist

# Copy backend source (Node 26 runs TypeScript directly via built-in type stripping)
COPY tsconfig.json ./
COPY CHANGELOG.md ./
COPY apps/backend/src ./apps/backend/src

# Register the bundled Liberation fonts so librsvg/sharp can render SVG text
# (feed chart images) instead of tofu boxes — the base image has no fonts.
RUN mkdir -p /usr/share/fonts/liberation \
 && cp apps/backend/src/assets/fonts/*.ttf /usr/share/fonts/liberation/ \
 && fc-cache -f

# Copy built web frontend
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

# Copy generated API documentation
COPY --from=builder /app/packages/api-spec/generated/api-docs.html /usr/share/nginx/html/apispec/index.html

# Copy nginx config and entrypoint
COPY nginx.conf /etc/nginx/http.d/default.conf
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# The Android app this server carries, put there by docker.yml; a build from source has only .gitkeep.
# Late, since it changes with every build.
COPY apk ./apk

ARG BUILD_SHA=unknown
ARG APP_VERSION=
ENV NODE_ENV=production
ENV BUILD_SHA=${BUILD_SHA}
ENV APP_VERSION=${APP_VERSION}
# Lets the backend serve /u/* share pages with crawler-visible <head> meta by
# injecting into the same index.html nginx serves.
ENV WEB_INDEX_PATH=/usr/share/nginx/html/index.html
EXPOSE 80

# /api/status goes through nginx to the backend, which only listens once startup
# is done, and reads the central DB — so healthy means all three answer.
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1/api/status >/dev/null || exit 1

STOPSIGNAL SIGTERM
CMD ["/entrypoint.sh"]
