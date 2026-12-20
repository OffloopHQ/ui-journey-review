import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { channelProblems, compareVersions, resolveVersion } from '../scripts/release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('release', () => {
  test('resolves and orders versions numerically', () => {
    assert.equal(resolveVersion('patch', '0.1.9'), '0.1.10');
    assert.equal(resolveVersion('minor', '0.1.7'), '0.2.0');
    assert.equal(resolveVersion('major', '0.1.7'), '1.0.0');
    assert.equal(resolveVersion('0.3.1', '0.1.7'), '0.3.1');
    assert.throws(() => resolveVersion('v0.2', '0.1.7'), /patch, minor, major/);
    assert.ok(compareVersions('0.1.10', '0.1.9') > 0);
    assert.equal(compareVersions('0.2.0', '0.2.0'), 0);
  });

  test('is complete only when every channel serves the tagged build', () => {
    const target = { version: '0.2.0', commit: 'abcdef1234' };
    const complete = { main: '0.2.0', npm: '0.2.0', githubRelease: 'v0.2.0', site: { version: '0.2.0', commit: 'abcdef1234' } };
    assert.deepEqual(channelProblems(complete, target), []);
    assert.deepEqual(channelProblems({ ...complete, npm: '0.1.7' }, target), ['npm latest is 0.1.7']);
    assert.deepEqual(channelProblems({ ...complete, githubRelease: null }, target), ['latest GitHub Release is missing']);
    assert.deepEqual(channelProblems({ ...complete, site: { version: '0.2.0', commit: '1234567890' } }, target), ['site was built from 1234567, not the tag']);
    assert.equal(channelProblems({ main: '0.1.7', npm: null, githubRelease: null, site: null }, target).length, 4);
  });

  test('a build without Git history takes its commit and release feed from the uploaded context', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'ujr-context-'));
    try {
      for (const entry of ['package.json', 'README.md', 'scripts', 'site', 'skills', 'src']) {
        await cp(path.join(ROOT, entry), path.join(tmp, entry), { recursive: true });
      }
      const releases = ['0.2.0', '0.1.7'].map(version => ({
        version, tag: `v${version}`, title: `ui-journey-review v${version}`, summary: `Notes ${version}`, date: '2026-12-20T00:00:00.000Z', url: `https://example.com/v${version}`,
      }));
      await writeFile(path.join(tmp, 'site/build-context.json'), JSON.stringify({ commit: 'abcdef1234', releases }));
      execFileSync(process.execPath, ['scripts/build-site.mjs'], { cwd: tmp, stdio: 'pipe' });
      const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf-8'));
      assert.deepEqual(JSON.parse(await readFile(path.join(tmp, 'dist/site/version.json'), 'utf-8')), { version, commit: 'abcdef1234' });
      const feed = JSON.parse(await readFile(path.join(tmp, 'dist/site/feed.json'), 'utf-8'));
      assert.deepEqual(feed.items.map(item => item.summary), ['Notes 0.2.0', 'Notes 0.1.7']);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
