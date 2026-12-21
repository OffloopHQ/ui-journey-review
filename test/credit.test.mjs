import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { gitCredits, parseCredits, thanksSection, trailerLine } from '../scripts/credit.mjs';

const mia = { id: 1234567, login: 'mia-example', name: 'Mia Example' };

describe('credit', () => {
  test('prints one trailer line with the no-reply address', () => {
    assert.equal(trailerLine('reported', mia), 'Reported-by: Mia Example <1234567+mia-example@users.noreply.github.com>');
    assert.equal(trailerLine('co-author', mia), 'Co-authored-by: Mia Example <1234567+mia-example@users.noreply.github.com>');
    assert.equal(trailerLine('suggested', { ...mia, name: null }), 'Suggested-by: mia-example <1234567+mia-example@users.noreply.github.com>');
    assert.equal(trailerLine('reported', { ...mia, name: 'Mia <evil@example.com>\nSigned-off-by: x' }), 'Reported-by: Mia evil@example.com Signed-off-by: x <1234567+mia-example@users.noreply.github.com>');
    assert.equal(trailerLine('reported', { ...mia, name: 'Mia\u202Eelpmaxe\u0000' }), 'Reported-by: Mia elpmaxe <1234567+mia-example@users.noreply.github.com>');
    assert.throws(() => trailerLine('author', mia), /--as must be one of/);
    assert.throws(() => trailerLine('reported', { ...mia, login: 'a b' }), /Not a GitHub user/);
  });

  test('reads only GitHub accounts from credit trailers, with the issues each commit closes', () => {
    const log = [
      ['aaaaaaa1', 'Fix export\n\nFixes #12, refs #9\nReported-by: Mia Example <1234567+mia-example@users.noreply.github.com>\nCo-Authored-By: Claude <noreply@anthropic.com>\n'],
      ['bbbbbbb2', 'Add lanes\n\nco-authored-by: Kai <kai@users.noreply.github.com>\nSuggested-by: Someone <someone@example.com>\nSee Reported-by: Ann <1+ann@users.noreply.github.com> above\n'],
    ].map(fields => fields.join('\x1f')).join('\x1e\n') + '\x1e';
    assert.deepEqual(parseCredits(log), [
      { login: 'mia-example', role: 'reported', commit: 'aaaaaaa1', issues: [12] },
      { login: 'kai', role: 'co-author', commit: 'bbbbbbb2', issues: [] },
    ]);
  });

  test('thanks each outside person once, in order of first credit', () => {
    const credits = [
      { login: 'mia-example', role: 'reported', commit: 'aaaaaaa1', issues: [12] },
      { login: 'kai', role: 'suggested', commit: 'bbbbbbb2', issues: [] },
      { login: 'Mia-Example', role: 'co-author', commit: 'ccccccc3', issues: [14] },
      { login: 'mia-example', role: 'reported', commit: 'ddddddd4', issues: [12, 15] },
      { login: 'BIAsia', role: 'co-author', commit: 'eeeeeee5', issues: [] },
      { login: 'dependabot[bot]', role: 'co-author', commit: 'fffffff6', issues: [] },
    ];
    assert.equal(
      thanksSection(credits, { exclude: ['biasia'] }),
      '## Thanks\n\n- @mia-example: co-authored #14; reported #12, #15\n- @kai: suggested bbbbbbb',
    );
    assert.equal(thanksSection([], {}), '');
  });

  test('collects credits from a real commit range', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ujr-credit-'));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Maintainer', '-c', 'user.email=m@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
    try {
      git('init', '--quiet');
      git('commit', '--quiet', '--allow-empty', '-m', 'Start');
      git('tag', 'v0.1.0');
      git('commit', '--quiet', '--allow-empty', '-m', `Fix export\n\nFixes #12\n\n${trailerLine('reported', mia)}`);
      git('commit', '--quiet', '--allow-empty', '-m', 'Tidy, mentioning Reported-by: Mia Example <1234567+mia-example@users.noreply.github.com> in the body\n\nMore text');
      // A squash merge leaves each commit's trailers mid-message, where Git no longer parses them as trailers.
      git('commit', '--quiet', '--allow-empty', '-m', `Squashed (#20)\n\n* Fix lanes\n\nCloses #18\n${trailerLine('co-author', { id: 7, login: 'kai', name: 'Kai' })}\n\n* Tidy\n\nMore text`);
      assert.deepEqual(gitCredits('v0.1.0..HEAD', { cwd: dir }).map(({ login, role, issues }) => ({ login, role, issues })), [
        { login: 'mia-example', role: 'reported', issues: [12] },
        { login: 'kai', role: 'co-author', issues: [18] },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
