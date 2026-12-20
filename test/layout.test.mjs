import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildJourney, defineJourney, layoutJourney, validateJourney } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_ASSETS = path.join(ROOT, 'site/assets');
const WALKTHROUGH_ASSETS = path.join(ROOT, 'skills/ui-journey-review/assets/examples/viewer-walkthrough/assets');

describe('layoutJourney & defineJourney auto-layout engine', () => {
  test('hydrates PNG dimensions & SHA-256 and produces valid non-overlapping layout', async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), 'ujr-layout-src-'));
    try {
      const assetsDir = path.join(work, 'assets');
      await mkdir(assetsDir, { recursive: true });
      for (const name of ['ios-welcome-light.webp', 'ios-welcome-dark.webp', 'ios-auth-error-light.webp', 'ios-auth-error-dark.webp']) {
        await copyFile(path.join(SITE_ASSETS, name), path.join(assetsDir, name));
      }
      for (const name of ['outline-light.png', 'outline-dark.png', 'zoom-light.png', 'zoom-dark.png']) {
        await copyFile(path.join(WALKTHROUGH_ASSETS, name), path.join(assetsDir, name));
      }

      const spec = defineJourney({
        id: 'auto-layout-demo',
        title: 'Auto Layout Demo',
        subtitle: 'Mixed mobile + desktop with 2 branches',
        screens: {
          login: {
            title: 'Login',
            platform: 'mobile',
            variants: {
              light: { src: 'assets/ios-welcome-light.webp' },
              dark: { src: 'assets/ios-welcome-dark.webp' },
            },
          },
          authError: {
            title: 'Auth error',
            platform: 'mobile',
            variants: {
              light: { src: 'assets/ios-auth-error-light.webp' },
              dark: { src: 'assets/ios-auth-error-dark.webp' },
            },
          },
          overview: {
            title: 'Desktop overview',
            platform: 'desktop-web',
            variants: {
              light: { src: 'assets/outline-light.png' },
              dark: { src: 'assets/outline-dark.png' },
            },
          },
          detail: {
            title: 'Desktop zoom',
            platform: 'desktop-web',
            variants: {
              light: { src: 'assets/zoom-light.png' },
              dark: { src: 'assets/zoom-dark.png' },
            },
          },
        },
        nodes: [
          { id: 'start', kind: 'text', title: 'Start', state: 'Entry point', nextLabel: 'Open app' },
          { id: 'ios-welcome', kind: 'screen', screen: 'login', title: 'Sign in', state: 'iOS entry', nextLabel: 'Open desktop' },
          { id: 'web-overview', kind: 'screen', screen: 'overview', title: 'Overview', state: 'Desktop view' },
        ],
        branches: [
          {
            id: 'ios-auth',
            from: 'ios-welcome',
            title: 'Auth branch',
            action: 'Explore auth states',
            nodes: [
              { id: 'ios-auth-err', kind: 'screen', screen: 'authError', title: 'Sign-in error', state: 'Callback toast' },
            ],
          },
          {
            id: 'web-detail',
            from: 'web-overview',
            title: 'Detail branch',
            action: 'Explore detail',
            nodes: [
              { id: 'web-zoom', kind: 'screen', screen: 'detail', title: 'Zoom view', state: 'Enlarged state' },
            ],
          },
        ],
      });

      const built = await layoutJourney(spec, {
        baseDir: work,
        defaultProvenance: {
          sourceRevision: 'test-rev',
          device: 'Test runner',
          runtime: 'Node test',
          locale: 'en',
          captureDate: '2026-12-13T16:00:00Z',
          fixture: false,
        },
      });

      // Hydrated dimensions & checksums
      assert.equal(built.screens.login.variants.light.width, 804);
      assert.equal(built.screens.login.variants.light.height, 1748);
      assert.equal(built.screens.login.variants.light.sha256.length, 64);
      assert.ok(built.screens.overview.variants.dark.width > built.screens.overview.variants.dark.height);

      // Non-overlapping branch bounds
      const [b1, b2] = built.branches;
      assert.ok(b1.bounds.x + b1.bounds.width < b2.bounds.x, 'adjacent branches never overlap horizontally');
      assert.ok(built.graph.height < b1.bounds.y, 'collapsed initial canvas height excludes collapsed branch boxes');

      // Passes strict validator AND full static build
      const files = await validateJourney(built, { baseDir: work, checkFiles: true });
      assert.equal(files.size, 8);

      const outDir = path.join(work, 'out');
      const result = await buildJourney({ input: built, baseDir: work, output: outDir });
      assert.equal(result.screenshots, 8);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  test('routes horizontal sibling nodes inside branches cleanly and chains/strips nextLabel', async () => {
    const built = await layoutJourney({
      id: 'branch-siblings',
      title: 'Branch siblings',
      defaultProvenance: {
        sourceRevision: 'rev1',
        device: 'Desktop',
        runtime: 'Chrome',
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
        zoom: {
          title: 'Zoom',
          variants: {
            light: { src: 'assets/zoom-light.png' },
            dark: { src: 'assets/zoom-dark.png' },
          },
        },
      },
      nodes: [{ id: 'overview', kind: 'screen', screen: 'overview', title: 'Overview' }],
      branches: [
        {
          id: 'auto-chain',
          from: 'overview',
          title: 'Auto chain',
          action: 'Inspect chain',
          nodes: [
            { id: 'b1', kind: 'screen', screen: 'zoom', title: 'B1', nextLabel: 'Retry' },
            { id: 'b2', kind: 'screen', screen: 'overview', title: 'B2' },
          ],
        },
      ],
    }, { baseDir: path.dirname(WALKTHROUGH_ASSETS) });

    await validateJourney(built, { baseDir: path.dirname(WALKTHROUGH_ASSETS), checkFiles: true });
    const branch = built.branches[0];
    assert.equal('nextLabel' in branch.nodes[0], false);
    assert.equal(branch.edges.length, 2);
    const [entry, chain] = branch.edges;
    assert.equal(entry.points.at(-1)[1], branch.bounds.y);
    assert.equal(chain.from, 'b1');
    assert.equal(chain.to, 'b2');
    assert.equal(chain.label, 'Retry');
    assert.equal(chain.points.length, 2);
    assert.equal(chain.points[0][0], branch.nodes[0].x + branch.nodes[0].width);
    assert.equal(chain.points[1][0], branch.nodes[1].x);
    assert.equal(chain.points[0][1], chain.points[1][1]);
  });

  test('separates multi-branch trigger rows, distinct origin bus lanes, long horizontal labels, and wrapped branch gutters', async () => {
    const walkthroughDir = path.dirname(WALKTHROUGH_ASSETS);
    const built = await layoutJourney({
      id: 'multi-branch-node',
      title: 'Multi Branch Node Regression',
      defaultProvenance: {
        sourceRevision: 'rev1',
        device: 'Chrome 1440x960',
        runtime: 'Chrome',
        locale: 'en',
        captureDate: '2026-12-16T00:00:00Z',
        fixture: true,
      },
      screens: {
        overview: {
          title: 'Overview',
          variants: { light: { src: 'assets/outline-light.png' }, dark: { src: 'assets/outline-dark.png' } },
        },
        zoom: {
          title: 'Zoom',
          variants: { light: { src: 'assets/zoom-light.png' }, dark: { src: 'assets/zoom-dark.png' } },
        },
      },
      nodes: [
        {
          id: 's1',
          kind: 'screen',
          screen: 'overview',
          title: 'Landing / (Open mode)',
          state: 'Start for free → /login',
          nextLabel: 'Unregistered user creates workspace',
        },
        {
          id: 's2',
          kind: 'screen',
          screen: 'zoom',
          title: 'Sign up',
          nextLabel: 'Signed in without permission',
        },
        { id: 's3', kind: 'text', title: 'Done', state: 'Downstream' },
      ],
      branches: [
        {
          id: 'b1',
          from: 's1',
          title: 'Invite-required & Waitlist',
          action: 'If registrationAccess = invite_required',
          nodes: [
            {
              id: 'b1a',
              kind: 'screen',
              screen: 'zoom',
              title: 'Waitlist intake form with extended validation headline',
              state: 'Multi-line email and invite code requirements for workspace access',
              nextLabel: 'Invalid email',
            },
            { id: 'b1b', kind: 'screen', screen: 'overview', title: 'Validation', nextLabel: 'Valid submit → POST /waitlist' },
            { id: 'b1c', kind: 'screen', screen: 'zoom', title: 'Joined', state: 'Rank + referrals', nextLabel: 'Check Pricing' },
            { id: 'b1d', kind: 'screen', screen: 'overview', title: 'Pricing', state: 'CTA switches' },
          ],
        },
        {
          id: 'b2',
          from: 's1',
          title: 'Referral Link',
          action: 'Open /invite/referral#<token>',
          nodes: [{ id: 'b2a', kind: 'screen', screen: 'overview', title: 'Referral preview' }],
        },
        {
          id: 'b3',
          from: 's1',
          title: 'Shared Links',
          action: 'Arrive via /share/channel or /share/file',
          nodes: [{ id: 'b3a', kind: 'screen', screen: 'zoom', title: 'Shared preview' }],
        },
        {
          id: 'b4',
          from: 's1',
          title: 'Protected Site Gate',
          action: 'Arrive via /site-access',
          nodes: [{ id: 'b4a', kind: 'screen', screen: 'overview', title: 'Sign in required' }],
        },
        {
          id: 'b5',
          from: 's2',
          title: 'Verification Outcomes',
          action: 'Other verification outcomes',
          nodes: [{ id: 'b5a', kind: 'screen', screen: 'zoom', title: 'Expired link' }],
        },
      ],
    }, { baseDir: walkthroughDir });

    await validateJourney(built, { baseDir: walkthroughDir, checkFiles: true });
    const [s1, s2, s3] = built.graph.nodes;
    assert.ok(s2.x - (s1.x + s1.width) > 180, 'widens spine gap for long nextLabel');
    assert.ok(s3.x - (s2.x + s2.width) > 180, 'widens second spine gap for long nextLabel');

    const [b1, b2, , , b5] = built.branches;
    assert.ok(built.graph.height < b1.bounds.y, 'collapsed height stays above branches');
    assert.ok(b1.bounds.y > s1.y + 520, 'branch top clears multi-row trigger pills');
    assert.ok(b1.edges[0].points[0][1] > s1.y + 500, 'entry arrow starts below multi-row trigger pills');
    assert.notEqual(b2.edges[0].points[1][1], b5.edges[0].points[1][1], 'distinct spine origins use distinct horizontal lanes');

    const [b1a, b1b, b1c, b1d] = b1.nodes;
    assert.ok(b1c.x - (b1b.x + b1b.width) > 160, 'widens branch col gap for long nextLabel');

    const wrapEdge = b1.edges.find(e => e.from === 'b1c' && e.to === 'b1d');
    const approxImageH = Math.round(440 * (760 / 1200));
    assert.ok(wrapEdge.labelAt[1] > b1a.y + approxImageH + 80 + 20, 'wrapped edge label clears tall row-0 sibling');
    assert.ok(wrapEdge.labelAt[1] > b1c.y + approxImageH + 60 + 20, 'wrapped edge label clears row-0 node bottom');
    assert.ok(wrapEdge.labelAt[1] < b1d.y - 20, 'wrapped edge label clears row 1 node top');
    assert.ok(b1.edges[0].points[1][1] < wrapEdge.labelAt[1], 'entry lane stays above branch');

    for (let i = 1; i < built.branches.length; i++) {
      const prev = built.branches[i - 1];
      const nxt = built.branches[i];
      assert.ok(nxt.bounds.x > prev.bounds.x + prev.bounds.width, 'sibling branches never overlap horizontally');
    }
  });

  test('routes explicit row-0/row-1 spine entries, return edges, upward retries, labeled lanes, and narrow 1-col wrap labels', async () => {
    const walkthroughDir = path.dirname(WALKTHROUGH_ASSETS);
    const built = await layoutJourney({
      id: 'explicit-branch-routing',
      title: 'Explicit Branch Routing',
      defaultProvenance: {
        sourceRevision: 'rev1',
        device: 'Chrome 1440x960',
        runtime: 'Chrome',
        locale: 'en',
        captureDate: '2026-12-16T00:00:00Z',
        fixture: true,
      },
      screens: {
        overview: {
          title: 'Overview',
          variants: { light: { src: 'assets/outline-light.png' }, dark: { src: 'assets/outline-dark.png' } },
        },
        mobile: {
          title: 'Mobile',
          platform: 'mobile',
          variants: { light: { src: 'assets/zoom-light.png' }, dark: { src: 'assets/zoom-dark.png' } },
        },
      },
      nodes: [
        { id: 's1', kind: 'screen', screen: 'overview', title: 'Start', nextLabel: 'Primary flow\nsecond line' },
        { id: 's2', kind: 'screen', screen: 'overview', title: 'Next step' },
      ],
      branches: [
        {
          id: 'b1',
          from: 's1',
          title: 'Explicit routes',
          action: 'Open routes',
          cols: 2,
          nodes: [
            { id: 'b1a', kind: 'screen', screen: 'overview', title: 'Long row-0 card wrapping across multiple lines cleanly', state: 'Tall row 0 sibling' },
            { id: 'b1b', kind: 'screen', screen: 'overview', title: 'Sibling' },
            { id: 'b1c', kind: 'screen', screen: 'overview', title: 'Row 1 target' },
          ],
          edges: [
            { from: 's1', to: 'b1b', label: 'Enter row 0\nline two\nline three' },
            { from: 's1', to: 'b1c', label: 'Deep entry row 1' },
            { from: 'b1c', to: 'b1b', label: 'Retry up' },
            { from: 'b1c', to: 's2', label: 'Return to spine' },
          ],
        },
        {
          id: 'b2',
          from: 's2',
          title: 'Mobile col-1',
          action: 'Compact mobile branch trigger',
          cols: 1,
          nodes: [
            { id: 'm1', kind: 'screen', screen: 'mobile', title: 'Step 1', nextLabel: 'Very long explanatory transition label in 1-col mobile flow' },
            { id: 'm2', kind: 'screen', screen: 'mobile', title: 'Step 2' },
          ],
        },
        {
          id: 'b3',
          from: 's2',
          title: 'Labeled second origin',
          action: 'Trigger s2 edge label',
          nodes: [{ id: 'x1', kind: 'screen', screen: 'overview', title: 'Alt' }],
          edges: [
            { from: 's2', to: 'x1', label: 'Lane 1 label' },
            { from: 'x1', to: 's1', label: 'Return\nto main\nspine' },
          ],
        },
      ],
    }, { baseDir: walkthroughDir });

    await validateJourney(built, { baseDir: walkthroughDir, checkFiles: true });
    const [spineEdge] = built.graph.edges;
    assert.ok(spineEdge.labelAt[1] <= spineEdge.points[0][1] - 28, 'multi-line horizontal label lifts above arrow');

    const [b1, b2, b3] = built.branches;
    const row0Edge = b1.edges.find(e => e.from === 's1' && e.to === 'b1b');
    const row1Edge = b1.edges.find(e => e.from === 's1' && e.to === 'b1c');
    const retryEdge = b1.edges.find(e => e.from === 'b1c' && e.to === 'b1b');
    const returnEdge = b1.edges.find(e => e.from === 'b1c' && e.to === 's2');

    assert.equal(row0Edge.points.at(-1)[1], b1.bounds.y, 'spine entry to non-first row-0 node stops at branch header top');
    assert.equal(row0Edge.points[1][1] - row0Edge.points[0][1] >= 60, true, '3-line entry label clears spine node above lane 0');
    assert.equal(row1Edge.points.length, 6, 'spine entry to row-1 node routes around row-0 cards via side gutter');
    assert.ok(retryEdge.labelAt[1] > b1.nodes[0].y + Math.round(440 * (760 / 1200)) + 80, 'upward retry midY clears taller row-0 sibling');
    const [s1, s2] = built.graph.nodes;
    assert.equal(returnEdge.points.length, 6, 'return edge escapes branch via side corridor and top return lane');
    assert.ok(returnEdge.points.at(-1)[1] >= s2.y + 340 + 8, 'return edge clears s2 branch triggers by entry clearance');
    assert.notEqual(returnEdge.points.at(-1)[0], b2.edges[0].points[0][0], 'return stem avoids collinear overlap with outgoing entry stem');
    assert.ok(returnEdge.points[3][1] < b1.bounds.y, 'return horizontal lane stays cleanly above branch header');
    const [b1a, b1b] = b1.nodes;
    const b1aH = Math.round(440 * (760 / 1200)) + 80;
    const b1bH = Math.round(440 * (760 / 1200)) + 60;
    for (let i = 1; i < returnEdge.points.length - 1; i++) {
      const [px, py] = returnEdge.points[i];
      const inB1a = px > b1a.x && px < b1a.x + b1a.width && py > b1a.y && py < b1a.y + b1aH;
      const inB1b = px > b1b.x && px < b1b.x + b1b.width && py > b1b.y && py < b1b.y + b1bH;
      assert.equal(inB1a || inB1b, false, `return vertex (${px},${py}) never passes through row-0 cards`);
    }
    assert.ok(b3.edges[0].points[1][1] - row0Edge.points[1][1] >= 70, 'labeled multi-origin lanes reserve vertical 3-line pill spacing');
    const multiRetEdge = b3.edges.find(e => e.from === 'x1' && e.to === 's1');
    assert.ok(multiRetEdge.labelAt[1] - 31 >= b3.edges[0].points[1][1] + 12, '3-line return label clears lowest entry lane');
    assert.ok(multiRetEdge.labelAt[1] + 31 < b3.bounds.y, '3-line return label clears branch box top');
    assert.ok(b1.bounds.y > s1.y + 300);

    assert.ok(b2.bounds.width > b2.nodes[0].width + 56, '1-col branch bounds widen for wide wrap label');
    assert.ok(b3.bounds.x > b2.bounds.x + b2.bounds.width, 'widened 1-col branch stays clear of next sibling branch');

    const sideAligned = await layoutJourney({
      id: 'side-x-align',
      title: 'Side X Align',
      defaultProvenance: built.screens.overview.variants.light.provenance,
      screens: {
        overview: { title: 'Overview', variants: { light: { src: 'assets/outline-light.png' }, dark: { src: 'assets/outline-dark.png' } } },
      },
      nodes: [
        { id: 'n1', kind: 'screen', screen: 'overview', title: 'S1', nextLabel: 'Yes — Proceed →' },
        { id: 'n2', kind: 'screen', screen: 'overview', title: 'S2' },
      ],
      branches: [{
        id: 'b',
        from: 'n1',
        title: 'Two rows',
        action: 'Open',
        cols: 1,
        nodes: [
          { id: 'r0', kind: 'screen', screen: 'overview', title: 'R0', width: 748 },
          { id: 'r1', kind: 'screen', screen: 'overview', title: 'R1', width: 748 },
        ],
        edges: [
          { from: 'n1', to: 'r0' },
          { from: 'r0', to: 'r1' },
          { from: 'n2', to: 'r1', label: 'Aligned side' },
        ],
      }],
    }, { baseDir: walkthroughDir });
    const [sn1, sn2] = sideAligned.graph.nodes;
    assert.equal(sn2.x - (sn1.x + sn1.width), 158, 'exact fixed-point width calculation yields deterministic 158px gap for "Yes — Proceed →"');
    const [sb] = sideAligned.branches;
    const axSideEdge = sb.edges.find(e => e.from === 'n2' && e.to === 'r1');
    assert.equal(axSideEdge.points.length, 4, 'ax === sideX spine->row1 entry collapses collinear elbow to 4-pt route');
    assert.ok(axSideEdge.points[1][1] > sb.nodes[0].y + 300, '4-pt side-aligned edge drops into row-0/row-1 gutter');

    const vertAligned = await layoutJourney({
      id: 'vert-x-align',
      title: 'Vertical X Align',
      defaultProvenance: built.screens.overview.variants.light.provenance,
      screens: {
        overview: { title: 'Overview', variants: { light: { src: 'assets/outline-light.png' }, dark: { src: 'assets/outline-dark.png' } } },
      },
      nodes: [
        { id: 'v1', kind: 'screen', screen: 'overview', title: 'V1', x: 84 },
      ],
      branches: [
        {
          id: 'vb1',
          from: 'v1',
          title: 'Aligned',
          action: 'Vert',
          nodes: [{ id: 'va', kind: 'screen', screen: 'overview', title: 'VA' }],
          edges: [{ from: 'v1', to: 'va', label: 'Enter VA\nline 2' }],
        },
        {
          id: 'vb2',
          from: 'v1',
          title: 'Sibling',
          action: 'Right',
          nodes: [{ id: 'vb', kind: 'screen', screen: 'overview', title: 'VB' }],
          edges: [{ from: 'v1', to: 'vb', label: 'Enter VB' }],
        },
      ],
    }, { baseDir: walkthroughDir });
    const [vb1, vb2] = vertAligned.branches;
    assert.equal(vb1.edges[0].points.length, 2, 'ax === bx uses 2-pt vertical entry connector');
    assert.ok(vb1.edges[0].labelAt[1] + 22 < vb2.edges[0].points[1][1], '2-pt vertical entry label clears sibling horizontal bus at lane 0');
  });

  test('lays out multi-lane specs with headers, per-lane platforms, branches, cross-lane edges, and Python parity', async () => {
    const walkthroughDir = path.join(ROOT, 'skills/ui-journey-review/assets/examples/viewer-walkthrough');
    const spec = {
      id: 'multi-lane-flow',
      title: 'Multi-Lane Product Journey',
      subtitle: 'Desktop + iOS lanes',
      platform: 'desktop-web',
      defaultProvenance: {
        sourceRevision: 'rev-multi',
        device: 'Chrome 1280x820',
        runtime: 'Chromium',
        locale: 'en',
        captureDate: '2026-12-19T19:30:00+08:00',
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
        zoom: {
          title: 'Zoom',
          variants: {
            light: { src: 'assets/zoom-light.png' },
            dark: { src: 'assets/zoom-dark.png' },
          },
        },
      },
      lanes: [
        {
          id: 'lane1',
          title: 'Lane 1 · Desktop',
          state: 'Onboarding & setup',
          nodes: [
            { id: 'l1-a', kind: 'screen', screen: 'overview', title: 'Step 1', nextLabel: 'Continue' },
            { id: 'l1-b', kind: 'screen', screen: 'zoom', title: 'Step 2' },
          ],
          branches: [
            {
              id: 'l1-auth',
              from: 'l1-a',
              title: 'Sign in',
              action: 'Sign in modal',
              nodes: [{ id: 'l1-auth-1', kind: 'screen', screen: 'zoom', title: 'Device code' }],
            },
          ],
        },
        {
          id: 'lane2',
          title: 'Lane 2 · Mobile',
          state: 'Companion flow',
          platform: 'mobile',
          nodes: [
            { id: 'l2-a', kind: 'screen', screen: 'overview', title: 'Mobile 1', nextLabel: 'Next' },
            { id: 'l2-b', kind: 'screen', screen: 'zoom', title: 'Mobile 2' },
          ],
        },
      ],
      branches: [
        {
          id: 'l2-err',
          from: 'l2-a',
          title: 'Offline error',
          action: 'Offline state',
          nodes: [{ id: 'l2-err-1', kind: 'text', title: 'Offline', state: 'Retry when connected' }],
        },
      ],
      edges: [{ from: 'l1-b', to: 'l2-b', label: 'Syncs to mobile' }],
    };

    const built = await layoutJourney(spec, { baseDir: walkthroughDir, laneGap: 96 });
    const files = await validateJourney(built, { baseDir: walkthroughDir, checkFiles: true });
    assert.equal(files.size, 4);

    const byId = Object.fromEntries(built.graph.nodes.map(n => [n.id, n]));
    assert.equal(byId['l1-a'].x, byId['l2-a'].x, 'lane spines align horizontally after lane headers');
    assert.equal(byId['l1-a'].width, 440);
    assert.equal(byId['l2-a'].width, 200);
    assert.ok(byId['l2-a'].y > byId['l1-a'].y + 200);

    const crossEdge = built.graph.edges.find(e => e.from === 'l1-b' && e.to === 'l2-b');
    assert.ok(crossEdge && crossEdge.points.length >= 2 && Array.isArray(crossEdge.labelAt));

    await assert.rejects(() => validateJourney(spec, { baseDir: walkthroughDir }), /layout/);
    await assert.rejects(() => layoutJourney({ ...spec, nodes: [{ id: 'extra', kind: 'text', title: 'Extra' }] }, { baseDir: walkthroughDir }), /not both/);
  });

  test('routes cross-lane edges clear of every card, with separate tracks, and keeps lane platform, IDs, and gaps honest', async () => {
    const provenance = { sourceRevision: 'r', device: 'd', runtime: 'c', locale: 'en', captureDate: '2026-12-20', fixture: true };
    const variant = name => ({ src: `assets/${name}.png`, width: 1280, height: 820, sha256: 'a'.repeat(64), provenance });
    const screens = { s: { title: 'S', variants: { light: variant('l'), dark: variant('d') } } };
    const lane = (id, count = 3, extra = {}) => ({
      id,
      title: `Lane ${id}`,
      nodes: Array.from({ length: count }, (_, i) => ({ id: `${id}${i + 1}`, kind: 'screen', screen: 's', title: `${id} ${i + 1}` })),
      ...extra,
    });
    const spec = {
      id: 'lanes',
      title: 'Lanes',
      screens,
      lanes: [lane('a'), lane('b', 3, { platform: 'mobile' }), lane('c')],
      edges: [
        { from: 'a1', to: 'c1', label: 'Skips a lane' },
        { from: 'a1', to: 'b2', label: 'First' },
        { from: 'a2', to: 'b1', label: 'Second' },
        { from: 'c3', to: 'a2', label: 'Back up' },
        { from: 'a1', to: 'a2', label: 'A label long enough to widen this column' },
      ],
    };
    const built = await layoutJourney(spec);
    await validateJourney(built);
    const nodes = new Map(built.graph.nodes.map(n => [n.id, n]));
    assert.deepEqual(['a-header', 'a1', 'b1', 'c3'].map(id => nodes.get(id).lane), [0, 0, 1, 2]);
    assert.equal(nodes.get('b1').platform, 'mobile');
    assert.equal(nodes.get('a1').platform, undefined);

    // Screen cards are at least as tall as their image, which is enough to catch a line through a card.
    const imageHeight = n => (n.kind === 'screen' ? n.width * (820 / 1280) : 57);
    const cross = built.graph.edges.filter(e => nodes.get(e.from).lane !== nodes.get(e.to).lane);
    assert.equal(cross.length, 4);
    for (const edge of cross) {
      for (let i = 1; i < edge.points.length; i++) {
        const [[x1, y1], [x2, y2]] = [edge.points[i - 1], edge.points[i]];
        assert.ok(x1 === x2 || y1 === y2, 'segments stay orthogonal');
        for (const n of nodes.values()) {
          const hits = Math.max(x1, x2) > n.x && Math.min(x1, x2) < n.x + n.width && Math.max(y1, y2) > n.y + 1 && Math.min(y1, y2) < n.y + imageHeight(n);
          assert.ok(!hits, `${edge.from}->${edge.to} clears ${n.id}`);
        }
      }
    }
    assert.equal(new Set(cross.map(e => e.labelAt.join())).size, 4, 'labels never share a position');
    const links = built.graph.edges.filter(e => e.from === 'a1' && e.to === 'a2');
    assert.equal(links.length, 1, 'a top-level edge replaces the automatic link');
    assert.equal(links[0].label, 'A label long enough to widen this column');
    assert.ok(nodes.get('a2').x - nodes.get('a1').x - nodes.get('a1').width > 104, 'and its label widens the column');

    const withLane = patch => ({ ...spec, edges: [], lanes: [lane('a'), { ...lane('b'), ...patch }] });
    await assert.rejects(() => layoutJourney(withLane({ platform: 'ios' })), /Lane 2 platform must be desktop-web or mobile/);
    await assert.rejects(() => layoutJourney(withLane({ id: '1-desktop' })), /Lane 2 header needs a CSS-safe node ID/);
    await assert.rejects(() => layoutJourney(withLane({ headerWidth: 0 })), /Lane 2 headerWidth/);
    await assert.rejects(() => layoutJourney(spec, { laneGap: -1 }), /laneGap must be a non-negative number/);
    await assert.rejects(
      () => layoutJourney(withLane({ branches: [{ id: 'x', from: 'b1', title: 'X', action: 'X', nodes: [{ id: 'x1', kind: 'text', title: 'X' }], edges: [{ from: 'x1', to: 'a1' }] }] })),
      /Branch x edge crosses lanes: x1 -> a1/,
    );
    const partial = structuredClone(built);
    delete partial.graph.nodes[0].lane;
    await assert.rejects(() => validateJourney(partial), /lane must be a nonnegative integer on every main node or on none/);

    const py = spawnSync('python3', ['-c', 'import sys, json\nsys.path.insert(0, sys.argv[1])\nfrom layout import layout_journey\nprint(json.dumps(layout_journey(json.load(sys.stdin))))', path.join(ROOT, 'skills/ui-journey-review/scripts')], { input: JSON.stringify(spec), encoding: 'utf8' });
    assert.equal(py.status, 0, py.stderr);
    assert.deepEqual(JSON.parse(py.stdout), JSON.parse(JSON.stringify(built)), 'Python and JavaScript lay lanes out identically');
  });
});
