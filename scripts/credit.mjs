#!/usr/bin/env node
/**
 * Credit people who contribute through issues. Outside pull requests are closed (see CONTRIBUTING.md), so a
 * maintainer writes every change and names the people behind it with Git trailers.
 *
 *   npm run credit -- trailer <issue> [--as reported|suggested|co-author] [--user <login>]
 *       Print the trailer for an issue's author, or for --user, with their GitHub no-reply address.
 *   npm run credit -- thanks <range>
 *       Print the Thanks section for the commits in <range>, such as v0.3.0..HEAD.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'OffloopHQ/ui-journey-review';

/** Role name on the command line -> trailer key, and the verb the Thanks section uses for it. */
export const ROLES = {
  'co-author': { key: 'Co-authored-by', verb: 'co-authored' },
  reported: { key: 'Reported-by', verb: 'reported' },
  suggested: { key: 'Suggested-by', verb: 'suggested' },
};
const ROLE_BY_KEY = new Map(Object.entries(ROLES).map(([role, { key }]) => [key.toLowerCase(), role]));
const NOREPLY = /^(?:\d+\+)?([a-z\d](?:[a-z\d-]*[a-z\d])?)@users\.noreply\.github\.com$/i;
// Closing keywords GitHub understands, so a credit points at the issue the commit resolves.
const ISSUE_REF = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;
// A credit line: "Reported-by: Name <address>", alone on its line.
const CREDIT_LINE = /^([A-Za-z-]+):[ \t]*(.*?)[ \t]*<([^<>\s]+)>[ \t]*$/gm;
// The issue forms' opt-out checkbox, as GitHub writes it into the issue body when ticked.
const OPT_OUT = /^\s*-\s*\[x\]\s*Do not name me\b/im;

const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();

export function trailerLine(role, { id, login, name }) {
  if (!ROLES[role]) throw new Error(`--as must be one of ${Object.keys(ROLES).join(', ')}, not "${role}"`);
  if (!Number.isInteger(id) || !NOREPLY.test(`${login}@users.noreply.github.com`)) throw new Error(`Not a GitHub user: ${login}`);
  // A trailer is one line, and its address sits between the last < and >; control and bidi characters would let a
  // name break the line or display as something else.
  const display = (name ?? '').replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').replace(/\s+/g, ' ').trim() || login;
  return `${ROLES[role].key}: ${display} <${id}+${login}@users.noreply.github.com>`;
}

/**
 * Read credits from `git log --format=%H%x1f%B%x1e` output. Every line that is a credit trailer counts, not only
 * the ones Git would parse as the final trailer block, so a `Fixes #N` beside them or a squash merge that strands
 * them mid-message loses nobody. Only GitHub no-reply addresses count, since they name an account to thank; other
 * lines (a maintainer's agent, a real address) are skipped.
 */
export function parseCredits(log) {
  const credits = [];
  for (const record of log.split('\x1e')) {
    const [commit, body = ''] = record.replace(/^\s+/, '').split('\x1f');
    if (!commit) continue;
    const issues = [...new Set([...body.matchAll(ISSUE_REF)].map(match => Number(match[1])))];
    for (const [, key, , address] of body.matchAll(CREDIT_LINE)) {
      const role = ROLE_BY_KEY.get(key.toLowerCase());
      const login = NOREPLY.exec(address)?.[1];
      if (role && login) credits.push({ login, role, commit, issues });
    }
  }
  return credits;
}

/** Markdown Thanks section, one line per person in order of first credit; '' when nobody is credited. */
export function thanksSection(credits, { exclude = [] } = {}) {
  const skip = new Set(exclude.map(login => login.toLowerCase()));
  const people = new Map();
  for (const { login, role, commit, issues } of credits) {
    const id = login.toLowerCase();
    if (skip.has(id) || id.endsWith('[bot]')) continue;
    if (!people.has(id)) people.set(id, { login, roles: new Map() });
    const refs = people.get(id).roles.get(role) ?? new Set();
    for (const ref of issues.length ? issues.map(n => `#${n}`) : [commit.slice(0, 7)]) refs.add(ref);
    people.get(id).roles.set(role, refs);
  }
  if (!people.size) return '';
  const order = Object.keys(ROLES);
  const lines = [...people.values()].map(({ login, roles }) => {
    const parts = [...roles].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).map(([role, refs]) => `${ROLES[role].verb} ${[...refs].join(', ')}`);
    return `- @${login}: ${parts.join('; ')}`;
  });
  return `## Thanks\n\n${lines.join('\n')}`;
}

/** Credits in a commit range, oldest first. */
export function gitCredits(range, { cwd = ROOT } = {}) {
  return parseCredits(run('git', ['log', '--reverse', '--no-merges', '--format=%H%x1f%B%x1e', range], { cwd }));
}

/** Logins with write access: the maintainers, whom the Thanks section leaves out. */
export function maintainers() {
  try {
    return run('gh', ['api', '--paginate', `repos/${REPO}/collaborators`, '--jq', '.[] | select(.permissions.push) | .login']).split('\n').filter(Boolean);
  } catch (error) {
    console.error(`Warning: could not list maintainers, so the Thanks section may name them (${error.message.split('\n')[0]})`);
    return [];
  }
}

export function thanksFor(range, options) {
  return thanksSection(gitCredits(range, options), { exclude: maintainers() });
}

function githubUser(login) {
  const user = JSON.parse(run('gh', ['api', `users/${login}`]));
  if (user.type !== 'User') throw new Error(`${user.login} is a ${user.type}, not a person`);
  return { id: user.id, login: user.login, name: user.name };
}

function readIssue(number) {
  const issue = JSON.parse(run('gh', ['api', `repos/${REPO}/issues/${number}`]));
  return { author: issue.user.login, optedOut: OPT_OUT.test(issue.body ?? '') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage = 'Usage: npm run credit -- trailer <issue> [--as reported|suggested|co-author] [--user <login>], or npm run credit -- thanks <range>';
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { as: { type: 'string', default: 'reported' }, user: { type: 'string' } },
    });
    const [command, target] = positionals;
    if (positionals.length !== 2) throw new Error(usage);
    if (command === 'trailer') {
      if (!/^\d+$/.test(target.replace(/^#/, ''))) throw new Error(`Expected an issue number, not "${target}"`);
      if (!ROLES[values.as]) throw new Error(`--as must be one of ${Object.keys(ROLES).join(', ')}, not "${values.as}"`);
      const issue = readIssue(target.replace(/^#/, ''));
      const user = githubUser(values.user ?? issue.author);
      if (issue.optedOut && user.login.toLowerCase() === issue.author.toLowerCase()) {
        throw new Error(`${issue.author} asked not to be named in issue #${target.replace(/^#/, '')}; leave the trailer out`);
      }
      console.log(trailerLine(values.as, user));
    } else if (command === 'thanks') {
      console.log(thanksFor(target) || 'Nobody is credited in this range.');
    } else throw new Error(usage);
  } catch (error) {
    console.error(`${error.message}${error.stderr ? `\n${String(error.stderr).trim()}` : ''}`);
    process.exitCode = 1;
  }
}
