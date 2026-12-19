import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computePngLqip } from './image.js';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const VIEWER_DIR = path.join(SRC_DIR, 'viewer');
const FONT_FILE = 'mona-sans.woff2';
const PLATFORMS = new Set(['desktop-web', 'mobile']);
const RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function requireCond(condition, message) {
  if (!condition) throw new Error(message);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPoint(value) {
  return Array.isArray(value) && value.length === 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isSubPath(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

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

export function minifyCss(source) {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return (
    stripped
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .join('\n') + '\n'
  );
}

export function minifyJs(source) {
  const out = [];
  const n = source.length;
  const regexPrev = new Set('(,=:[!&|?{};+-*/%^~<>');
  let prevSig = '';
  let i = 0;

  while (i < n) {
    const ch = source[i];
    const nxt = i + 1 < n ? source[i + 1] : '';

    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out.push(ch);
      i++;
      while (i < n) {
        const c = source[i];
        out.push(c);
        if (c === '\\' && i + 1 < n) {
          i++;
          out.push(source[i]);
        } else if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      prevSig = quote;
      continue;
    }

    if (ch === '/' && nxt === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && nxt === '*') {
      i += 2;
      while (i + 1 < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (ch === '/' && (!prevSig || regexPrev.has(prevSig))) {
      out.push(ch);
      i++;
      let inClass = false;
      while (i < n) {
        const c = source[i];
        out.push(c);
        if (c === '\\' && i + 1 < n) {
          i++;
          out.push(source[i]);
        } else if (c === '[') {
          inClass = true;
        } else if (c === ']') {
          inClass = false;
        } else if (c === '/' && !inClass) {
          i++;
          break;
        } else if (c === '\n') {
          i++;
          break;
        }
        i++;
      }
      prevSig = '/';
      continue;
    }

    out.push(ch);
    if (!/\s/.test(ch)) prevSig = ch;
    i++;
  }

  return (
    out
      .join('')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .join('\n') + '\n'
  );
}

/**
 * Validate a Journey v2 object and (when baseDir is given) verify every local screenshot file and SHA-256.
 * @param {Record<string, any>} data
 * @param {{ baseDir?: string, checkFiles?: boolean }} [options]
 * @returns {Promise<Map<string, string>>} Map of relative asset src -> resolved absolute file path
 */
export async function validateJourney(data, options = {}) {
  const checkFiles = options.checkFiles ?? Boolean(options.baseDir);
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : null;
  const realBaseDir = baseDir ? await realpath(baseDir).catch(() => baseDir) : null;

  requireCond(data && typeof data === 'object' && !Array.isArray(data), 'Journey document must be an object');
  const looksLikeSpec = ('nodes' in data || 'lanes' in data || 'defaultProvenance' in data) && (!data.graph || data.schemaVersion !== 2);
  if (looksLikeSpec) {
    throw new Error('Input looks like a concise layout spec; run `ui-journey-review layout` (or `layoutJourney()`) first to produce a v2 journey.json');
  }
  requireCond(data.schemaVersion === 2, 'schemaVersion must be 2');
  for (const key of ['id', 'title']) {
    requireCond(isNonEmptyString(data[key]), `${key} is required`);
  }
  requireCond(data.subtitle === undefined || typeof data.subtitle === 'string', 'subtitle must be text');
  if ('install' in data && data.install !== undefined) {
    requireCond(isNonEmptyString(data.install), 'install must be nonempty text');
  }
  if ('repo' in data && data.repo !== undefined) {
    requireCond(typeof data.repo === 'string' && /^https:\/\/\S+$/.test(data.repo), 'repo must be an https:// URL');
  }
  requireCond(PLATFORMS.has(data.platform ?? 'desktop-web'), 'platform must be desktop-web or mobile');

  const graph = data.graph;
  requireCond(graph && typeof graph === 'object', 'graph is required');
  requireCond(isFiniteNumber(graph.width) && graph.width > 0 && isFiniteNumber(graph.height) && graph.height > 0, 'Invalid canvas size');
  requireCond(Array.isArray(graph.nodes) && graph.nodes.length > 0, 'A journey needs nodes');
  requireCond(Array.isArray(graph.edges), 'graph.edges must be an array');

  const screens = data.screens;
  requireCond(screens && typeof screens === 'object' && !Array.isArray(screens), 'screens must be an object');

  const branches = data.branches ?? [];
  requireCond(Array.isArray(branches), 'branches must be an array');

  const allNodes = [...graph.nodes, ...branches.flatMap(b => (Array.isArray(b?.nodes) ? b.nodes : []))];
  const ids = allNodes.map(n => n?.id);
  requireCond(ids.every(id => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id)), 'Use CSS-safe node IDs');
  const idSet = new Set(ids);
  requireCond(ids.length === idSet.size, 'Duplicate node ID');

  const mainIds = new Set(graph.nodes.map(n => n.id));
  const screenIds = new Set(graph.nodes.filter(n => n.kind === 'screen').map(n => n.id));
  const branchIds = branches.map(b => b?.id);
  requireCond(branchIds.every(id => typeof id === 'string' && id.length > 0) && branchIds.length === new Set(branchIds).size, 'Invalid branch IDs');

  for (const n of allNodes) {
    requireCond(['screen', 'decision', 'text'].includes(n.kind), `${n.id}: invalid kind`);
    requireCond(isNonEmptyString(n.title), `${n.id}: missing title`);
    requireCond(isFiniteNumber(n.x) && n.x >= 0 && isFiniteNumber(n.y) && n.y >= 0, `${n.id}: invalid position`);
    const width = n.width ?? 160;
    requireCond(isFiniteNumber(width) && width > 0, `${n.id}: invalid width`);
    requireCond(n.kind !== 'screen' || Object.hasOwn(screens, n.screen), `${n.id}: unknown screenshot`);
    requireCond(PLATFORMS.has(n.platform ?? 'desktop-web'), `${n.id}: platform must be desktop-web or mobile`);
  }
  const laneNodes = graph.nodes.filter(n => n.lane !== undefined);
  requireCond(
    laneNodes.every(n => Number.isInteger(n.lane) && n.lane >= 0) && [0, graph.nodes.length].includes(laneNodes.length),
    'lane must be a nonnegative integer on every main node or on none',
  );

  const edgeGroups = [[graph.edges, mainIds]];
  for (const b of branches) {
    requireCond(screenIds.has(b.from) && Array.isArray(b.nodes) && b.nodes.length > 0, `${b.id}: branch must start on a main screen`);
    requireCond(isNonEmptyString(b.title) && isNonEmptyString(b.action), 'Missing branch labels');
    const bounds = b.bounds;
    requireCond(
      bounds &&
        isFiniteNumber(bounds.x) && bounds.x >= 0 &&
        isFiniteNumber(bounds.y) && bounds.y >= 0 &&
        isFiniteNumber(bounds.width) && bounds.width > 0 &&
        isFiniteNumber(bounds.height) && bounds.height > 0,
      'Invalid branch bounds',
    );
    if ('hotspot' in b && b.hotspot !== undefined) {
      const h = b.hotspot;
      requireCond(
        Array.isArray(h) &&
          h.length === 4 &&
          h.every(v => isFiniteNumber(v) && v >= 0 && v <= 100) &&
          h[2] > 0 && h[3] > 0 &&
          h[0] + h[2] <= 100 && h[1] + h[3] <= 100,
        'Invalid hotspot percentages',
      );
    }
    requireCond(Array.isArray(b.edges), `${b.id}: edges must be an array`);
    edgeGroups.push([b.edges, new Set([...mainIds, ...b.nodes.map(n => n.id)])]);
  }

  for (const [edges, visibleIds] of edgeGroups) {
    for (const e of edges) {
      requireCond(visibleIds.has(e.from) && visibleIds.has(e.to), 'Edge references a missing or collapsed node');
      requireCond(Array.isArray(e.points) && e.points.length >= 2 && e.points.every(isPoint), 'Invalid edge points');
      requireCond(['neutral', 'error'].includes(e.tone ?? 'neutral'), 'Only failures use semantic edge colors');
      requireCond(!e.label || (typeof e.label === 'string' && isPoint(e.labelAt)), 'A labeled edge needs labelAt');
    }
  }

  if (data.nodeAliases) {
    requireCond(
      typeof data.nodeAliases === 'object' && Object.values(data.nodeAliases).every(target => idSet.has(target)),
      'Unknown alias target',
    );
  }

  const files = new Map();
  for (const [key, screen] of Object.entries(screens)) {
    const variants = screen?.variants;
    const themeKeys = variants && typeof variants === 'object' ? Object.keys(variants).sort() : [];
    requireCond(themeKeys.length === 2 && themeKeys[0] === 'dark' && themeKeys[1] === 'light', `${key}: light and dark captures are required`);
    requireCond(PLATFORMS.has(screen.platform ?? 'desktop-web'), `${key}: platform must be desktop-web or mobile`);

    for (const theme of ['light', 'dark']) {
      const v = variants[theme];
      requireCond(typeof v?.src === 'string' && v.src.length > 0, `${key}: capture path must be inside assets/`);
      const parts = v.src.split(/[\\/]+/).filter(Boolean);
      requireCond(
        !path.isAbsolute(v.src) && parts[0] === 'assets' && !parts.includes('..'),
        `${key}: capture path must be inside assets/`,
      );
      requireCond(isFiniteNumber(v.width) && v.width > 0 && isFiniteNumber(v.height) && v.height > 0, `${key}: invalid image dimensions`);
      const ext = path.extname(v.src).toLowerCase();
      requireCond(RASTER_EXTS.has(ext), `${key}: use raster screenshots`);

      const provenance = v.provenance ?? {};
      requireCond(
        ['sourceRevision', 'device', 'runtime', 'locale', 'captureDate'].every(k => Boolean(provenance[k])),
        `${key}/${theme}: missing capture provenance`,
      );
      requireCond(typeof provenance.fixture === 'boolean' && provenance.theme === theme, `${key}/${theme}: declare fixture and theme`);

      if (checkFiles) {
        requireCond(Boolean(baseDir), `${key}: baseDir is required to verify capture files`);
        const imagePath = path.resolve(baseDir, v.src);
        requireCond(isSubPath(imagePath, baseDir), `${key}: missing or external capture`);
        let realImagePath;
        let info;
        try {
          realImagePath = await realpath(imagePath);
          info = await stat(realImagePath);
        } catch {
          throw new Error(`${key}: missing or external capture`);
        }
        requireCond(isSubPath(realImagePath, realBaseDir), `${key}: missing or external capture`);
        requireCond(info.isFile(), `${key}: missing or external capture`);
        const bytes = await readFile(realImagePath);
        requireCond(sha256(bytes) === v.sha256, `${key}/${theme}: screenshot checksum mismatch`);
        files.set(v.src, realImagePath);
      }
    }
  }

  return files;
}

function runtimeData(data, lqipBySrc = new Map()) {
  const screens = {};
  for (const [key, screen] of Object.entries(data.screens)) {
    const variants = {};
    for (const [theme, v] of Object.entries(screen.variants)) {
      const version = String(v.sha256).slice(0, 10);
      const entry = { src: `${v.src}?v=${version}`, width: v.width, height: v.height };
      const lqip = Number.isInteger(v.lqip) ? v.lqip : lqipBySrc.get(v.src);
      if (Number.isInteger(lqip) && lqip >= -524288 && lqip <= 524287) {
        entry.lqip = lqip;
      }
      variants[theme] = entry;
    }
    const { variants: _ignored, ...rest } = screen;
    screens[key] = { ...rest, variants };
  }
  return { ...data, screens };
}

function openingPreloads(data, theme = 'light', limit = 3) {
  const candidates = [];
  for (const node of data.graph.nodes) {
    if (node.kind !== 'screen') continue;
    if (node.x < 1400 && node.y < 900) {
      const src = data.screens[node.screen]?.variants?.[theme]?.src;
      if (src) candidates.push([node.x + node.y, src]);
    }
  }
  candidates.sort((a, b) => a[0] - b[0]);
  const seen = new Set();
  const urls = [];
  for (const [, src] of candidates) {
    if (!seen.has(src)) {
      seen.add(src);
      urls.push(src);
    }
    if (urls.length >= limit) break;
  }
  return urls;
}

function renderHtml({ title, cssHref, fontHref, dataHref, jsHref, preloads, darkPreloads = [] }) {
  const preloadTags = preloads
    .map(href => `<link rel="preload" href="${escapeHtml(href)}" as="image" fetchpriority="high"/>`)
    .join('');
  // Zero-FOUC theme bootstrap: applies persisted theme before first paint and prioritizes dark preloads when dark.
  const safeDark = JSON.stringify(darkPreloads).replaceAll('<', '\\u003c');
  const themeInit =
    `<script data-theme-init="">` +
    `(function(){try{var t=localStorage.getItem('journey-theme')==='dark'?'dark':'light';document.documentElement.dataset.theme=t;` +
    `if(t==='dark'){for(var h of ${safeDark}){var l=document.createElement('link');l.rel='preload';l.as='image';l.fetchPriority='high';l.href=h;document.head.appendChild(l);}}` +
    `}catch(e){}})();` +
    `</script>`;
  return (
    '<!DOCTYPE html>' +
    '<html lang="en">' +
    '<head>' +
    '<meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"/>' +
    `<title>${escapeHtml(title)}</title>` +
    '<link rel="icon" href="data:,"/>' +
    themeInit +
    `<link rel="preload" href="${escapeHtml(fontHref)}" as="font" type="font/woff2" crossorigin=""/>` +
    `<link rel="stylesheet" href="${escapeHtml(cssHref)}"/>` +
    `<link rel="preload" href="${escapeHtml(dataHref)}" as="script"/>` +
    `<link rel="preload" href="${escapeHtml(jsHref)}" as="script"/>` +
    preloadTags +
    '</head>' +
    '<body>' +
    '<main id="journey" class="is-loading">' +
    '<div class="journey-loader" role="status" aria-live="polite">' +
    '<header class="journey-header"><div class="journey-title">' +
    '<p class="loader-label">Loading journey...</p>' +
    '<span class="loader-progress">0%</span>' +
    '</div></header></div>' +
    '</main>' +
    '<noscript>Enable JavaScript to view this journey</noscript>' +
    `<script src="${escapeHtml(dataHref)}" defer=""></script>` +
    `<script src="${escapeHtml(jsHref)}" defer=""></script>` +
    '</body>' +
    '</html>'
  );
}

/**
 * Build a portable, zero-dependency static review site from a Journey JSON file or in-memory object.
 * @param {{ input: string | Record<string, any>, output: string, baseDir?: string }} options
 */
export async function buildJourney(options) {
  requireCond(options && options.output, 'output directory is required');
  const outputDir = path.resolve(options.output);
  requireCond(!isSubPath(outputDir, SRC_DIR), 'Export outside the framework source directory');

  let data;
  let baseDir;
  let inputBytes;
  if (typeof options.input === 'string') {
    const sourcePath = path.resolve(options.input);
    inputBytes = await readFile(sourcePath);
    data = JSON.parse(inputBytes.toString('utf-8'));
    baseDir = options.baseDir ? path.resolve(options.baseDir) : path.dirname(sourcePath);
  } else {
    data = options.input;
    inputBytes = Buffer.from(JSON.stringify(data), 'utf-8');
    baseDir = options.baseDir ? path.resolve(options.baseDir) : process.cwd();
  }

  const files = await validateJourney(data, { baseDir, checkFiles: true });
  await mkdir(outputDir, { recursive: true });

  const lqipBySrc = new Map();
  for (const [src, imagePath] of files.entries()) {
    const target = path.resolve(outputDir, src);
    requireCond(isSubPath(target, outputDir), 'Output asset escapes export directory');
    await mkdir(path.dirname(target), { recursive: true });
    if (imagePath !== target) {
      await copyFile(imagePath, target);
    }
    if (path.extname(src).toLowerCase() === '.png') {
      const lqip = computePngLqip(await readFile(imagePath));
      if (lqip !== null) lqipBySrc.set(src, lqip);
    }
  }

  const versioned = async name => {
    const bytes = await readFile(path.join(outputDir, name));
    return `${name}?v=${sha256(bytes).slice(0, 12)}`;
  };

  const fontSrcPath = path.join(VIEWER_DIR, FONT_FILE);
  const cssSrcPath = path.join(VIEWER_DIR, 'viewer.css');
  const jsSrcPath = path.join(VIEWER_DIR, 'runtime.js');

  await copyFile(fontSrcPath, path.join(outputDir, FONT_FILE));
  const fontHref = await versioned(FONT_FILE);

  const rawCss = (await readFile(cssSrcPath, 'utf-8')).replace(/\/\* @standalone-(?:start|end) \*\/\r?\n?/g, '');
  const runtimeSource = await readFile(jsSrcPath, 'utf-8');
  const rawJs =
    '(() => {\n' +
    runtimeSource.replace('export function mountJourney(', 'function mountJourney(') +
    "\n  mountJourney(document.getElementById('journey'), window.JOURNEY, { standalone: true });\n" +
    '})();\n';
  await writeFile(path.join(outputDir, 'journey.css'), minifyCss(rawCss.replaceAll(`url("${FONT_FILE}")`, `url("${fontHref}")`)), 'utf-8');
  await writeFile(path.join(outputDir, 'journey.js'), minifyJs(rawJs), 'utf-8');

  const lean = runtimeData(data, lqipBySrc);
  const dataScript = 'journey-data.js';
  await writeFile(path.join(outputDir, dataScript), `window.JOURNEY = ${JSON.stringify(lean)};\n`, 'utf-8');

  const cssHref = await versioned('journey.css');
  const dataHref = await versioned(dataScript);
  const jsHref = await versioned('journey.js');

  const html = renderHtml({
    title: data.title,
    cssHref,
    fontHref,
    dataHref,
    jsHref,
    preloads: openingPreloads(lean, 'light'),
    darkPreloads: openingPreloads(lean, 'dark'),
  });
  const indexPath = path.join(outputDir, 'index.html');
  await writeFile(indexPath, html, 'utf-8');

  const [builderBytes, jsBytes, cssBytes, fontBytes] = await Promise.all([
    readFile(fileURLToPath(import.meta.url)),
    readFile(jsSrcPath),
    readFile(cssSrcPath),
    readFile(fontSrcPath),
  ]);
  const manifest = {
    journey: data.id,
    inputSHA256: sha256(inputBytes),
    frameworkSHA256: {
      'builder.js': sha256(builderBytes),
      'runtime.js': sha256(jsBytes),
      'viewer.css': sha256(cssBytes),
      [FONT_FILE]: sha256(fontBytes),
    },
    screenshots: files.size,
  };
  await writeFile(path.join(outputDir, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

  return {
    id: data.id,
    outputDir,
    indexPath,
    screenshots: files.size,
    manifest,
  };
}
