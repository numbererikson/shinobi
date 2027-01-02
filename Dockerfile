# Shinobi remote mode: dashboard + MCP streamable HTTP endpoint in one container.
#
#   docker build -t shinobi .
#   docker run -d -p 127.0.0.1:8765:8765 -v shinobi-data:/data \
#     -e SHINOBI_DASHBOARD_TOKEN=<long-random-token> shinobi
#
# The SQLite database AND installed plugins live in /data — always mount a
# volume there or every restart wipes your project memory and any plugins.
# Shinobi runs as the account `shinobi` (uid 10001): give `docker exec`
# `--user shinobi` for commands other than Shinobi's own.
# See docs/remote-mcp.md for the full deployment guide.

# Base image pinned by digest (multi-arch index), same in every stage.
# Upstream rebuilds node:24-slim often; an unpinned tag changes every layer of
# our image and turns each upgrade into a full ~120 MB pull. Dependabot
# proposes digest bumps (security fixes) as their own PRs.
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY dashboard-spa/package.json dashboard-spa/package-lock.json dashboard-spa/
# prepare (dist bootstrap) is skipped here; we build explicitly below.
RUN npm ci --ignore-scripts \
  && npm rebuild better-sqlite3 \
  && npm ci --prefix dashboard-spa --no-audit --no-fund

COPY tsconfig.json ./
COPY src src
COPY dashboard-spa dashboard-spa
RUN npx tsc && npm run build:spa

# The dependency manifests without Shinobi's own version. A release bumps
# "version" in package.json and package-lock.json; copied as they are, that
# alone rebuilt node_modules and made every server download it again. With
# the version blanked the copy is identical until a dependency really changes.
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS manifests
WORKDIR /m
COPY package.json package-lock.json ./
RUN node -e "const fs = require('fs'); \
  for (const f of ['package.json', 'package-lock.json']) { \
    const j = JSON.parse(fs.readFileSync(f, 'utf8')); \
    j.version = '0.0.0'; \
    if (j.packages && j.packages['']) j.packages[''].version = '0.0.0'; \
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n'); \
  }"

# Production dependencies in their own stage, keyed only by the dependencies.
# With the build cache in the registry (the release workflow) this layer keeps the
# same digest between releases, so an upgrade downloads just the new app code
# instead of all of node_modules. docker-build checks it within one build;
# the release workflow reports what each upgrade really downloads.
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS prod-deps
WORKDIR /app
COPY --from=manifests /m/package.json /m/package-lock.json ./
# The built-in embedding provider (optional @huggingface/transformers) ships
# ONNX Runtime for every OS and CPU, and a browser build its Node bundle does
# not load. Keep only this image's own binary: ~300 MB less.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  && npm rebuild better-sqlite3 \
  && ARCH="$(node -p process.arch)" \
  && find node_modules/onnxruntime-node/bin -mindepth 2 -maxdepth 2 ! -name linux -exec rm -rf {} + \
  && find node_modules/onnxruntime-node/bin -mindepth 3 -maxdepth 3 ! -name "$ARCH" -exec rm -rf {} + \
  && rm -rf node_modules/onnxruntime-web

FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ENV NODE_ENV=production \
    SHINOBI_CONFIG_DIR=/data \
    SHINOBI_DB_PATH=/data/shinobi.db \
    SHINOBI_PLUGINS_DIR=/data/plugins \
    SHINOBI_DASHBOARD_PORT=8765 \
    SHINOBI_RUN_AS=shinobi
# git powers `shinobi sync` (DB snapshot push/pull to a private repo) —
# without it the sync feature is dead inside the container.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# Shinobi runs as this account, never as root. The container starts as root
# only so that Shinobi can hand /data to it (a volume from an older image is
# root's) and switch to it before anything else runs (src/lib/run-as.ts):
# the server, plugins, git, and a CLI command from a plain `docker exec`.
# Not the base image's `node` (uid 1000): on many hosts 1000 is the first
# account, and that one is often allowed to use Docker. The code in /app stays
# root's, so the account cannot change what it runs.
RUN groupadd --system --gid 10001 shinobi \
  && useradd --system --uid 10001 --gid shinobi --home-dir /home/shinobi --create-home --shell /usr/sbin/nologin shinobi \
  && install -d -o shinobi -g shinobi /data
WORKDIR /app

COPY --from=prod-deps /app/node_modules node_modules
# Plugins that are part of Shinobi (the Themes plugin), loaded next to those in /data/plugins.
# Below the app code: a version bump changes only the last three layers (the image check).
COPY bundled-plugins bundled-plugins
COPY --from=build /app/dist dist
COPY package.json ./
COPY migrations migrations
COPY docs/plugin-development.md docs/

VOLUME /data
EXPOSE 8765

# The probe compose.yaml uses, for `docker run` and every other runtime.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.SHINOBI_DASHBOARD_PORT || 8765) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Non-loopback bind → token auth turns on automatically (set
# SHINOBI_DASHBOARD_TOKEN to control the token, otherwise one is generated
# and persisted under /data).
CMD ["node", "dist/cli.js", "serve", "--host", "0.0.0.0"]
