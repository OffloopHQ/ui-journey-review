import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildShowcaseSite } from '../scripts/build-site.mjs';
import { buildJourney } from '../src/builder.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Showcase site SEO, GEO, feeds, and Agent Discovery build', () => {
  test('emits full SEO, social cards, JSON-LD, feeds, llms-full.txt, and RFC Agent Skills Discovery', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'ujr-site-test-'));
    try {
      const res = await buildShowcaseSite({
        output: tmp,
        siteUrl: 'https://ui-journey.bymona.dev',
        env: {
          SITE_ANALYTICS_PROVIDER: 'rybbit',
          SITE_ANALYTICS_ID: 'site-123',
          SITE_SUBSCRIBE_URL: 'https://buttondown.com/ui-journey-review',
          SITE_INDEXNOW_KEY: 'indexnow-test-key-2026',
        },
      });
      assert.equal(res.screenshots, 46);
      assert.ok(res.releasesCount >= 1);

      // 1. HTML head & semantic static fallback
      const html = await readFile(path.join(tmp, 'index.html'), 'utf-8');
      assert.match(html, /<title>UI Journey Review — Interactive User Flow Canvas for Coding Agents<\/title>/);
      assert.match(html, /<meta name="description" content="[^"]+interactive pan-and-zoom user flow canvas/);
      assert.match(html, /<link rel="canonical" href="https:\/\/ui-journey\.bymona\.dev\/"\/>/);
      assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"\/>/);
      assert.match(html, /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#0a0a0a"\/>/);
      assert.match(html, /<meta property="og:image" content="https:\/\/ui-journey\.bymona\.dev\/og-image\.png"\/>/);
      assert.match(html, /<meta name="twitter:card" content="summary_large_image"\/>/);
      assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/llms\.txt"/);
      assert.match(html, /<link rel="alternate" type="application\/atom\+xml" href="\/feed\.xml"/);
      assert.match(html, /<link rel="alternate" type="application\/feed\+json" href="\/feed\.json"/);
      assert.match(html, /<link rel="describedby" type="application\/json" href="\/\.well-known\/agent-skills\/index\.json"/);
      assert.match(html, /data-seo-summary=""/);
      assert.match(html, /npx skills add OffloopHQ\/ui-journey-review --skill ui-journey-review/);
      assert.match(html, /site-runtime\.js\?v=[a-f0-9]{12}/);
      assert.match(html, /app\.rybbit\.io\/api\/script\.js" data-site-id="site-123"/);
      assert.match(html, /"vercelAnalytics":false/);
      assert.match(html, /"subscribeUrl":"https:\/\/buttondown\.com\/ui-journey-review"/);

      const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf-8'));
      assert.equal(JSON.parse(await readFile(path.join(tmp, 'version.json'), 'utf-8')).version, pkg.version);

      // 2. Valid JSON-LD @graph
      const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      assert.ok(ldMatch, 'JSON-LD script tag missing');
      const ld = JSON.parse(ldMatch[1]);
      assert.equal(ld['@context'], 'https://schema.org');
      assert.deepEqual(
        ld['@graph'].map(n => n['@type']).sort(),
        ['SoftwareApplication', 'SoftwareSourceCode', 'WebSite'],
      );

      // 3. RFC Agent Skills Discovery v0.2.0 + exact SHA-256 digest verification
      const indexJson = JSON.parse(await readFile(path.join(tmp, '.well-known/agent-skills/index.json'), 'utf-8'));
      assert.equal(indexJson.$schema, 'https://schemas.agentskills.io/discovery/0.2.0/schema.json');
      assert.equal(indexJson.skills.length, 1);
      const skill = indexJson.skills[0];
      assert.equal(skill.name, 'ui-journey-review');
      assert.equal(skill.type, 'skill-md');
      assert.equal(skill.url, 'https://ui-journey.bymona.dev/.well-known/agent-skills/ui-journey-review/SKILL.md');
      const skillBytes = await readFile(path.join(tmp, '.well-known/agent-skills/ui-journey-review/SKILL.md'));
      const actualDigest = `sha256:${createHash('sha256').update(skillBytes).digest('hex')}`;
      assert.equal(skill.digest, actualDigest);

      // 4. robots.txt, sitemap.xml, llms.txt, llms-full.txt, feeds, IndexNow key
      const robots = await readFile(path.join(tmp, 'robots.txt'), 'utf-8');
      assert.match(robots, /Content-Signal: search=yes, ai-input=yes, ai-train=yes/);
      assert.match(robots, /User-agent: OAI-SearchBot/);
      assert.match(robots, /Sitemap: https:\/\/ui-journey\.bymona\.dev\/sitemap\.xml/);

      const sitemap = await readFile(path.join(tmp, 'sitemap.xml'), 'utf-8');
      assert.match(sitemap, /<loc>https:\/\/ui-journey\.bymona\.dev\/llms-full\.txt<\/loc>/);
      assert.match(sitemap, /<loc>https:\/\/ui-journey\.bymona\.dev\/\.well-known\/agent-skills\/index\.json<\/loc>/);

      const llmsFull = await readFile(path.join(tmp, 'llms-full.txt'), 'utf-8');
      assert.match(llmsFull, /Complete Agent Context/);
      assert.match(llmsFull, /<!-- SKILL\.md -->/);
      assert.match(llmsFull, /<!-- references\/journey-format\.md -->/);

      const feedXml = await readFile(path.join(tmp, 'feed.xml'), 'utf-8');
      assert.match(feedXml, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
      assert.match(feedXml, /<entry>/);

      const feedJson = JSON.parse(await readFile(path.join(tmp, 'feed.json'), 'utf-8'));
      assert.equal(feedJson.version, 'https://jsonfeed.org/version/1.1');
      assert.ok(feedJson.items.length >= 1);

      const indexNowTxt = await readFile(path.join(tmp, 'indexnow-test-key-2026.txt'), 'utf-8');
      assert.equal(indexNowTxt.trim(), 'indexnow-test-key-2026');

      for (const asset of ['favicon.svg', 'og-image.png', 'llms.txt', 'site-runtime.js']) {
        const info = await stat(path.join(tmp, asset));
        assert.ok(info.size > 0, `${asset} should be non-empty`);
      }

      // 5. Viewer hook exposed for WebMCP & palette actions
      const journeyJs = await readFile(path.join(tmp, 'journey.js'), 'utf-8');
      assert.match(journeyJs, /window\.__UJR_VIEWER__=mountJourney/);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('keeps core offline buildJourney exports free of site analytics and remote metadata', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'ujr-offline-check-'));
    try {
      const res = await buildJourney({
        input: path.join(ROOT, 'site/journey.json'),
        output: tmp,
      });
      const html = await readFile(res.indexPath, 'utf-8');
      assert.doesNotMatch(html, /site-runtime\.js/);
      assert.doesNotMatch(html, /__SITE_CONFIG__/);
      assert.doesNotMatch(html, /googletagmanager|rybbit|plausible|umami|_vercel/);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('vercel.json configures Markdown for Agents content negotiation and discovery headers', async () => {
    const vercel = JSON.parse(await readFile(path.join(ROOT, 'vercel.json'), 'utf-8'));
    assert.equal(vercel.buildCommand, 'npm run build:site');
    assert.equal(vercel.outputDirectory, 'dist/site');
    // Vercel applies `rewrites` only when no static file matches, so one on "/" loses to index.html. `routes` run first.
    assert.equal(vercel.rewrites, undefined);
    const mdRoute = vercel.routes.find(r => r.src === '/' && r.dest === '/llms.txt');
    assert.ok(mdRoute, 'Missing Accept: text/markdown route to /llms.txt');
    const [accept] = mdRoute.has;
    assert.deepEqual([accept.type, accept.key], ['header', 'accept']);
    const wantsMarkdown = value => new RegExp(`^${accept.value}$`).test(value);
    assert.ok(wantsMarkdown('text/markdown'));
    assert.ok(wantsMarkdown('text/markdown, text/html;q=0.8'));
    assert.ok(!wantsMarkdown('text/html,application/xhtml+xml,*/*;q=0.8'));
    // A matched route skips the `headers` section, so it carries its own.
    assert.equal(mdRoute.headers['Content-Type'], 'text/markdown; charset=utf-8');
    assert.equal(mdRoute.headers.Vary, 'Accept');
    const rootHeaders = vercel.headers.find(h => h.source === '/');
    assert.ok(rootHeaders.headers.some(h => h.key === 'Vary' && h.value === 'Accept'));
    assert.ok(rootHeaders.headers.some(h => h.key === 'Link' && h.value.includes('/.well-known/agent-skills/index.json')));
  });
});
