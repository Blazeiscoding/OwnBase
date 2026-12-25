# Build the bundled server + web client, then ship a tiny runtime image.
#
# The server and the client are JavaScript, the same for every architecture,
# so they are built once on the build machine's own platform and only the
# last stage is per-architecture. Built for arm64 under emulation instead,
# installing and bundling took many minutes.
#
# Dependencies first, from the lockfile alone (REV-08): `pnpm fetch` fills the
# store from pnpm-lock.yaml, so an edit to the source reuses this stage and a
# change to the lockfile (or the pnpm version or settings) redoes it.
FROM --platform=$BUILDPLATFORM node:24-alpine AS deps
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch

FROM deps AS build
COPY . .
# Only what the image ships: the server and the packages it bundles, the web
# client among them; nothing of the desktop app or the test tooling.
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --offline --frozen-lockfile --filter "ownbase-server..."
# The image has no .git to ask which source it is (IMP-08); CI passes the
# commit, and a release its version. Declared after installing, so a new
# commit reuses that step. Build arguments reach RUN as environment variables.
ARG GITHUB_SHA=unknown
ARG OWNBASE_VERSION=
ENV GITHUB_SHA=${GITHUB_SHA}
RUN pnpm --filter @ownbase/web build && pnpm --filter ownbase-server build

FROM node:24-alpine
# The server is one bundled file that needs only node. npm, npx and corepack
# come with the base image, run nothing here, and carry their own
# dependencies, such as tar, whose advisories the weekly image scan would
# otherwise report against OwnBase.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
# Alpine publishes fixes (busybox, ssl_client) before the node image is
# rebuilt on them, so the image takes them here rather than waiting.
RUN apk upgrade --no-cache
# Fixed ids, so a bind mount can be given to this account ahead of time
# (docs/DEPLOYMENT.md, "Data in a folder of your own"). They are the ids these
# commands chose before they were fixed, so volumes from earlier images still
# belong to it.
RUN addgroup -S -g 101 ownbase && adduser -S -u 100 -G ownbase ownbase
# /backups is where the compose file's backups volume goes (--backup-dir). A
# named volume takes the owner of the folder it is mounted on the first time,
# so the server can write there without root.
RUN mkdir -p /data /backups /app && chown ownbase:ownbase /data /backups /app
USER ownbase
WORKDIR /app
COPY --from=build /repo/apps/server-cli/dist ./
# Node keeps the server's compiled code here, so a start skips compiling the
# 5 MB bundle (about 50 ms of a 200 ms start). Filled once now, as the image's
# own Node, and kept current by the server as it runs; a cache that does not
# match is ignored.
ENV NODE_COMPILE_CACHE=/app/.compile-cache
RUN node ownbase-server.js --help > /dev/null
VOLUME /data
EXPOSE 8543
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8543/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# The source label is what links the package on GitHub to the repository.
ARG GITHUB_SHA=unknown
ARG OWNBASE_VERSION=
LABEL org.opencontainers.image.title="OwnBase" \
      org.opencontainers.image.description="Self-hosted team chat: the OwnBase server and its browser client." \
      org.opencontainers.image.source="https://github.com/Blazeiscoding/OwnBase" \
      org.opencontainers.image.url="https://ownbase.site" \
      org.opencontainers.image.licenses="MIT AND LicenseRef-OwnBase-Enterprise" \
      org.opencontainers.image.version="${OWNBASE_VERSION}" \
      org.opencontainers.image.revision="${GITHUB_SHA}"
# mDNS is pointless inside a container; hosts on a LAN should run the binary directly.
ENTRYPOINT ["node", "ownbase-server.js", "--data", "/data", "--no-mdns"]
