import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { syncRuntime } from '../scripts/sync-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find(p => existsSync(p));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

describe('Embedded <ui-journey-review> Web Component & runtime sync', () => {
  test('runtime files in src/viewer and skills/ui-journey-review/scripts are in sync', async () => {
    await syncRuntime({ check: true });
  });

  if (!CHROME) {
    test.skip('headless Chrome not available for Web Component test', () => {});
    return;
  }

  let server;
  let baseUrl;
  let chromeProc;
  let browserWsUrl;
  let userDataDir;

  before(async () => {
    const exampleDir = path.join(ROOT, 'skills/ui-journey-review/assets/examples/viewer-walkthrough');
    const exampleJson = JSON.parse(await readFile(path.join(exampleDir, 'journey.json'), 'utf-8'));

    const hostHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Host App</title>
  <style>
    /* Deliberately hostile global host CSS to prove Shadow DOM isolation */
    * { color: rgb(255, 0, 0) !important; font-family: "Comic Sans MS", cursive !important; }
    body { margin: 0; padding: 24px; background: rgb(240, 230, 255); }
    #embed-slot { width: 1080px; height: 680px; border: 1px solid #ccc; }
  </style>
</head>
<body>
  <h1 id="host-heading">Host Application</h1>
  <div id="embed-slot">
    <ui-journey-review id="viewer" font-url="/src/viewer/mona-sans.woff2"></ui-journey-review>
  </div>
  <script type="module">
    import '/src/viewer/index.js';
    window.__events = [];
    const el = document.getElementById('viewer');
    el.addEventListener('journey-theme-change', e => window.__events.push(['theme', e.detail.theme]));
    el.addEventListener('journey-screen-select', e => window.__events.push(['screen', e.detail.node.id]));
    const data = await (await fetch('/journey.json')).json();
    el.data = data;
  </script>
</body>
</html>`;

    const subpathHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>Subpath src test</title></head>
<body>
  <ui-journey-review id="subpath-viewer" src="/nested/review/journey.json" font-url="/src/viewer/mona-sans.woff2" style="display:block;width:1080px;height:680px;"></ui-journey-review>
  <script type="module">
    import '/src/viewer/index.js';
  </script>
</body>
</html>`;

    let nestedJourneyFetches = 0;
    server = http.createServer((req, res) => {
      const reqPath = new URL(req.url, 'http://127.0.0.1').pathname;
      if (reqPath === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(hostHtml);
        return;
      }
      if (reqPath === '/subpath') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(subpathHtml);
        return;
      }
      if (reqPath === '/journey.json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(exampleJson));
        return;
      }
      if (reqPath === '/nested/review/journey.json') {
        nestedJourneyFetches++;
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(exampleJson));
        return;
      }
      if (reqPath === '/__stats') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ nestedJourneyFetches }));
        return;
      }
      const target = reqPath.startsWith('/nested/review/assets/')
        ? path.join(exampleDir, reqPath.replace('/nested/review/', ''))
        : reqPath.startsWith('/assets/')
          ? path.join(exampleDir, reqPath.slice(1))
          : path.join(ROOT, reqPath.slice(1));
      if (!existsSync(target)) {
        res.writeHead(404).end('Not found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
      createReadStream(target).pipe(res);
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    userDataDir = await mkdtemp(path.join(os.tmpdir(), 'ujr-embed-chrome-'));
    chromeProc = spawn(CHROME, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,820',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    browserWsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      chromeProc.stderr.on('data', d => {
        buf += d.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolve(m[1]);
      });
      chromeProc.once('exit', code => reject(new Error(`Chrome exited (${code}): ${buf}`)));
    });
  });

  after(async () => {
    if (chromeProc && chromeProc.exitCode === null) {
      const exited = new Promise(resolve => chromeProc.once('exit', resolve));
      chromeProc.kill();
      await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
    }
    server?.close();
    if (userDataDir) await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('isolates Shadow DOM CSS, keeps host URL untouched, fires events, and destroys cleanly', async () => {
    const httpBase = browserWsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*/, '');
    const targets = await (await fetch(`${httpBase}/json`)).json();
    const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r));

    let id = 0;
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const mid = ++id;
      const handler = ev => {
        const msg = JSON.parse(ev.data);
        if (msg.id === mid) {
          ws.removeEventListener('message', handler);
          msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evalJs = async expr => {
      const res = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'Evaluation failed');
      return res.result.value;
    };

    try {
      await send('Page.navigate', { url: `${baseUrl}/?hostParam=1` });
      await new Promise(r => setTimeout(r, 700));

      const initial = await evalJs(`(() => {
        const el = document.getElementById('viewer');
        const sr = el.shadowRoot;
        const h1 = sr.querySelector('.journey-title h1');
        const hostH1 = document.getElementById('host-heading');
        return {
          title: h1?.textContent,
          hostColor: getComputedStyle(hostH1).color,
          innerColor: getComputedStyle(h1).color,
          docTitle: document.title,
          nodeCount: sr.querySelectorAll('.journey-node').length,
          fontInjected: !!document.querySelector('style[data-ui-journey-review-font]'),
        };
      })()`);

      assert.equal(initial.title, 'Review a journey');
      assert.equal(initial.hostColor, 'rgb(255, 0, 0)', 'host page keeps its own global CSS');
      assert.notEqual(initial.innerColor, 'rgb(255, 0, 0)', 'Shadow DOM isolates inner viewer from hostile host CSS');
      assert.equal(initial.docTitle, 'Host App', 'embedded mode does not overwrite host document.title');
      assert.equal(initial.nodeCount, 2);
      assert.equal(initial.fontInjected, true, 'font-url registers @font-face in document head');

      // Open detail inside Shadow DOM and verify URL is NOT mutated + event fires + left outline is title-only
      const detailState = await evalJs(`(() => {
        const el = document.getElementById('viewer');
        const sr = el.shadowRoot;
        sr.querySelector('#node-overview .screen-button').click();
        const dlg = sr.querySelector('dialog');
        return {
          open: dlg.open,
          search: location.search,
          outlineHasDesc: !!sr.querySelector('.detail-outline #detail-status'),
          events: window.__events,
        };
      })()`);

      assert.equal(detailState.open, true);
      assert.equal(detailState.search, '?hostParam=1', 'embedded mode keeps host URL untouched when sync-url is unset');
      assert.equal(detailState.outlineHasDesc, false);
      assert.deepEqual(detailState.events, [['screen', 'overview']]);

      // Toggle dark theme inside Shadow DOM: updates element attribute & dispatches event without touching host html
      const themeState = await evalJs(`(() => {
        const el = document.getElementById('viewer');
        el.setTheme('dark');
        return {
          hostHtmlTheme: document.documentElement.dataset.theme || null,
          elAttr: el.getAttribute('theme'),
          elDataTheme: el.dataset.theme,
          events: window.__events,
        };
      })()`);

      assert.equal(themeState.hostHtmlTheme, null, 'embedded theme does not leak to host <html>');
      assert.equal(themeState.elAttr, 'dark');
      assert.equal(themeState.elDataTheme, 'dark');
      assert.deepEqual(themeState.events.at(-1), ['theme', 'dark']);

      // Removing element calls destroy() cleanly
      const destroyed = await evalJs(`(() => {
        const el = document.getElementById('viewer');
        el.remove();
        return { controller: el.controller, dialogs: el.shadowRoot.querySelectorAll('dialog').length };
      })()`);
      assert.equal(destroyed.controller, null);
      assert.equal(destroyed.dialogs, 0);

      // Subpath src="..." rebases relative assets/ against src URL and fetches only once on upgrade
      await send('Page.navigate', { url: `${baseUrl}/subpath` });
      await new Promise(r => setTimeout(r, 900));
      const subpathState = await evalJs(`(async () => {
        const el = document.getElementById('subpath-viewer');
        const imgs = [...el.shadowRoot.querySelectorAll('.screen-frame img')];
        await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(res => { img.onload = img.onerror = res; })));
        const stats = await (await fetch('/__stats')).json();
        return {
          imgSrcs: imgs.map(i => i.src),
          allLoaded: imgs.length >= 2 && imgs.every(i => i.naturalWidth > 0),
          nestedJourneyFetches: stats.nestedJourneyFetches,
        };
      })()`);
      assert.equal(subpathState.nestedJourneyFetches, 1, 'src upgrade should fetch journey JSON exactly once');
      assert.equal(subpathState.allLoaded, true, 'relative assets under nested src path must load cleanly');
      assert.ok(subpathState.imgSrcs.every(s => s.includes('/nested/review/assets/')), `expected rebased URLs, got ${subpathState.imgSrcs.join(', ')}`);
    } finally {
      ws.close();
    }
  });
});
