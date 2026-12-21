# ui-journey-review

[![npm version](https://img.shields.io/npm/v/ui-journey-review)](https://www.npmjs.com/package/ui-journey-review)
[![npm downloads](https://img.shields.io/npm/dm/ui-journey-review)](https://www.npmjs.com/package/ui-journey-review)
[![skills.sh](https://www.skills.sh/b/OffloopHQ/ui-journey-review)](https://skills.sh/OffloopHQ/ui-journey-review)
[![CI](https://img.shields.io/github/actions/workflow/status/OffloopHQ/ui-journey-review/validate.yml?branch=main&logo=github&label=CI)](https://github.com/OffloopHQ/ui-journey-review/actions/workflows/validate.yml)
[![license](https://img.shields.io/github/license/OffloopHQ/ui-journey-review?color=blue)](LICENSE)

**Ask your coding agent to show what it built as an interactive user flow.**

Connect real screenshots, actions, decisions, errors, and collapsible branches onto a single portable pan-and-zoom review canvas—with self-hosted Mona Sans (SIL OFL-1.1), zero external dependencies, and zero remote network requests.

[![ui-journey-review interactive user flow canvas](docs/preview.png)](https://ui-journey.bymona.dev)

## Install as an Agent Skill (Recommended)

One command installs the self-contained `ui-journey-review` skill (`SKILL.md`, `references/`, `scripts/`, `assets/examples/`, and `agents/`). It needs only **Python 3.10+** and a modern browser, works offline across any repository (iOS, macOS, Electron, Web, Python, Go, etc.), and never touches your project's `package.json`:

```sh
npx skills add OffloopHQ/ui-journey-review --skill ui-journey-review
```

For non-interactive / CI shells without a TTY, pass `--agent <name> -y` (for example `--agent '*' -y`).

Or clone this repository and copy `skills/ui-journey-review` into your agent's skill directory (keeping `scripts/`, `references/`, `assets/`, and `agents/` together).

### Use with your coding agent

```text
Use $ui-journey-review to show the feature you just built as a user flow.
Include the entry point, real screenshots, branches, errors, and retries.
Keep the review read-only and identify anything you could not verify.
```

### Self-contained Skill CLI (Python 3.10+, zero deps)

```sh
# Auto-hydrate PNG/JPEG/WebP dimensions, SHA-256 checksums, spine positions,
# and non-overlapping branch bounds from a concise spec, and build the site:
python3 "$SKILL_DIR/scripts/layout.py" my-review/spec.json \
  --output my-review/journey.json \
  --build my-review/site

# Validate graph, local assets, Light/Dark pairs, provenance, and SHA-256 checksums:
python3 "$SKILL_DIR/scripts/build.py" my-review/journey.json --validate

# Build a portable static site (zero backend, zero external requests):
python3 "$SKILL_DIR/scripts/build.py" my-review/journey.json --output my-review/site

# Build and preview locally over HTTP in one step:
python3 "$SKILL_DIR/scripts/build.py" my-review/journey.json --serve --port 43192

# Inspect image dimensions & SHA-256 checksums directly:
python3 "$SKILL_DIR/scripts/layout.py" --inspect my-review/assets/*.png
```

Try the bundled walkthrough from the repository root:

```sh
python3 skills/ui-journey-review/scripts/build.py \
  skills/ui-journey-review/assets/examples/viewer-walkthrough/journey.json \
  --serve
```

---

## Optional: npm Package (JS/TS Pipelines & Embeddable Web Component)

If you want to generate reviews from **Playwright / TypeScript CI scripts** or embed the canvas directly inside a web app (React 19, Vue, Svelte, Astro, Storybook), install the zero-dependency npm package (**Node.js 22+**):

```sh
npm i ui-journey-review
```

### Node CLI

```sh
npx ui-journey-review init my-review
npx ui-journey-review layout my-review/spec.json --output my-review/journey.json --build dist/review
npx ui-journey-review validate my-review/journey.json
npx ui-journey-review build my-review/journey.json --output dist/review
npx ui-journey-review preview my-review/journey.json
```

(In a Node project that already installs `ui-journey-review`, `npx ui-journey-review install-skill` copies a self-contained skill—including `SKILL.md`, `references/`, `scripts/`, and `agents/`—into `.agents/`, `.claude/`, or `.cursor/`. For standalone cross-repo skill installs without npm, prefer `npx skills add` above.)

### Programmatic Node / TypeScript API

Use `defineJourney`, `layoutJourney`, `validateJourney`, and `buildJourney` from Playwright, E2E scripts, or CI pipelines—automatic spine & non-overlapping branch layout, PNG/JPEG/WebP dimension parsing, and SHA-256 hashing included:

```ts
import { buildJourney, defineJourney, layoutJourney } from 'ui-journey-review';

const spec = defineJourney({
  id: 'checkout-flow',
  title: 'Checkout Flow Review',
  subtitle: 'Light & Dark captures',
  screens: {
    cart: {
      title: 'Cart',
      platform: 'desktop-web',
      variants: {
        light: { src: 'assets/cart-light.png' },
        dark: { src: 'assets/cart-dark.png' },
      },
    },
    confirm: {
      title: 'Order confirmed',
      platform: 'desktop-web',
      variants: {
        light: { src: 'assets/confirm-light.png' },
        dark: { src: 'assets/confirm-dark.png' },
      },
    },
  },
  nodes: [
    { id: 'cart', kind: 'screen', screen: 'cart', title: 'Review cart', nextLabel: 'Pay' },
    { id: 'confirm', kind: 'screen', screen: 'confirm', title: 'Confirmed' },
  ],
});

const journey = await layoutJourney(spec, {
  baseDir: './review',
  defaultProvenance: {
    sourceRevision: process.env.GITHUB_SHA ?? 'local',
    device: 'Chromium 1280x820',
    runtime: 'Playwright',
    locale: 'en',
    captureDate: new Date().toISOString(),
    fixture: false,
  },
});

await buildJourney({ input: journey, baseDir: './review', output: './dist/review' });
```

### Embeddable Web Component (`<ui-journey-review>`)

Styles are isolated in Shadow DOM and host URL/history stays untouched unless `sync-url` is explicitly set. Pass data via `.data = journeyJson` or via `src="/path/to/journey.json"` (relative `assets/` paths are resolved against `src`):

```html
<script type="module">
  import 'ui-journey-review/viewer';
  // In Vite / Astro / SvelteKit / Storybook-Vite you can resolve the bundled font via `?url`.
  // In plain HTML without a bundler, pass a static URL string (e.g. '/mona-sans.woff2') to `font-url`.
  import fontUrl from 'ui-journey-review/mona-sans.woff2?url';

  const el = document.querySelector('ui-journey-review');
  el.setAttribute('font-url', fontUrl);
  el.data = journeyJson;

  el.addEventListener('journey-screen-select', (e) => console.log(e.detail.node));
  el.addEventListener('journey-theme-change', (e) => console.log(e.detail.theme));
</script>

<ui-journey-review theme="light" style="display:block; height:720px;"></ui-journey-review>
```

Or mount imperatively via `mountJourney(container, data, options)` from `ui-journey-review/viewer`, which returns `{ destroy, setTheme, getTheme, fit, focusNode, openDetail, closeDetail, expandBranch, collapseBranch }`.

### Package Exports

| Import | Purpose |
| --- | --- |
| `ui-journey-review` | `buildJourney`, `validateJourney`, `layoutJourney`, `defineJourney`, `inspectImage` |
| `ui-journey-review/viewer` | `<ui-journey-review>` (`UIJourneyReviewElement`), `mountJourney`, `registerJourneyElement`, `VIEWER_CSS` |
| `ui-journey-review/viewer.css` | Standalone stylesheet for custom light-DOM setups |
| `ui-journey-review/mona-sans.woff2` | Self-hosted Mona Sans variable font (SIL OFL-1.1) |
| `ui-journey-review/schema.json` | JSON Schema (Draft 2020-12) for editor & CI validation |
| `ui-journey-review/skill` | Bundled `SKILL.md` entry point for AI coding agents |

---

## Development

Requires **Python 3.10+**, **Node.js 22+**, and Chrome/Chromium (set `CHROME_PATH` if needed). Zero `npm install` required:

```sh
npm run sync          # Sync src/viewer -> styles.js & skill runtime
npm test              # Runs Python, Node, and Headless Chrome test suites
npm run pack:check    # Inspect published npm tarball contents
```

### Releasing

npm, the GitHub Release, and the [showcase site](https://ui-journey.bymona.dev) are always released together, from one tag:

```sh
npm run release:status                                       # What each channel serves and what is unreleased
npm run release -- minor --notes "One-line summary" --dry-run # Check everything; change nothing
npm run release -- minor --notes "One-line summary"           # patch, minor, major, or an exact version
```

Run it from the latest `origin/main` once its checks pass, with `gh` and `vercel` signed in. It bumps the version, tags it, waits for the `release.yml` workflow to publish to npm (approve the `publish` deployment when it prints the link), creates the GitHub Release with a Thanks section for everyone credited since the last release, deploys the site from the tag, and then confirms what every channel serves. If a step fails, run it again with the same exact version to finish the rest. Do not push a `v*` tag or deploy the site by hand. `npx skills add` installs from `main`, so skill changes reach users as soon as they merge.

## Contributing

Issues are welcome; pull requests are limited to collaborators. A maintainer writes every change and credits the people behind it in the commit and the release notes. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Bundled Mona Sans font is licensed under SIL OFL-1.1.
