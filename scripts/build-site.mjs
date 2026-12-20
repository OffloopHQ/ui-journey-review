#!/usr/bin/env node
/**
 * Build the public showcase site (https://ui-journey.bymona.dev) into dist/site.
 *
 * Keeps core user exports (`src/builder.js` & `skills/ui-journey-review/scripts/build.py`)
 * 100% offline with zero external requests, while layering showcase-only SEO, social cards,
 * RSS/JSON feeds, RFC Agent Skills Discovery, llms-full.txt, WebMCP, and opt-in analytics.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildJourney, minifyJs } from '../src/builder.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_DIR = path.join(ROOT, 'site');
const SKILL_DIR = path.join(ROOT, 'skills', 'ui-journey-review');

export const BUILD_CONTEXT_FILE = 'site/build-context.json';
const DEFAULT_SITE_URL = 'https://ui-journey.bymona.dev';
const SITE_TITLE = 'UI Journey Review — Interactive User Flow Canvas for Coding Agents';
const SITE_DESCRIPTION =
  'Ask your coding agent to show what it built as an interactive pan-and-zoom user flow canvas. Connects real Light/Dark captures, actions, decisions, errors, and collapsible branches with zero dependencies and zero remote requests.';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeXml(text) {
  return escapeHtml(text).replaceAll("'", '&apos;');
}

function parseSkillFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.+)$/);
    if (m) meta[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return meta;
}

/** Commit and release history for this build. Vercel builds have no Git data, so the release script uploads it as a file. */
export async function readBuildContext(pkg) {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if ((await realpath(top)) === (await realpath(ROOT))) return { commit, releases: getReleaseEntries(pkg) };
  } catch {
    // Not a Git checkout
  }
  try {
    return JSON.parse(await readFile(path.join(ROOT, BUILD_CONTEXT_FILE), 'utf-8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { releases: getReleaseEntries(pkg) };
  }
}

function getReleaseEntries(pkg) {
  const repoUrl = 'https://github.com/OffloopHQ/ui-journey-review';
  const fallbackDate = new Date().toISOString();
  try {
    const out = execFileSync(
      'git',
      ['tag', '-l', 'v*', '--sort=-creatordate', '--format=%(refname:short)|%(creatordate:iso-strict)|%(subject)'],
      { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    if (out) {
      const entries = out
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(0, 20)
        .map(line => {
          const [tag, date, ...subjectParts] = line.split('|');
          const subject = subjectParts.join('|').trim() || `Release ${tag}`;
          const iso = Number.isNaN(Date.parse(date)) ? fallbackDate : new Date(date).toISOString();
          return {
            version: tag.replace(/^v/, ''),
            tag,
            title: `ui-journey-review ${tag}`,
            summary: subject,
            date: iso,
            url: `${repoUrl}/releases/tag/${tag}`,
          };
        });
      if (entries.length > 0) return entries;
    }
  } catch {
    // Shallow clone or non-git tarball fallback
  }
  return [
    {
      version: pkg.version,
      tag: `v${pkg.version}`,
      title: `ui-journey-review v${pkg.version}`,
      summary: pkg.description,
      date: fallbackDate,
      url: `${repoUrl}/releases/tag/v${pkg.version}`,
    },
  ];
}

function buildAtomFeed({ siteUrl, repoUrl, entries }) {
  const updated = entries[0]?.date || new Date().toISOString();
  const items = entries
    .map(
      e =>
        `  <entry>\n` +
        `    <id>${escapeXml(e.url)}</id>\n` +
        `    <title>${escapeXml(e.title)}</title>\n` +
        `    <link href="${escapeXml(e.url)}" rel="alternate"/>\n` +
        `    <updated>${escapeXml(e.date)}</updated>\n` +
        `    <summary>${escapeXml(e.summary)}</summary>\n` +
        `  </entry>`,
    )
    .join('\n');

  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<feed xmlns="http://www.w3.org/2005/Atom">\n` +
    `  <id>${escapeXml(siteUrl)}/</id>\n` +
    `  <title>UI Journey Review Releases</title>\n` +
    `  <subtitle>${escapeXml(SITE_DESCRIPTION)}</subtitle>\n` +
    `  <link href="${escapeXml(siteUrl)}/feed.xml" rel="self" type="application/atom+xml"/>\n` +
    `  <link href="${escapeXml(siteUrl)}/" rel="alternate" type="text/html"/>\n` +
    `  <link href="${escapeXml(repoUrl)}/releases" rel="related" type="text/html"/>\n` +
    `  <updated>${escapeXml(updated)}</updated>\n` +
    `  <author><name>BIAsia</name><uri>${escapeXml(repoUrl)}</uri></author>\n` +
    `${items}\n` +
    `</feed>\n`
  );
}

function buildJsonFeed({ siteUrl, entries }) {
  return (
    JSON.stringify(
      {
        version: 'https://jsonfeed.org/version/1.1',
        title: 'UI Journey Review Releases',
        home_page_url: `${siteUrl}/`,
        feed_url: `${siteUrl}/feed.json`,
        description: SITE_DESCRIPTION,
        icon: `${siteUrl}/og-image.png`,
        favicon: `${siteUrl}/favicon.svg`,
        language: 'en',
        authors: [{ name: 'BIAsia', url: 'https://github.com/BIAsia' }],
        items: entries.map(e => ({
          id: e.url,
          url: e.url,
          title: e.title,
          summary: e.summary,
          content_text: `${e.title}: ${e.summary}\nInstall Agent Skill: npx skills add OffloopHQ/ui-journey-review --skill ui-journey-review\nInstall npm package: npm i ui-journey-review@${e.version}`,
          date_published: e.date,
          tags: ['release', 'agent-skill', 'ui-review'],
        })),
      },
      null,
      2,
    ) + '\n'
  );
}

function buildRobotsTxt(siteUrl) {
  return [
    '# Allow standard search engines and AI search / retrieval agents.',
    '# Open-source developer tool: explicitly opt in to discovery, RAG grounding, and training signals.',
    'User-agent: *',
    'Allow: /',
    'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
    '',
    'User-agent: OAI-SearchBot',
    'Allow: /',
    '',
    'User-agent: ChatGPT-User',
    'Allow: /',
    '',
    'User-agent: Claude-SearchBot',
    'Allow: /',
    '',
    'User-agent: Claude-Web',
    'Allow: /',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    '',
    `Sitemap: ${siteUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

function buildSitemapXml({ siteUrl, lastmod }) {
  const urls = [
    { loc: `${siteUrl}/`, priority: '1.0', changefreq: 'weekly' },
    { loc: `${siteUrl}/llms.txt`, priority: '0.9', changefreq: 'weekly' },
    { loc: `${siteUrl}/llms-full.txt`, priority: '0.8', changefreq: 'weekly' },
    { loc: `${siteUrl}/.well-known/agent-skills/index.json`, priority: '0.8', changefreq: 'weekly' },
    { loc: `${siteUrl}/feed.xml`, priority: '0.6', changefreq: 'weekly' },
    { loc: `${siteUrl}/feed.json`, priority: '0.6', changefreq: 'weekly' },
  ];
  const body = urls
    .map(
      u =>
        `  <url>\n` +
        `    <loc>${escapeXml(u.loc)}</loc>\n` +
        `    <lastmod>${escapeXml(lastmod)}</lastmod>\n` +
        `    <changefreq>${u.changefreq}</changefreq>\n` +
        `    <priority>${u.priority}</priority>\n` +
        `  </url>`,
    )
    .join('\n');
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${body}\n` +
    `</urlset>\n`
  );
}

function buildJsonLd({ siteUrl, pkg, repoUrl }) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${siteUrl}/#website`,
        name: 'UI Journey Review',
        url: `${siteUrl}/`,
        description: SITE_DESCRIPTION,
        inLanguage: 'en',
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${siteUrl}/#software`,
        name: 'ui-journey-review',
        alternateName: 'UI Journey Review',
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'macOS, Linux, Windows, Web',
        softwareVersion: pkg.version,
        description: SITE_DESCRIPTION,
        url: `${siteUrl}/`,
        downloadUrl: 'https://www.npmjs.com/package/ui-journey-review',
        screenshot: `${siteUrl}/og-image.png`,
        license: 'https://opensource.org/licenses/MIT',
        isAccessibleForFree: true,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
        author: {
          '@type': 'Person',
          name: 'BIAsia',
          url: 'https://github.com/BIAsia',
        },
        sameAs: [repoUrl, 'https://www.npmjs.com/package/ui-journey-review'],
        keywords: (pkg.keywords || []).join(', '),
      },
      {
        '@type': 'SoftwareSourceCode',
        '@id': `${siteUrl}/#source`,
        name: 'ui-journey-review',
        codeRepository: repoUrl,
        programmingLanguage: ['JavaScript', 'TypeScript', 'Python'],
        runtimePlatform: 'Node.js >=22, Python >=3.10, Modern Browser',
        license: 'https://opensource.org/licenses/MIT',
      },
    ],
  };
}

function buildAnalyticsHeadTags(env) {
  const provider = (env.SITE_ANALYTICS_PROVIDER || '').trim().toLowerCase();
  const id = (env.SITE_ANALYTICS_ID || '').trim();
  const host = (env.SITE_ANALYTICS_HOST || '').trim().replace(/\/+$/, '');
  if (!provider || !id) return '';

  if (provider === 'rybbit') {
    const src = host ? `${host}/api/script.js` : 'https://app.rybbit.io/api/script.js';
    return `<script src="${escapeHtml(src)}" data-site-id="${escapeHtml(id)}" defer=""></script>`;
  }
  if (provider === 'plausible') {
    const src = host ? `${host}/js/script.outbound-links.tagged-events.js` : 'https://plausible.io/js/script.outbound-links.tagged-events.js';
    return `<script defer="" data-domain="${escapeHtml(id)}" src="${escapeHtml(src)}"></script>`;
  }
  if (provider === 'umami') {
    const src = host ? `${host}/script.js` : 'https://cloud.umami.is/script.js';
    return `<script defer="" src="${escapeHtml(src)}" data-website-id="${escapeHtml(id)}"></script>`;
  }
  if (provider === 'ga4') {
    const safeId = encodeURIComponent(id);
    const jsonId = JSON.stringify(id).replaceAll('<', '\\u003c');
    return (
      `<script async="" src="https://www.googletagmanager.com/gtag/js?id=${safeId}"></script>` +
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config',${jsonId},{anonymize_ip:true});</script>`
    );
  }
  return '';
}

function buildSemanticSummaryHtml({ journey, pkg, siteUrl, repoUrl }) {
  const screenCount = Object.keys(journey.screens || {}).length;
  const captureCount = screenCount * 2;
  const branchList = (journey.branches || [])
    .map(b => `<li><strong>${escapeHtml(b.title)}</strong>: ${b.nodes.map(n => escapeHtml(n.title)).join(', ')}</li>`)
    .join('');
  const mainScreens = (journey.graph?.nodes || [])
    .filter(n => n.kind === 'screen')
    .map(n => `<li>${escapeHtml(n.title)}${n.state ? ` — ${escapeHtml(n.state)}` : ''}</li>`)
    .join('');

  return (
    `<article class="sr-only" data-seo-summary="">` +
    `<h1>UI Journey Review</h1>` +
    `<p><strong>Ask your coding agent to show what it built as an interactive user flow.</strong> ${escapeHtml(SITE_DESCRIPTION)}</p>` +
    `<h2>Install as an Agent Skill (Zero Dependencies, Python 3.10+)</h2>` +
    `<pre><code class="language-sh">npx skills add OffloopHQ/ui-journey-review --skill ui-journey-review</code></pre>` +
    `<h2>Optional npm Package (Node 22+ CLI, TypeScript API &amp; Shadow DOM Web Component)</h2>` +
    `<pre><code class="language-sh">npm i ui-journey-review</code></pre>` +
    `<h2>Live Demo Canvas (${screenCount} Screens · ${captureCount} Verified Light/Dark Captures · ${(journey.branches || []).length} Collapsible Branches)</h2>` +
    `<ol>${mainScreens}</ol>` +
    `<h3>Collapsible Secondary Flows</h3>` +
    `<ul>${branchList}</ul>` +
    `<h2>Machine-Readable Endpoints &amp; Release Feeds</h2>` +
    `<ul>` +
    `<li><a href="${escapeHtml(siteUrl)}/llms.txt">Agent Quickstart (llms.txt)</a></li>` +
    `<li><a href="${escapeHtml(siteUrl)}/llms-full.txt">Complete Documentation (llms-full.txt)</a></li>` +
    `<li><a href="${escapeHtml(siteUrl)}/.well-known/agent-skills/index.json">RFC Agent Skills Discovery (v0.2.0)</a></li>` +
    `<li><a href="${escapeHtml(siteUrl)}/feed.xml">Atom / RSS Release Feed</a></li>` +
    `<li><a href="${escapeHtml(siteUrl)}/feed.json">JSON Feed 1.1</a></li>` +
    `<li><a href="${escapeHtml(repoUrl)}">GitHub Repository (v${escapeHtml(pkg.version)})</a></li>` +
    `</ul>` +
    `</article>`
  );
}

export async function buildShowcaseSite({
  output = path.join(ROOT, 'dist', 'site'),
  siteUrl = process.env.SITE_URL || DEFAULT_SITE_URL,
  env = process.env,
} = {}) {
  const normalizedUrl = String(siteUrl).replace(/\/+$/, '');
  const outputDir = path.resolve(output);
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf-8'));
  const journey = JSON.parse(await readFile(path.join(SITE_DIR, 'journey.json'), 'utf-8'));
  const repoUrl = journey.repo || 'https://github.com/OffloopHQ/ui-journey-review';

  // 1. Run core zero-dependency builder & validator (verifies all 46 capture SHA-256 checksums)
  const buildResult = await buildJourney({
    input: path.join(SITE_DIR, 'journey.json'),
    output: outputDir,
  });

  // 2. Expose viewer controller on window.__UJR_VIEWER__ (showcase site only) & refresh content hash
  const journeyJsPath = path.join(outputDir, 'journey.js');
  const rawJourneyJs = await readFile(journeyJsPath, 'utf-8');
  const oldJourneyHash = sha256(Buffer.from(rawJourneyJs, 'utf-8')).slice(0, 12);
  const hookedJourneyJs = rawJourneyJs.replace(
    /mountJourney\(document\.getElementById\('journey'\),\s*window\.JOURNEY,\s*\{\s*standalone:\s*true\s*\}\);/,
    "window.__UJR_VIEWER__=mountJourney(document.getElementById('journey'),window.JOURNEY,{standalone:true});",
  );
  if (hookedJourneyJs === rawJourneyJs) {
    throw new Error('Failed to attach window.__UJR_VIEWER__ hook in dist/site/journey.js');
  }
  await writeFile(journeyJsPath, hookedJourneyJs, 'utf-8');
  const newJourneyHash = sha256(Buffer.from(hookedJourneyJs, 'utf-8')).slice(0, 12);

  // 3. Emit showcase-only runtime (WebMCP + Command Palette feed/AI actions + privacy analytics)
  const rawSiteRuntime = await readFile(path.join(SITE_DIR, 'site-runtime.js'), 'utf-8');
  const minSiteRuntime = minifyJs(rawSiteRuntime);
  const siteRuntimeHash = sha256(Buffer.from(minSiteRuntime, 'utf-8')).slice(0, 12);
  const siteRuntimeHref = `site-runtime.js?v=${siteRuntimeHash}`;
  await writeFile(path.join(outputDir, 'site-runtime.js'), minSiteRuntime, 'utf-8');

  // 4. Copy visual SEO assets (SVG favicon + 1200x630 OG card)
  await copyFile(path.join(SITE_DIR, 'favicon.svg'), path.join(outputDir, 'favicon.svg'));
  await copyFile(path.join(SITE_DIR, 'og-image.png'), path.join(outputDir, 'og-image.png'));

  // 5. Emit Agent Discovery & GEO artifacts: llms.txt, llms-full.txt, /.well-known/agent-skills/*
  const llmsTxt = await readFile(path.join(SITE_DIR, 'llms.txt'), 'utf-8');
  await writeFile(path.join(outputDir, 'llms.txt'), llmsTxt, 'utf-8');

  const [readmeMd, skillMd, formatRefMd, captureRefMd] = await Promise.all([
    readFile(path.join(ROOT, 'README.md'), 'utf-8'),
    readFile(path.join(SKILL_DIR, 'SKILL.md'), 'utf-8'),
    readFile(path.join(SKILL_DIR, 'references', 'journey-format.md'), 'utf-8'),
    readFile(path.join(SKILL_DIR, 'references', 'capture-and-review.md'), 'utf-8'),
  ]);

  const llmsFullTxt = [
    `# ui-journey-review — Complete Agent Context (v${pkg.version})`,
    '',
    `> Canonical URL: ${normalizedUrl}/`,
    `> Quickstart: ${normalizedUrl}/llms.txt`,
    `> Agent Skills Discovery: ${normalizedUrl}/.well-known/agent-skills/index.json`,
    `> Repository: ${repoUrl}`,
    '',
    '---',
    '',
    llmsTxt.trim(),
    '',
    '---',
    '',
    readmeMd.trim(),
    '',
    '---',
    '',
    '<!-- SKILL.md -->',
    skillMd.trim(),
    '',
    '---',
    '',
    '<!-- references/journey-format.md -->',
    formatRefMd.trim(),
    '',
    '---',
    '',
    '<!-- references/capture-and-review.md -->',
    captureRefMd.trim(),
    '',
  ].join('\n');
  await writeFile(path.join(outputDir, 'llms-full.txt'), llmsFullTxt, 'utf-8');

  const wellKnownSkillDir = path.join(outputDir, '.well-known', 'agent-skills', 'ui-journey-review');
  await mkdir(wellKnownSkillDir, { recursive: true });
  const skillBytes = await readFile(path.join(SKILL_DIR, 'SKILL.md'));
  await writeFile(path.join(wellKnownSkillDir, 'SKILL.md'), skillBytes);
  const skillMeta = parseSkillFrontmatter(skillMd);
  const agentSkillsIndex = {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [
      {
        name: skillMeta.name || 'ui-journey-review',
        type: 'skill-md',
        description:
          skillMeta.description ||
          'Present implemented UI as an interactive user flow for human review, connecting real screenshots with actions, decisions, errors, and recovery paths.',
        url: `${normalizedUrl}/.well-known/agent-skills/ui-journey-review/SKILL.md`,
        digest: `sha256:${sha256(skillBytes)}`,
      },
    ],
  };
  await writeFile(
    path.join(outputDir, '.well-known', 'agent-skills', 'index.json'),
    JSON.stringify(agentSkillsIndex, null, 2) + '\n',
    'utf-8',
  );

  // 6. Emit RSS/Atom feed, JSON Feed 1.1, robots.txt, sitemap.xml, and optional IndexNow key file
  const { commit, releases } = await readBuildContext(pkg);
  const lastmod = (releases[0]?.date || new Date().toISOString()).slice(0, 10);
  await Promise.all([
    writeFile(path.join(outputDir, 'feed.xml'), buildAtomFeed({ siteUrl: normalizedUrl, repoUrl, entries: releases }), 'utf-8'),
    writeFile(path.join(outputDir, 'feed.json'), buildJsonFeed({ siteUrl: normalizedUrl, entries: releases }), 'utf-8'),
    writeFile(path.join(outputDir, 'robots.txt'), buildRobotsTxt(normalizedUrl), 'utf-8'),
    writeFile(path.join(outputDir, 'sitemap.xml'), buildSitemapXml({ siteUrl: normalizedUrl, lastmod }), 'utf-8'),
  ]);

  // The release script reads this back from the live site to prove which build it serves.
  await writeFile(path.join(outputDir, 'version.json'), JSON.stringify({ version: pkg.version, commit }) + '\n', 'utf-8');

  const indexNowKey = (env.SITE_INDEXNOW_KEY || '').trim();
  if (indexNowKey && /^[A-Za-z0-9-]{8,128}$/.test(indexNowKey)) {
    await writeFile(path.join(outputDir, `${indexNowKey}.txt`), `${indexNowKey}\n`, 'utf-8');
  }

  // 7. Enrich dist/site/index.html with SEO, OG/X cards, JSON-LD, feeds, Agent Discovery, and static fallback
  const indexPath = path.join(outputDir, 'index.html');
  let html = await readFile(indexPath, 'utf-8');
  html = html.replaceAll(`journey.js?v=${oldJourneyHash}`, `journey.js?v=${newJourneyHash}`);

  const jsonLd = JSON.stringify(buildJsonLd({ siteUrl: normalizedUrl, pkg, repoUrl })).replaceAll('<', '\\u003c');
  const headEnhancements = [
    `<meta name="description" content="${escapeHtml(SITE_DESCRIPTION)}"/>`,
    `<meta name="author" content="BIAsia"/>`,
    `<meta name="keywords" content="${escapeHtml((pkg.keywords || []).join(', '))}"/>`,
    `<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1"/>`,
    `<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fdfdfd"/>`,
    `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a"/>`,
    `<link rel="canonical" href="${escapeHtml(normalizedUrl)}/"/>`,
    `<link rel="icon" type="image/svg+xml" href="/favicon.svg"/>`,
    `<link rel="apple-touch-icon" href="/og-image.png"/>`,
    `<link rel="alternate" type="text/markdown" href="/llms.txt" title="Agent Quickstart (Markdown)"/>`,
    `<link rel="alternate" type="text/markdown" href="/llms-full.txt" title="Complete Agent Documentation (Markdown)"/>`,
    `<link rel="alternate" type="application/atom+xml" href="/feed.xml" title="UI Journey Review Releases (Atom)"/>`,
    `<link rel="alternate" type="application/feed+json" href="/feed.json" title="UI Journey Review Releases (JSON Feed)"/>`,
    `<link rel="describedby" type="application/json" href="/.well-known/agent-skills/index.json" title="Agent Skills Discovery"/>`,
    `<meta property="og:type" content="website"/>`,
    `<meta property="og:site_name" content="UI Journey Review"/>`,
    `<meta property="og:title" content="${escapeHtml(SITE_TITLE)}"/>`,
    `<meta property="og:description" content="${escapeHtml(SITE_DESCRIPTION)}"/>`,
    `<meta property="og:url" content="${escapeHtml(normalizedUrl)}/"/>`,
    `<meta property="og:image" content="${escapeHtml(normalizedUrl)}/og-image.png"/>`,
    `<meta property="og:image:width" content="1200"/>`,
    `<meta property="og:image:height" content="630"/>`,
    `<meta property="og:image:alt" content="UI Journey Review interactive user flow canvas showing iOS onboarding screens, decision nodes, and collapsible branches"/>`,
    `<meta name="twitter:card" content="summary_large_image"/>`,
    `<meta name="twitter:title" content="${escapeHtml(SITE_TITLE)}"/>`,
    `<meta name="twitter:description" content="${escapeHtml(SITE_DESCRIPTION)}"/>`,
    `<meta name="twitter:image" content="${escapeHtml(normalizedUrl)}/og-image.png"/>`,
    `<meta name="twitter:image:alt" content="UI Journey Review interactive pan-and-zoom user flow canvas"/>`,
    `<script type="application/ld+json">${jsonLd}</script>`,
    buildAnalyticsHeadTags(env),
  ]
    .filter(Boolean)
    .join('');

  html = html.replace(
    `<title>${escapeHtml(journey.title)}</title><link rel="icon" href="data:,"/>`,
    `<title>${escapeHtml(SITE_TITLE)}</title>${headEnhancements}`,
  );

  const semanticFallback = buildSemanticSummaryHtml({ journey, pkg, siteUrl: normalizedUrl, repoUrl });
  html = html.replace('</main>', `${semanticFallback}</main>`);
  html = html.replace(
    '<noscript>Enable JavaScript to view this journey</noscript>',
    `<noscript><div style="max-width:680px;margin:48px auto;padding:0 20px;font-family:system-ui,sans-serif;line-height:1.6">` +
      `<h1>UI Journey Review</h1>` +
      `<p>${escapeHtml(SITE_DESCRIPTION)}</p>` +
      `<p><strong>Install Agent Skill:</strong> <code>npx skills add OffloopHQ/ui-journey-review --skill ui-journey-review</code></p>` +
      `<p><strong>npm Package:</strong> <code>npm i ui-journey-review</code></p>` +
      `<p>Enable JavaScript to explore the interactive canvas, or read <a href="/llms.txt">llms.txt</a>, <a href="/llms-full.txt">llms-full.txt</a>, <a href="/feed.xml">Atom feed</a>, or <a href="${escapeHtml(repoUrl)}">GitHub</a>.</p>` +
      `</div></noscript>`,
  );

  const siteConfig = {
    siteUrl: normalizedUrl,
    repo: repoUrl,
    version: pkg.version,
    installCmd: journey.install || 'npx skills add OffloopHQ/ui-journey-review',
    npmCmd: 'npm i ui-journey-review',
    vercelAnalytics: env.SITE_VERCEL_ANALYTICS === '1',
    subscribeUrl: (env.SITE_SUBSCRIBE_URL || '').trim() || undefined,
  };
  const safeConfig = JSON.stringify(siteConfig).replaceAll('<', '\\u003c');
  html = html.replace(
    '</body>',
    `<script>window.__SITE_CONFIG__=${safeConfig};</script><script src="${escapeHtml(siteRuntimeHref)}" defer=""></script></body>`,
  );

  await writeFile(indexPath, html, 'utf-8');

  return {
    ...buildResult,
    siteUrl: normalizedUrl,
    llmsTokensEstimate: Math.ceil(llmsTxt.length / 4),
    releasesCount: releases.length,
    skillDigest: agentSkillsIndex.skills[0].digest,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  buildShowcaseSite()
    .then(res => {
      console.log(
        `Built showcase site (${res.siteUrl}): ${res.screenshots} captures, ${res.releasesCount} release feed items, llms.txt (~${res.llmsTokensEstimate} tokens), ${res.skillDigest.slice(0, 19)}… → ${res.outputDir}`,
      );
    })
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}
