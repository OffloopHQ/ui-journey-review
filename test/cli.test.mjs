import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src/cli.js');
const WALKTHROUGH = path.join(ROOT, 'skills/ui-journey-review/assets/examples/viewer-walkthrough/journey.json');

describe('CLI & package subpath exports', () => {
  test('supports --help, --version, validate, build, and init', async () => {
    const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf-8'));

    const help = await execFileAsync(process.execPath, [CLI, '--help']);
    assert.match(help.stdout, /ui-journey-review build/);

    const version = await execFileAsync(process.execPath, [CLI, '--version']);
    assert.equal(version.stdout.trim(), pkg.version);

    // Must also execute when invoked through a node_modules/.bin symlink (npx / global install)
    const linkDir = await mkdtemp(path.join(os.tmpdir(), 'ujr-bin-link-'));
    try {
      const binLink = path.join(linkDir, 'ui-journey-review');
      await symlink(CLI, binLink);
      const viaLink = await execFileAsync(process.execPath, [binLink, '--version']);
      assert.equal(viaLink.stdout.trim(), pkg.version);
    } finally {
      await rm(linkDir, { recursive: true, force: true });
    }

    const validated = await execFileAsync(process.execPath, [CLI, 'validate', WALKTHROUGH]);
    assert.match(validated.stdout, /Valid viewer-walkthrough: 4 verified captures/);

    const tmp = await mkdtemp(path.join(os.tmpdir(), 'ujr-cli-'));
    try {
      const outDir = path.join(tmp, 'dist');
      const built = await execFileAsync(process.execPath, [CLI, 'build', WALKTHROUGH, '-o', outDir]);
      assert.match(built.stdout, /Built viewer-walkthrough: 4 verified captures/);
      assert.ok((await stat(path.join(outDir, 'index.html'))).isFile());

      const initDir = path.join(tmp, 'starter');
      await execFileAsync(process.execPath, [CLI, 'init', initDir]);
      const initCheck = await execFileAsync(process.execPath, [CLI, 'validate', path.join(initDir, 'journey.json')]);
      assert.match(initCheck.stdout, /Valid starter: 0 verified captures/);

      const skillWorkspace = path.join(tmp, 'ws');
      const skillInstall = await execFileAsync(process.execPath, [CLI, 'install-skill', skillWorkspace, '--target', 'all']);
      assert.match(skillInstall.stdout, /\.agents\/skills\/ui-journey-review/);
      assert.match(skillInstall.stdout, /\.claude\/skills\/ui-journey-review/);
      assert.match(skillInstall.stdout, /\.cursor\/skills\/ui-journey-review/);
      assert.ok((await stat(path.join(skillWorkspace, '.agents/skills/ui-journey-review/SKILL.md'))).isFile());
      assert.ok((await stat(path.join(skillWorkspace, '.claude/skills/ui-journey-review/references/journey-format.md'))).isFile());
      // Installed skill is self-contained with runnable Python CLI + runtime
      const installedBuildPy = path.join(skillWorkspace, '.agents/skills/ui-journey-review/scripts/build.py');
      const installedLayoutPy = path.join(skillWorkspace, '.agents/skills/ui-journey-review/scripts/layout.py');
      assert.ok((await stat(installedBuildPy)).isFile());
      assert.ok((await stat(installedLayoutPy)).isFile());
      assert.ok((await stat(path.join(skillWorkspace, '.agents/skills/ui-journey-review/scripts/journey.js'))).isFile());
      assert.ok((await stat(path.join(skillWorkspace, '.agents/skills/ui-journey-review/scripts/journey.css'))).isFile());
      assert.ok((await stat(path.join(skillWorkspace, '.agents/skills/ui-journey-review/scripts/mona-sans.woff2'))).isFile());
      const pyVal = await execFileAsync('python3', [installedBuildPy, WALKTHROUGH, '--validate']);
      assert.match(pyVal.stdout, /Valid viewer-walkthrough: 4 verified captures/);

      // Node CLI layout --inspect & layout <spec>
      const inspectOut = await execFileAsync(process.execPath, [
        CLI, 'layout', '--inspect', path.join(path.dirname(WALKTHROUGH), 'assets/outline-light.png'),
      ]);
      const inspectJson = JSON.parse(inspectOut.stdout);
      assert.equal(inspectJson.format, 'png');
      assert.equal(inspectJson.sha256.length, 64);

      const layoutSpec = {
        id: 'cli-layout-demo',
        title: 'CLI Layout Demo',
        defaultProvenance: {
          sourceRevision: 'rev1',
          device: 'Desktop',
          runtime: 'Node',
          locale: 'en',
          captureDate: '2026-12-15T00:00:00Z',
          fixture: true,
        },
        screens: {
          overview: {
            title: 'Overview',
            variants: {
              light: { src: 'assets/outline-light.png' },
              dark: { src: 'assets/outline-dark.png' },
            },
          },
        },
        nodes: [{ id: 'overview', kind: 'screen', screen: 'overview', title: 'Overview' }],
      };
      const specPath = path.join(tmp, 'spec.json');
      const { writeFile, cp } = await import('node:fs/promises');
      await cp(path.join(path.dirname(WALKTHROUGH), 'assets'), path.join(tmp, 'assets'), { recursive: true });
      await writeFile(specPath, JSON.stringify(layoutSpec), 'utf-8');
      const laidOutJson = path.join(tmp, 'laid-out.json');
      const laidOutSite = path.join(tmp, 'laid-out-site');
      const layoutRun = await execFileAsync(process.execPath, [
        CLI, 'layout', specPath, '--output', laidOutJson, '--build', laidOutSite,
      ]);
      assert.match(layoutRun.stdout, /Wrote/);
      assert.match(layoutRun.stdout, /Built cli-layout-demo: 2 verified captures/);
      assert.ok((await stat(path.join(laidOutSite, 'index.html'))).isFile());
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('preview command serves built static review over HTTP and exits cleanly on SIGTERM', async () => {
    const child = spawn(process.execPath, [CLI, 'preview', WALKTHROUGH, '--port', '0', '--host', '127.0.0.1'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const url = await new Promise((resolve, reject) => {
        let out = '';
        let err = '';
        child.stdout.on('data', chunk => {
          out += chunk.toString();
          const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
          if (m) resolve(m[0]);
        });
        child.stderr.on('data', chunk => { err += chunk.toString(); });
        child.once('exit', code => reject(new Error(`preview exited early (${code}): ${err}`)));
      });
      const res = await fetch(url);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /journey-data\.js/);
    } finally {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
  });

  test('enforces strict package.json subpath exports', async () => {
    const main = await import('ui-journey-review');
    assert.equal(typeof main.buildJourney, 'function');
    assert.equal(typeof main.layoutJourney, 'function');
    assert.equal(typeof main.validateJourney, 'function');
    assert.equal(typeof main.defineJourney, 'function');

    const viewer = await import('ui-journey-review/viewer');
    assert.equal(typeof viewer.mountJourney, 'function');
    assert.equal(typeof viewer.UIJourneyReviewElement, 'function');
    assert.equal(typeof viewer.VIEWER_CSS, 'string');

    await assert.rejects(
      () => import('ui-journey-review/src/builder.js'),
      err => err.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    );
  });
});
