# svgedit (personal fork)

A personal hard fork of [SVG-Edit/svgedit](https://github.com/SVG-Edit/svgedit) v7.4.1, shaped
toward standalone desktop distribution and iframe-embeddable use inside
[Control Menu](https://github.com/bilbospocketses/control-menu) and other host applications.

> **No upstream tracking.** This fork was taken as a one-time starter base. Upstream changes are not
> merged. Issues, PRs, and contributions go to the upstream repo, not here.

## Status

Active redevelopment. The fork is being shaped per a locked scope directive:

- **Standalone distribution** — Velopack installers (Windows + Linux) and a Docker image
- **Light/dark theming** — token-driven design system with a one-click light/dark toggle
  (persisted; follows the OS preference by default). See [THEMING.md](THEMING.md).
- **Iframe-embeddable** — clean drop-in for Control Menu and other hosts, with a documented
  `EMBED_API.md` (postMessage RPC, two-way theme sync, swatch-palette injection)
- **Core JS → TypeScript** migration committed
- **`elix` → `Lit`** for UI components
- **English-only** — multi-language support stripped
- **Slim dependency surface** — every dependency justifies its weight

See `CHANGELOG.md` for what's shipped and the project's TODO file for what's next.

## Run locally

Requires Node 22.22.2+, 24.15+ or 26+ for development; the built server runs on Node ≥ 20.

```sh
npm install
npm start          # vite dev → http://localhost:8100/src/editor/index.html
npm run build      # build to dist/editor + dist/server
npm run serve      # build + run the Node server (production serve) → http://localhost:8100/
npm test           # lint + vitest unit suite + Playwright e2e
```

- `npm run build:launcher` — build the native Velopack launcher (`launcher/`, Rust). Optional;
  not needed for the web app.
- [`docs/RELEASING.md`](./docs/RELEASING.md) — how the Windows and Linux packages and
  the Docker image are built and released.

## Run with Docker

Each release publishes an image for amd64 and arm64 to Docker Hub (`bilbospocketses/svgedit`) and
GHCR (`ghcr.io/bilbospocketses/svgedit`).

```sh
docker run -d --name svgedit --restart unless-stopped \
  -p 127.0.0.1:8100:8100 -v svgedit-data:/data bilbospocketses/svgedit:beta
```

Until 8.0.0 is out there are only betas, so the command asks for `:beta`. After that, leave it out to
get the newest stable release.

Open `http://localhost:8100/`. The server always uses port 8100 inside the container; to use another
port, change the middle number, as in `-p 127.0.0.1:9000:8100`.

- **Network access:** `127.0.0.1:` keeps the editor on this computer. Leave it out to reach it from
  other machines. The image has no login and no HTTPS, and answers to any host name, so put a
  reverse proxy in front of it before exposing it further.
- **Data:** `/data` holds only the server's own settings. Your drawings are not stored there: they
  stay in the browser until you save them to a file. If you mount a folder instead of a volume, user
  1000 must be able to write to it.
- **Tags:** `latest` and `stable` are the newest stable release, `beta` the newest beta, and each
  version has its own tag, such as `8.0.0`.
- **Updates:** the container does not update itself. Pull the new image, remove the container
  (`docker rm -f svgedit`) and run the command again.

## Repository layout

| Path | What lives there |
| --- | --- |
| `src/editor/` | Editor shell — top-level UI, menus, panels, dialogs, extensions, locale shim |
| `packages/svgcanvas/` | Core SVG canvas engine (the engine the editor sits on top of) |
| `tests/unit/` | Vitest unit tests (jsdom) |
| `tests/e2e/` | Playwright end-to-end tests (Chromium + Firefox) |
| `scripts/` | Build / test runner scripts |
| `_reference/embed-api-v6/` | Preserved V6-era embed API code, kept as design input for the upcoming V7+ embed API |
| `docs/tutorials/` | Editor / Canvas / API / Events / FAQ tutorials |
| `CHANGELOG.md` | Keep a Changelog format; live source of what's changed |

## Path tool keys

- `Enter` — complete the path open (≥ 2 points)
- `Esc` — cancel the path
- Double-click — completes the path open
- Click on first point — close the path

## Embedding

svgedit can be embedded in any host application via an iframe. See [EMBED_API.md](EMBED_API.md) for
the full contract.

Quickstart:

```html
<iframe id="svge" src="https://your-svgedit-host/index.html?embed=1&chrome=minimal&theme=dark"></iframe>
<script type="module">
  import { SvgEditEmbed } from 'svgedit/embed'
  const editor = new SvgEditEmbed(document.getElementById('svge'), { allowedOrigins: ['https://your-svgedit-host'] })
  await editor.ready
  await editor.editor.loadFromString('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')
  editor.on('save', ({ svgString }) => console.log('saved:', svgString))
</script>
```

## Credits

Original `svgedit` is the work of a long line of contributors over 15+ years — see `AUTHORS`. This
fork stands on top of all of that work; the rebuild is shaping the editor for a different
distribution and integration model, not replacing the underlying engine.

## License

This fork is licensed under **GPL-3.0-only** (see `LICENSE`).

Inherited upstream code retains its original licenses (MIT, Apache-2.0, ISC, LGPL-3.0-or-later,
X11) — see `LICENSE-MIT.txt` and the per-file headers in the codebase.

Bundled third-party assets (the toolbar icons, adapted from [Lucide](https://lucide.dev) — ISC,
plus a Feather-derived MIT subset) are credited in `THIRD-PARTY-NOTICES.md`; the pinned upstream
sources live under `vendor/lucide/`.
