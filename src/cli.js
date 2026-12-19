#!/usr/bin/env node
import { createReadStream, realpathSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildJourney, validateJourney } from './builder.js';
import { inspectImage } from './image.js';
import { layoutJourney } from './layout.js';

const PKG_PATH = fileURLToPath(new URL('../package.json', import.meta.url));
const SKILL_SRC_DIR = fileURLToPath(new URL('../skills/ui-journey-review', import.meta.url));
const VIEWER_SRC_DIR = fileURLToPath(new URL('./viewer', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

const HELP = `ui-journey-review — Review UI flows as an interactive pan-and-zoom canvas.

Usage:
  ui-journey-review layout <spec.json> [-o <journey.json>] [--build <dir>] [--base-dir <dir>]
  ui-journey-review layout --inspect <image> [...]
  ui-journey-review build <journey.json> --output <dir>
  ui-journey-review validate <journey.json>
  ui-journey-review preview <journey.json> [--port 43192] [--host 127.0.0.1]
  ui-journey-review init [dir]
  ui-journey-review install-skill [--target agents|claude|cursor|all] [--global]

Options:
  -o, --output <dir|file>  Output directory (for build) or journey JSON file (for layout)
  --build <dir>            Also validate and export static site into <dir> (for layout)
  --base-dir <dir>         Base directory for resolving relative asset paths (for layout)
  --spine-gap <number>     Horizontal gap between main-spine nodes (for layout)
  --lane-gap <number>      Vertical gap between lanes in multi-lane specs (for layout)
  --max-branch-cols <n>    Maximum columns inside auto-laid-out branches (for layout)
  --inspect                Inspect PNG/JPEG/WebP dimensions and SHA-256 checksums (for layout)
  -p, --port <number>      Port for preview server (default: 43192)
  -H, --host <host>        Bind address for preview server (default: 127.0.0.1)
  -t, --target <name>      Skill target for install-skill: agents, claude, cursor, all (default: agents)
  -g, --global             Install self-contained skill into home directory
  -v, --version            Print version number
  -h, --help               Show this help message
`;

async function getVersion() {
  const pkg = JSON.parse(await readFile(PKG_PATH, 'utf-8'));
  return pkg.version;
}

async function runLayout(filesArg, options) {
  if (options.inspect) {
    if (!filesArg.length) throw new Error('Missing image path(s). Usage: ui-journey-review layout --inspect <image> [...]');
    const results = [];
    for (const filePath of filesArg) {
      const info = await inspectImage(filePath);
      results.push({ ...info, path: filePath });
    }
    console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
    return;
  }

  const fileArg = filesArg[0];
  if (!fileArg) throw new Error('Missing spec JSON path. Usage: ui-journey-review layout <spec.json> [-o <journey.json>] [--build <dir>]');
  if (options.build && !options.output) {
    throw new Error('--build requires --output so journey.json is written alongside assets/');
  }

  const specPath = path.resolve(fileArg);
  const baseDir = options.baseDir ? path.resolve(options.baseDir) : path.dirname(specPath);
  const spec = JSON.parse(await readFile(specPath, 'utf-8'));

  const layoutOpts = { baseDir };
  if (options.spineGap !== undefined) {
    const gap = Number(options.spineGap);
    if (!Number.isInteger(gap) || gap < 0) throw new Error(`Invalid --spine-gap: ${options.spineGap}`);
    layoutOpts.spineGap = gap;
  }
  if (options.laneGap !== undefined) {
    const gap = Number(options.laneGap);
    if (!Number.isInteger(gap) || gap < 0) throw new Error(`Invalid --lane-gap: ${options.laneGap}`);
    layoutOpts.laneGap = gap;
  }
  if (options.maxBranchCols !== undefined) {
    const cols = Number(options.maxBranchCols);
    if (!Number.isInteger(cols) || cols <= 0) throw new Error(`Invalid --max-branch-cols: ${options.maxBranchCols}`);
    layoutOpts.maxBranchCols = cols;
  }

  const journey = await layoutJourney(spec, layoutOpts);
  const rendered = JSON.stringify(journey, null, 2) + '\n';

  if (options.output) {
    const outPath = path.resolve(options.output);
    const outDir = path.dirname(outPath);
    if (options.build && Object.keys(journey.screens || {}).length > 0 && outDir !== baseDir) {
      const hasAssets = await stat(path.join(outDir, 'assets')).then(s => s.isDirectory()).catch(() => false);
      if (!hasAssets) {
        throw new Error(
          `--output directory (${outDir}) does not contain assets/; write journey.json alongside assets/ (e.g. ${path.join(baseDir, 'journey.json')}) or copy assets/ there first.`,
        );
      }
    }
    await mkdir(outDir, { recursive: true });
    await writeFile(outPath, rendered, 'utf-8');
    const branchCount = (journey.branches || []).length;
    console.log(
      `Wrote ${outPath}: ${Object.keys(journey.screens || {}).length} screens, ` +
      `${journey.graph.nodes.length} main nodes, ${branchCount} branches ` +
      `(${journey.graph.width}x${journey.graph.height})`,
    );
    if (options.build) {
      const result = await buildJourney({ input: outPath, output: options.build });
      console.log(`Built ${result.id}: ${result.screenshots} verified captures → ${result.indexPath}`);
    }
  } else {
    process.stdout.write(rendered);
  }
}

async function runValidate(fileArg) {
  if (!fileArg) throw new Error('Missing journey JSON path. Usage: ui-journey-review validate <journey.json>');
  const resolved = path.resolve(fileArg);
  const data = JSON.parse(await readFile(resolved, 'utf-8'));
  const files = await validateJourney(data, { baseDir: path.dirname(resolved), checkFiles: true });
  const branchCount = (data.branches || []).length;
  console.log(`Valid ${data.id}: ${files.size} verified captures, ${data.graph.nodes.length} main nodes, ${branchCount} branches`);
}

async function runBuild(fileArg, outputArg) {
  if (!fileArg) throw new Error('Missing journey JSON path. Usage: ui-journey-review build <journey.json> --output <dir>');
  if (!outputArg) throw new Error('Missing --output <dir>. Usage: ui-journey-review build <journey.json> --output <dir>');
  const result = await buildJourney({ input: fileArg, output: outputArg });
  console.log(`Built ${result.id}: ${result.screenshots} verified captures → ${result.indexPath}`);
}

async function runPreview(fileArg, { port, host }) {
  if (!fileArg) throw new Error('Missing journey JSON path. Usage: ui-journey-review preview <journey.json>');
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ui-journey-review-'));
  const cleanup = async () => {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  };
  try {
    const result = await buildJourney({ input: fileArg, output: tmpDir });
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://${host}`);
        const relPath = decodeURIComponent(reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, ''));
        const filePath = path.resolve(tmpDir, relPath);
        const relCheck = path.relative(tmpDir, filePath);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          res.writeHead(403).end('Forbidden');
          return;
        }
        const info = await stat(filePath).catch(() => null);
        if (!info || !info.isFile()) {
          res.writeHead(404).end('Not Found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
        createReadStream(filePath).pipe(res);
      } catch {
        res.writeHead(500).end('Internal Server Error');
      }
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`Previewing ${result.id} (${result.screenshots} captures) at http://${host}:${actualPort}`);
    console.log('Press Ctrl+C to stop.');

    const shutdown = () => {
      server.close(async () => {
        await cleanup();
        process.exit(0);
      });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    await cleanup();
    throw err;
  }
}

async function runInit(dirArg) {
  const targetDir = path.resolve(dirArg || 'journey-review');
  const assetsDir = path.join(targetDir, 'assets');
  const journeyPath = path.join(targetDir, 'journey.json');
  await mkdir(assetsDir, { recursive: true });
  const starter = {
    $schema: 'https://unpkg.com/ui-journey-review/src/schema.json',
    schemaVersion: 2,
    id: path.basename(targetDir).replace(/[^A-Za-z0-9_-]+/g, '-').toLowerCase() || 'my-journey',
    title: 'My Feature Review',
    subtitle: 'Illustrative flow outline — replace with real Light/Dark captures in assets/',
    platform: 'desktop-web',
    screens: {},
    graph: {
      width: 960,
      height: 320,
      nodes: [
        { id: 'entry', kind: 'text', title: 'Entry point', state: 'Where the user starts', x: 64, y: 112, width: 220 },
        { id: 'check', kind: 'decision', title: 'Valid input?', x: 384, y: 122, width: 160 },
        { id: 'done', kind: 'text', title: 'Completed', state: 'Verified end state', x: 644, y: 112, width: 220 },
      ],
      edges: [
        { from: 'entry', to: 'check', points: [[284, 160], [384, 160]], label: 'Submit', labelAt: [334, 140] },
        { from: 'check', to: 'done', points: [[544, 160], [644, 160]], label: 'Yes', labelAt: [594, 140] },
      ],
    },
  };
  await writeFile(journeyPath, JSON.stringify(starter, null, 2) + '\n', 'utf-8');
  console.log(`Initialized starter journey at ${journeyPath}`);
  console.log(`Run: npx ui-journey-review preview ${path.relative(process.cwd(), journeyPath) || journeyPath}`);
}

async function runInstallSkill({ target, global: isGlobal, cwd = process.cwd() }) {
  const TARGET_DIRS = {
    agents: '.agents/skills/ui-journey-review',
    claude: '.claude/skills/ui-journey-review',
    cursor: '.cursor/skills/ui-journey-review',
  };
  const selected = target === 'all' ? Object.keys(TARGET_DIRS) : [target];
  for (const name of selected) {
    if (!Object.hasOwn(TARGET_DIRS, name)) {
      throw new Error(`Unknown skill target "${name}". Use agents, claude, cursor, or all.`);
    }
  }
  const viewerCss = await readFile(path.join(VIEWER_SRC_DIR, 'viewer.css'), 'utf-8');
  const runtimeJs = await readFile(path.join(VIEWER_SRC_DIR, 'runtime.js'), 'utf-8');
  const standaloneCss = viewerCss.replace(/\/\* @standalone-(?:start|end) \*\/\r?\n?/g, '');
  const standaloneJs =
    '// Generated from src/viewer/runtime.js — do not edit directly.\n' +
    '(() => {\n' +
    runtimeJs.replace('export function mountJourney(', 'function mountJourney(') +
    "\n  mountJourney(document.getElementById('journey'), window.JOURNEY, { standalone: true });\n" +
    '})();\n';

  const base = isGlobal ? os.homedir() : path.resolve(cwd);
  const installed = [];
  for (const name of selected) {
    const dest = path.join(base, TARGET_DIRS[name]);
    const scriptsDest = path.join(dest, 'scripts');
    await mkdir(scriptsDest, { recursive: true });
    await cp(path.join(SKILL_SRC_DIR, 'SKILL.md'), path.join(dest, 'SKILL.md'));
    await cp(path.join(SKILL_SRC_DIR, 'references'), path.join(dest, 'references'), { recursive: true });
    const agentsDir = path.join(SKILL_SRC_DIR, 'agents');
    if (await stat(agentsDir).then(s => s.isDirectory()).catch(() => false)) {
      await cp(agentsDir, path.join(dest, 'agents'), { recursive: true });
    }
    for (const pyScript of ['build.py', 'layout.py']) {
      const srcPy = path.join(SKILL_SRC_DIR, 'scripts', pyScript);
      if (await stat(srcPy).then(s => s.isFile()).catch(() => false)) {
        await cp(srcPy, path.join(scriptsDest, pyScript));
      }
    }
    await writeFile(path.join(scriptsDest, 'journey.css'), standaloneCss, 'utf-8');
    await writeFile(path.join(scriptsDest, 'journey.js'), standaloneJs, 'utf-8');
    await cp(path.join(VIEWER_SRC_DIR, 'mona-sans.woff2'), path.join(scriptsDest, 'mona-sans.woff2'));
    installed.push(dest);
  }
  for (const dir of installed) {
    console.log(`Installed self-contained ui-journey-review skill → ${dir}`);
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      build: { type: 'string' },
      'base-dir': { type: 'string' },
      'spine-gap': { type: 'string' },
      'lane-gap': { type: 'string' },
      'max-branch-cols': { type: 'string' },
      inspect: { type: 'boolean', default: false },
      port: { type: 'string', short: 'p', default: '43192' },
      host: { type: 'string', short: 'H', default: '127.0.0.1' },
      target: { type: 'string', short: 't', default: 'agents' },
      global: { type: 'boolean', short: 'g', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });

  if (values.version) {
    console.log(await getVersion());
    return;
  }

  const [command, ...rest] = positionals;
  if (values.help || !command || command === 'help') {
    console.log(HELP);
    return;
  }

  if (command === 'layout') {
    await runLayout(rest, {
      output: values.output,
      build: values.build,
      baseDir: values['base-dir'],
      spineGap: values['spine-gap'],
      laneGap: values['lane-gap'],
      maxBranchCols: values['max-branch-cols'],
      inspect: values.inspect,
    });
  } else if (command === 'validate') {
    await runValidate(rest[0]);
  } else if (command === 'build') {
    await runBuild(rest[0], values.output);
  } else if (command === 'preview') {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${values.port}`);
    }
    await runPreview(rest[0], { port, host: values.host });
  } else if (command === 'init') {
    await runInit(rest[0]);
  } else if (command === 'install-skill') {
    await runInstallSkill({ target: values.target, global: values.global, cwd: rest[0] || process.cwd() });
  } else {
    throw new Error(`Unknown command "${command}". Run "ui-journey-review --help" for usage.`);
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isExecutedDirectly()) {
  runCli().catch(err => {
    console.error(`Cannot run ui-journey-review: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
