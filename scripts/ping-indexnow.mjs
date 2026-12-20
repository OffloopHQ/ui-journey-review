#!/usr/bin/env node
/**
 * Optional IndexNow ping helper for releases (Bing, ChatGPT Search, Perplexity, Yandex).
 * Usage:
 *   SITE_INDEXNOW_KEY=<your-key> node scripts/ping-indexnow.mjs
 */
const key = (process.env.SITE_INDEXNOW_KEY || '').trim();
const siteUrl = (process.env.SITE_URL || 'https://ui-journey.bymona.dev').replace(/\/+$/, '');

if (!key) {
  console.error('Set SITE_INDEXNOW_KEY (8-128 alphanumeric/hyphen chars) before pinging IndexNow.');
  process.exit(1);
}

const host = new URL(siteUrl).host;
const payload = {
  host,
  key,
  keyLocation: `${siteUrl}/${key}.txt`,
  urlList: [
    `${siteUrl}/`,
    `${siteUrl}/llms.txt`,
    `${siteUrl}/llms-full.txt`,
    `${siteUrl}/feed.xml`,
    `${siteUrl}/feed.json`,
    `${siteUrl}/.well-known/agent-skills/index.json`,
  ],
};

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(payload),
});

if (!res.ok) {
  console.error(`IndexNow ping failed: HTTP ${res.status} ${await res.text()}`);
  process.exit(1);
}
console.log(`IndexNow accepted ${payload.urlList.length} URLs for ${host} (HTTP ${res.status}).`);
