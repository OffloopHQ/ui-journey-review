# Intro site (`https://ui-journey.bymona.dev`)

The project's public showcase, built as an interactive iOS user-journey review canvas (**23 screens · 46 verified Light/Dark captures · 3 collapsible branches**).

## Build & Preview

```sh
# Build the full public showcase site (SEO, OG/X cards, JSON-LD, feeds, Agent Discovery, WebMCP):
npm run build:site

# Preview locally over HTTP:
python3 -m http.server 43192 --bind 127.0.0.1 --directory dist/site
```

Core user-generated exports built via `skills/ui-journey-review/scripts/build.py` or `npx ui-journey-review build` remain 100% offline with zero remote requests or analytics. All public-web discovery layers live strictly in `scripts/build-site.mjs`, `site/site-runtime.js`, and `vercel.json`.

## Generated Public Endpoints

- `/` — Interactive canvas with complete SEO meta tags, Open Graph & Twitter/X cards (`/og-image.png`), SVG favicon (`/favicon.svg`), Schema.org JSON-LD (`WebSite`, `SoftwareApplication`, `SoftwareSourceCode`), static semantic HTML fallback for non-JS crawlers, and WebMCP (`document.modelContext`) tool registration.
- `Accept: text/markdown` on `/` — Content-negotiated by Vercel directly to `/llms.txt` (`Vary: Accept`, RFC `Link` alternate headers).
- `/llms.txt` & `/llms-full.txt` — Concise Agent Quickstart and complete flattened documentation context.
- `/.well-known/agent-skills/index.json` — RFC Agent Skills Discovery (v0.2.0) manifest with cryptographic `sha256:` digest of `SKILL.md`.
- `/robots.txt` & `/sitemap.xml` — Search & AI retrieval crawler rules with `Content-Signal: search=yes, ai-input=yes, ai-train=yes`.
- `/feed.xml` & `/feed.json` — Auto-generated Atom 1.0 and JSON Feed 1.1 release feeds (also surfaced in the `⌘K` Command Palette).

## Optional Environment Variables (Vercel)

| Variable | Purpose |
| --- | --- |
| `SITE_URL` | Canonical origin (default: `https://ui-journey.bymona.dev`). |
| `SITE_VERCEL_ANALYTICS` | Set to `1` after enabling Analytics & Speed Insights in Vercel to load `/_vercel/insights` and `/_vercel/speed-insights`. |
| `SITE_ANALYTICS_PROVIDER` | Optional third-party provider: `rybbit`, `plausible`, `umami`, or `ga4`. |
| `SITE_ANALYTICS_ID` | Site ID / domain / Measurement ID for the selected provider. |
| `SITE_ANALYTICS_HOST` | Optional custom/proxied host origin (e.g. for self-hosted Rybbit/Umami or first-party reverse proxy). |
| `SITE_SUBSCRIBE_URL` | Optional HTTPS release-alert signup URL (e.g. Buttondown/Loops) surfaced in the `⌘K` Command Palette. |
| `SITE_INDEXNOW_KEY` | Optional IndexNow key; generates `/<key>.txt` at build time and enables `npm run ping:indexnow`. |

`dist/` is not committed. The site is deployed only by `npm run release` (see [Releasing](../README.md#releasing)), which uploads a clean copy of the release tag for Vercel to build with the variables above. `/version.json` names the version and commit that are live.
