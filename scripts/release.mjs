#!/usr/bin/env node
/**
 * One release updates every channel: main + tag, npm, GitHub Release, and the showcase site.
 *
 *   npm run release:status                              What each channel serves, and what is unreleased
 *   npm run release -- minor --notes "One-line summary"  Release (patch | minor | major | x.y.z)
 *   npm run release -- minor --notes "..." --dry-run     Run the checks and the site build; change nothing
 *
 * Every step first checks whether it is already done, so after a failure run the same version again
 * (`npm run release -- 0.2.0`) to finish the remaining channels. Needs `gh` and `vercel` signed in.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { BUILD_CONTEXT_FILE, readBuildContext } from './build-site.mjs';
import { thanksFor } from './credit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const PACKAGE = 'ui-journey-review';
const REPO = 'OffloopHQ/ui-journey-review';
const VERCEL_PROJECT = 'ui-journey-review';
const SITE_URL = 'https://ui-journey.bymona.dev';
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], ...options })?.trim();
const show = (cmd, args, options = {}) => run(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
const attempt = fn => {
  try {
    return fn();
  } catch {
    return null;
  }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function compareVersions(a, b) {
  const [x, y] = [a, b].map(v => SEMVER.exec(v).slice(1).map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

export function resolveVersion(request, current) {
  if (SEMVER.test(request)) return request;
  const [major, minor, patch] = SEMVER.exec(current).slice(1).map(Number);
  if (request === 'major') return `${major + 1}.0.0`;
  if (request === 'minor') return `${major}.${minor + 1}.0`;
  if (request === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Expected patch, minor, major, or x.y.z, not "${request}"`);
}

/** Channels that do not serve exactly `version` built from `commit`. */
export function channelProblems(state, { version, commit }) {
  const problems = [];
  if (state.main !== version) problems.push(`main has ${state.main}`);
  if (state.npm !== version) problems.push(`npm latest is ${state.npm ?? 'unavailable'}`);
  if (state.githubRelease !== `v${version}`) problems.push(`latest GitHub Release is ${state.githubRelease ?? 'missing'}`);
  if (state.site?.version !== version) problems.push(`site serves ${state.site?.version ?? 'an unknown version'}`);
  else if (state.site.commit !== commit) problems.push(`site was built from ${state.site.commit?.slice(0, 7) ?? 'an unknown commit'}, not the tag`);
  return problems;
}

async function siteVersion() {
  const get = async file => {
    const res = await fetch(`${SITE_URL}/${file}?t=${Date.now()}`, { signal: AbortSignal.timeout(15000) });
    return res.ok ? res.text() : null;
  };
  const stamp = await get('version.json').catch(() => null);
  if (stamp) return JSON.parse(stamp);
  // Sites deployed before version.json existed only carry the version in their page config.
  const version = (await get('index.html').catch(() => null))?.match(/__SITE_CONFIG__=\{.*?"version":"([^"]+)"/)?.[1];
  return version ? { version } : null;
}

const npmLatest = () => attempt(() => run('npm', ['view', PACKAGE, 'dist-tags.latest', '--prefer-online']));
const tagCommit = version => attempt(() => run('git', ['rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`]));

async function readState() {
  run('git', ['fetch', '--quiet', '--tags', 'origin', 'main']);
  return {
    main: JSON.parse(run('git', ['show', 'origin/main:package.json'])).version,
    npm: npmLatest(),
    githubRelease: attempt(() => run('gh', ['release', 'view', '--repo', REPO, '--json', 'tagName', '--jq', '.tagName'])),
    site: await siteVersion(),
  };
}

async function printStatus(version) {
  const state = await readState();
  const target = version ?? state.main;
  const commit = tagCommit(target);
  console.log(`main            ${state.main}${tagCommit(state.main) ? '' : ' (not tagged)'}`);
  console.log(`npm             ${state.npm ?? 'unavailable'}`);
  console.log(`GitHub Release  ${state.githubRelease ?? 'none'}`);
  console.log(`site            ${state.site ? `${state.site.version} (${state.site.commit?.slice(0, 7) ?? 'commit unknown'})` : 'unavailable'}`);
  console.log(`agent skill     installs from main, so it is always at the latest commit`);
  const unreleased = commit ? run('git', ['log', '--no-merges', '--format=%h %s', `v${target}..origin/main`]).replace(/^(?=.)/gm, '  ') : '';
  if (unreleased) console.log(`\nOn main but in no release since v${target}:\n${unreleased}`);
  const problems = channelProblems(state, { version: target, commit });
  console.log(problems.length ? `\nOut of step with ${target}: ${problems.join('; ')}.` : `\nEvery channel serves ${target}.`);
  return { state, problems };
}

function preflight({ version, npm, notes }) {
  if (!notes) throw new Error('Add --notes "One-line summary"; it becomes the tag, release, and feed text');
  if (notes.includes('\n') || notes.includes('|')) throw new Error('--notes must be one line without "|"');
  if (npm === null) throw new Error('Cannot read the current npm version');
  if (compareVersions(version, npm) <= 0) throw new Error(`${version} is not newer than npm ${npm}`);
  if (run('git', ['status', '--porcelain'])) throw new Error('Commit or remove local changes first');
  const head = run('git', ['rev-parse', 'HEAD']);
  if (head !== run('git', ['rev-parse', 'origin/main'])) throw new Error('Check out the latest origin/main first');
  const checks = JSON.parse(run('gh', ['run', 'list', '--repo', REPO, '--workflow', 'validate.yml', '--commit', head, '--json', 'conclusion']));
  if (!checks.some(check => check.conclusion === 'success')) throw new Error(`The Validate workflow has not passed on ${head.slice(0, 7)}`);
}

/** Commit the version, tag it, and push both or neither. */
async function tagRelease(version, notes) {
  const before = run('git', ['rev-parse', 'HEAD']);
  const source = await readFile(PKG_PATH, 'utf-8');
  const current = JSON.parse(source).version;
  if (current !== version) {
    await writeFile(PKG_PATH, source.replace(`"version": "${current}"`, `"version": "${version}"`));
    run('git', ['commit', '--quiet', '-m', `Release v${version}`, '--', 'package.json']);
  }
  run('git', ['tag', '-a', `v${version}`, '-m', notes]);
  try {
    show('git', ['push', '--atomic', 'origin', 'HEAD:refs/heads/main', `refs/tags/v${version}`]);
  } catch (error) {
    run('git', ['tag', '-d', `v${version}`]);
    run('git', ['reset', '--hard', '--quiet', before]);
    throw new Error(`Nothing was released: the push was rejected (${error.message.split('\n')[0]})`);
  }
}

/** The tag starts release.yml, which waits for a maintainer to approve the `publish` environment, then tests and publishes to npm. */
async function waitForNpm(version, minutes = 30) {
  const isPublished = () => attempt(() => run('npm', ['view', `${PACKAGE}@${version}`, 'version', '--prefer-online'])) === version;
  let asked = false;
  for (const end = Date.now() + minutes * 60000; Date.now() < end; await sleep(10000)) {
    if (isPublished()) return;
    const [job] = JSON.parse(run('gh', ['run', 'list', '--repo', REPO, '--workflow', 'release.yml', '--branch', `v${version}`, '--limit', '1', '--json', 'databaseId,status,conclusion,url']));
    if (job?.status === 'waiting' && !asked) {
      asked = true;
      console.log(`Approve the npm publish (Review deployments -> publish): ${job.url}`);
    }
    if (job?.status === 'completed' && job.conclusion !== 'success') {
      throw new Error(`npm publish failed. See \`gh run view ${job.databaseId} --log-failed\`, rerun it with \`gh run rerun ${job.databaseId} --failed\`, then run this release again`);
    }
  }
  throw new Error(`npm does not serve ${version} after ${minutes} minutes; run this release again once it does`);
}

/**
 * Deploy the site from a clean copy of `ref`. Vercel builds it, because the project's analytics settings are
 * sensitive values that only its own builds can read; the copy carries the Git data those builds lack.
 */
async function releaseSite(ref, version, { deploy }) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'ujr-release-'));
  try {
    const archive = path.join(tmp, 'source.tar');
    const source = path.join(tmp, 'source');
    await mkdir(source);
    run('git', ['archive', '--format=tar', '--output', archive, ref]);
    run('tar', ['-xf', archive, '-C', source]);
    const commit = run('git', ['rev-parse', `${ref}^{commit}`]);
    const { releases } = await readBuildContext({ version });
    await writeFile(path.join(source, BUILD_CONTEXT_FILE), JSON.stringify({ commit, releases }));

    // The same build Vercel will run, so a broken one stops here instead of on production.
    run('npm', ['run', 'build:site'], { cwd: source });
    const stamp = JSON.parse(await readFile(path.join(source, 'dist', 'site', 'version.json'), 'utf-8'));
    if (stamp.version !== version || stamp.commit !== commit) throw new Error(`The site build is stamped ${stamp.version} ${stamp.commit}, not ${version} ${commit}`);
    if (!deploy) return;
    await rm(path.join(source, 'dist'), { recursive: true });
    run('vercel', ['link', '--yes', '--project', VERCEL_PROJECT], { cwd: source });
    show('vercel', ['deploy', '--prod', '--yes'], { cwd: source });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Thanks for everyone credited (see CONTRIBUTING.md) between the last release before `version` and `ref`. */
function releaseThanks(ref, version) {
  const previous = attempt(() => run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', '--exclude', `v${version}`, ref]));
  return previous ? thanksFor(`${previous}..${ref}`) : '';
}

async function release(request, { notes, dryRun }) {
  run('gh', ['auth', 'status']);
  run('vercel', ['whoami']);
  const state = await readState();
  const version = resolveVersion(request, state.main);
  const tagged = Boolean(run('git', ['ls-remote', '--tags', 'origin', `refs/tags/v${version}`]));
  if (!tagged) preflight({ version, npm: state.npm, notes });

  if (dryRun) {
    const ref = tagged ? `v${version}` : 'HEAD';
    const built = tagged ? version : state.main;
    await releaseSite(ref, built, { deploy: false });
    const thanks = releaseThanks(ref, version);
    if (thanks) console.log(`The GitHub Release will end with:\n\n${thanks}\n`);
    console.log(`Dry run passed for ${version}: the checks and the site build work. Nothing was pushed, published, or deployed.`);
    return;
  }

  const step = (name, done) => console.log(`${done ? 'Already done' : 'Running'}: ${name}`);
  step(`commit and tag v${version}`, tagged);
  if (!tagged) await tagRelease(version, notes);

  step(`publish ${version} to npm`, state.npm === version);
  if (state.npm !== version) await waitForNpm(version);

  const hasRelease = attempt(() => run('gh', ['release', 'view', `v${version}`, '--repo', REPO])) !== null;
  step(`GitHub Release v${version}`, hasRelease);
  if (!hasRelease) {
    const summary = run('git', ['tag', '-l', '--format=%(subject)', `v${version}`]);
    // gh puts --notes before generated notes, and the Thanks section belongs after them, so build the body here.
    const generated = run('gh', ['api', `repos/${REPO}/releases/generate-notes`, '-f', `tag_name=v${version}`, '--jq', '.body']);
    const notes = [summary, generated, releaseThanks(`v${version}`, version)].filter(Boolean).join('\n\n');
    run('gh', ['release', 'create', `v${version}`, '--repo', REPO, '--verify-tag', '--title', `v${version}`, '--notes', notes]);
  }

  const siteDone = state.site?.version === version && state.site.commit === tagCommit(version);
  step(`deploy the site from v${version}`, siteDone);
  if (!siteDone) await releaseSite(`v${version}`, version, { deploy: true });

  console.log();
  let problems;
  for (let i = 0; i < 6; i++) {
    problems = channelProblems(await readState(), { version, commit: tagCommit(version) });
    if (!problems.length) break;
    await sleep(5000);
  }
  await printStatus(version);
  if (problems.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { notes: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
    });
    if (positionals.length !== 1) throw new Error('Usage: npm run release -- <patch|minor|major|x.y.z> --notes "Summary" [--dry-run], or npm run release:status');
    if (positionals[0] === 'status') {
      const { problems } = await printStatus();
      if (problems.length) process.exitCode = 1;
    } else await release(positionals[0], { notes: values.notes?.trim(), dryRun: values['dry-run'] });
  } catch (error) {
    console.error(`${error.message}${error.stderr ? `\n${String(error.stderr).trim()}` : ''}`);
    process.exitCode = 1;
  }
}
