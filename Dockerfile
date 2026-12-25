# svgedit's container image: the built editor, served by the Node server in src/server.
#
# Both stages use one base, pinned by digest so a build does not change under us. It is written
# out on both FROM lines because Dependabot, which moves it, does not follow an ARG there.
# docker-images.json holds the same reference; a unit test fails when the three differ.

# The built files are the same on every platform, so this stage never runs emulated.
FROM --platform=$BUILDPLATFORM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /src

# Only the manifests first, so a source change reuses the installed packages.
COPY package.json package-lock.json ./
COPY packages/svgcanvas/package.json packages/svgcanvas/
RUN npm ci --ignore-scripts

COPY . .
# dist/editor/tests holds pages and sources for the browser tests. One of those pages opens any
# address its URL names, so it must never be served to the public.
RUN npm run build && rm -r dist/editor/tests

# The package.json and lockfile of the server alone, the same ones the desktop packages use.
RUN node scripts/release/stage.ts --manifests /server

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime

LABEL org.opencontainers.image.title="svgedit" \
      org.opencontainers.image.description="SVG editor for the browser" \
      org.opencontainers.image.source="https://github.com/bilbospocketses/svgedit" \
      org.opencontainers.image.url="https://github.com/bilbospocketses/svgedit" \
      org.opencontainers.image.licenses="GPL-3.0-only"

# The upgrade is for the packages in the pinned base: it brings Debian's security fixes that
# are newer than the base, which a new digest often does not have either.
RUN export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get upgrade --yes --no-install-recommends \
 && apt-get install --yes --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /server ./

# Only what the server imports, at the versions the repo locks: the editor's own packages are
# already bundled into its files. It is a fresh install, not a pruned copy of the build stage's
# packages: pruning can leave development packages behind, compiler included. The check fails the
# build if one gets in. Nothing here runs a package manager, and the ones in the base bring
# vulnerabilities, so they go too.
RUN npm ci --ignore-scripts \
 && rm -rf /root/.npm /usr/local/lib/node_modules /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && found="$(find / -xdev \( -name typescript -o -name '@typescript' -o -name tsc \))" \
 && if [ -n "$found" ]; then echo "TypeScript is in the runtime image: $found" >&2; exit 1; fi

COPY --from=build /src/dist/editor dist/editor
COPY --from=build /src/dist/server dist/server
COPY LICENSE LICENSE-MIT.txt AUTHORS THIRD-PARTY-NOTICES.md ./

RUN install --directory --owner=node --group=node /data

# SVGEDIT_WEB_PORT also turns off the server's move to the next free port, which would leave
# the published port pointing at nothing. SVGEDIT_BIND_HOST is what makes the server reachable
# from outside the container; it also turns off the Host header check, because the image cannot
# know the name it is reached by. In that state createServer() refuses to take API handlers.
ENV NODE_ENV=production \
    SVGEDIT_DOCKER=1 \
    SVGEDIT_BIND_HOST=0.0.0.0 \
    SVGEDIT_WEB_PORT=8100 \
    SVGEDIT_DATA_ROOT=/data

USER node
VOLUME /data
EXPOSE 8100

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.SVGEDIT_WEB_PORT || 8100}/healthz`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Node as PID 1 does not reap orphaned processes; tini does, and passes signals on.
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/server/index.js"]
