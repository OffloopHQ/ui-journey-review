// Viewer interaction coverage in a real headless Chrome, with no packages:
// node:test drives the DevTools protocol over Node's built-in WebSocket.
// Run from the repository root: node --test test/test_journey.mjs
// Requires Node 22+ and Chrome or Chromium (set CHROME_PATH if it is not found).
// Without a browser the suite is skipped locally and fails under CI.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const scripts = join(root, 'skills/ui-journey-review/scripts');
const example = join(root, 'skills/ui-journey-review/assets/examples/viewer-walkthrough');
const chromePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map(name =>
    spawnSync('which', [name], {encoding:'utf8'}).stdout?.trim()),
].find(path => path && existsSync(path));
if (!chromePath && process.env.CI) throw new Error('Chrome is required for the viewer tests in CI; set CHROME_PATH');
const skip = chromePath ? false : 'Chrome or Chromium not found; set CHROME_PATH to run viewer tests';

// Instrumentation installed before journey.js runs. The one-second guard for a
// dropped Back is the only timer of that length, so counting its runs proves
// whether popstate, not the guard, released the canvas.
const INSTRUMENT = `
  window.__fallbacks = 0; window.__backs = 0; window.__listeners = 0;
  const schedule = window.setTimeout.bind(window);
  window.setTimeout = (callback, delay, ...rest) =>
    schedule(delay >= 1000 ? () => { window.__fallbacks++; callback(...rest); } : callback, delay, ...rest);
  const back = History.prototype.back;
  History.prototype.back = function () { window.__backs++; if (!window.__dropBack) back.call(this); };
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (...args) { window.__listeners++; return add.apply(this, args); };
`;

let work, server, origin, chrome, cdp;

class Connection {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.next = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
    this.ws.onmessage = ({data}) => {
      const message = JSON.parse(data);
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.next;
    this.ws.send(JSON.stringify({id, method, params, sessionId}));
    return new Promise((resolve, reject) => this.pending.set(id, {resolve, reject}));
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function openPage(path = '/', {width = 900, height = 700, reducedMotion = false} = {}) {
  const {targetId} = await cdp.send('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await cdp.send('Target.attachToTarget', {targetId, flatten:true});
  const send = (method, params) => cdp.send(method, params, sessionId);
  const evaluate = async expression => {
    const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true});
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const waitFor = async (expression, message = expression, timeout = 3000) => {
    const end = Date.now() + timeout;
    while (!(await evaluate(expression))) {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${message}`);
      await sleep(20);
    }
  };
  const center = async selector => evaluate(`(() => {
    const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  })()`);
  const mouse = (type, [x, y], {button = 'left', buttons = type === 'mouseReleased' ? 0 : 1, ...rest} = {}) =>
    send('Input.dispatchMouseEvent', {type, x, y, button, buttons, clickCount:type === 'mouseMoved' ? 0 : 1, ...rest});
  const camera = () => evaluate(`(() => {
    const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.journey-canvas')).transform);
    return {x: m.e, y: m.f, scale: m.a};
  })()`);
  const waitForSettle = async (timeout = 1800) => {
    const end = Date.now() + timeout;
    let prev = await camera();
    let stable = 0;
    while (Date.now() < end) {
      await sleep(25);
      const cur = await camera();
      if (Math.abs(cur.x - prev.x) < 0.05 && Math.abs(cur.y - prev.y) < 0.05 && Math.abs(cur.scale - prev.scale) < 0.0005) {
        if (++stable >= 2) return cur;
      } else stable = 0;
      prev = cur;
    }
    return prev;
  };
  const wheelPan = (point, deltaX, deltaY, modifiers = 0) =>
    mouse('mouseWheel', point, {button:'none', buttons:0, deltaX, deltaY, modifiers});
  const bringIntoView = async selector => {
    const delta = await evaluate(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      const v = document.querySelector('.journey-viewport').getBoundingClientRect();
      return [Math.round((r.left + r.width / 2) - (v.left + v.width / 2)), Math.round((r.top + r.height / 2) - (v.top + v.height / 2))];
    })()`);
    const vpCenter = await center('.journey-viewport');
    if (Math.abs(delta[0]) > 2 || Math.abs(delta[1]) > 2) await wheelPan(vpCenter, delta[0], delta[1]);
  };
  const page = {
    send, evaluate, waitFor, center, mouse, camera, waitForSettle, wheelPan, bringIntoView,
    // A precise mouse drag: press, cross the 4px threshold, move to target, pause briefly so release does not trigger flick inertia, then release.
    async drag(from, [dx, dy], options = {}) {
      const to = [from[0] + dx, from[1] + dy];
      await mouse('mousePressed', from, options);
      await mouse('mouseMoved', [from[0] + Math.sign(dx) * 6, from[1] + Math.sign(dy) * 6], options);
      await mouse('mouseMoved', to, options);
      await sleep(100);
      await mouse('mouseReleased', to, {button:options.button || 'left', buttons:0});
    },
    // A realistic timed flick gesture that builds release velocity.
    async flick(from, [dx, dy], steps = 5, stepMs = 14) {
      await mouse('mousePressed', from);
      for (let i = 1; i <= steps; i++) {
        await sleep(stepMs);
        await mouse('mouseMoved', [from[0] + (dx * i) / steps, from[1] + (dy * i) / steps]);
      }
      await mouse('mouseReleased', [from[0] + dx, from[1] + dy], {buttons:0});
    },
    async click(point) { await mouse('mousePressed', point); await mouse('mouseReleased', point, {buttons:0}); },
    async key(key, code = key, keyCode = 0, {modifiers = 0} = {}) {
      const text = key === 'Enter' ? '\r' : undefined;
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {type, key, code, windowsVirtualKeyCode:keyCode, modifiers, ...(type === 'keyDown' && text ? {text} : {})});
    },
    pinch: (point, deltaY = -100) => mouse('mouseWheel', point, {button:'none', buttons:0, deltaX:0, deltaY, modifiers:2}),
    search: () => evaluate('location.search'),
    dialogOpen: () => evaluate(`document.querySelector('dialog').open`),
    zoom: () => evaluate(`document.querySelector('.zoom-value').textContent`),
    async load(url) {
      await send('Page.navigate', {url:origin + url});
      await waitFor(`document.readyState === 'complete' && !!document.querySelector('.screen-button img') && [...document.images].every(image => image.complete)`, 'the journey to load');
    },
    close: () => cdp.send('Target.closeTarget', {targetId}),
  };
  await send('Page.enable');
  // Keep the suite completely offline and deterministic.
  await send('Network.enable');
  await send('Network.setBlockedURLs', {urlPatterns:[{urlPattern:'https://*', block:true}]})
    .catch(() => send('Network.setBlockedURLs', {urls:['https://*']}));
  await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor:1, mobile:false});
  if (reducedMotion) {
    await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion', value:'reduce'}]});
  }
  await send('Page.addScriptToEvaluateOnNewDocument', {source:INSTRUMENT});
  await page.load(path);
  return page;
}

// Each test gets a fresh tab at a canvas large enough to explore at 100%.
async function withPage(path, options, run) {
  if (typeof options === 'function') [options, run] = [{}, options];
  const page = await openPage(path, options);
  try { await run(page); } finally { await page.close(); }
}
async function atFullSize(page) {
  await page.evaluate(`document.querySelector('.journey-viewport').focus()`);
  await page.key('1', 'Digit1', 49);
  await page.waitForSettle();
  assert.equal(await page.zoom(), '100%');
}

before(async () => {
  if (skip) return;
  work = mkdtempSync(join(tmpdir(), 'journey-viewer-'));
  const source = join(work, 'source');
  cpSync(example, source, {recursive:true});
  const journey = JSON.parse(readFileSync(join(source, 'journey.json'), 'utf8'));
  journey.graph.width = 1600; journey.graph.height = 1400;
  journey.install = 'npx skills add OffloopHQ/ui-journey-review';
  journey.repo = 'https://github.com/OffloopHQ/ui-journey-review';
  // One capture declared mobile, to cover both card shapes.
  journey.screens.zoom.platform = 'mobile';
  writeFileSync(join(source, 'journey.json'), JSON.stringify(journey));
  const site = join(work, 'site');
  const built = spawnSync('python3', [join(scripts, 'build.py'), join(source, 'journey.json'), '--output', site], {encoding:'utf8'});
  assert.equal(built.status, 0, built.stderr);

  const multiSrc = join(work, 'multi-src');
  cpSync(example, multiSrc, {recursive:true});
  const multiSpec = {
    id: 'multi-branch-chrome',
    title: 'Multi-branch Chrome Regression',
    defaultProvenance: {
      sourceRevision: 'rev1', device: 'Chrome 1280x820', runtime: 'Chrome',
      locale: 'en', captureDate: '2026-12-16T00:00:00Z', fixture: true,
    },
    screens: {
      overview: { title: 'Overview', variants: { light: { src: 'assets/outline-light.png' }, dark: { src: 'assets/outline-dark.png' } } },
      zoom: { title: 'Zoom', variants: { light: { src: 'assets/zoom-light.png' }, dark: { src: 'assets/zoom-dark.png' } } },
      mobile: { title: 'Mobile', platform: 'mobile', variants: { light: { src: 'assets/zoom-light.png' }, dark: { src: 'assets/zoom-dark.png' } } },
    },
    nodes: [
      { id: 's1', kind: 'screen', screen: 'overview', title: 'Landing / (Open mode)', state: 'Start for free → /login', nextLabel: 'Unregistered user creates workspace' },
      { id: 's2', kind: 'screen', screen: 'zoom', title: 'Sign up', nextLabel: 'Signed in\nwithout permission' },
      { id: 's3', kind: 'text', title: 'Continues', state: 'Downstream step' },
    ],
    branches: [
      {
        id: 'b1', from: 's1', title: 'Invite-required & Waitlist', action: 'If registrationAccess = invite_required',
        nodes: [
          { id: 'b1a', kind: 'screen', screen: 'zoom', title: 'Waitlist form', nextLabel: 'Invalid email' },
          { id: 'b1b', kind: 'screen', screen: 'overview', title: 'Validation error', nextLabel: 'Valid submit → POST /waitlist' },
          { id: 'b1c', kind: 'screen', screen: 'zoom', title: 'Joined', state: 'Rank + referrals', nextLabel: 'Check Pricing' },
          { id: 'b1d', kind: 'screen', screen: 'overview', title: 'Pricing (Invite-required)', state: 'Switch CTA' },
        ],
        edges: [
          { from: 's1', to: 'b1a' },
          { from: 'b1a', to: 'b1b', label: 'Invalid email' },
          { from: 'b1b', to: 'b1c', label: 'Valid submit → POST /waitlist' },
          { from: 'b1c', to: 'b1d', label: 'Check Pricing' },
          { from: 's1', to: 'b1d', label: 'Deep entry row 1' },
        ],
      },
      { id: 'b2', from: 's1', title: 'Waitlist Referral Link', action: 'Open /invite/referral#<token>', nodes: [{ id: 'b2a', kind: 'screen', screen: 'overview', title: 'Referral preview' }] },
      { id: 'b3', from: 's1', title: 'Shared Channel & File Entry', action: 'Arrive via /share/channel or /share/file', nodes: [{ id: 'b3a', kind: 'screen', screen: 'zoom', title: 'Shared preview' }] },
      { id: 'b4', from: 's1', title: 'Protected Published Site Gate', action: 'Arrive via /site-access', nodes: [{ id: 'b4a', kind: 'screen', screen: 'overview', title: 'Sign in required' }] },
      {
        id: 'b5', from: 's2', title: 'Verification Outcomes', action: 'Other verification outcomes',
        nodes: [{ id: 'b5a', kind: 'screen', screen: 'zoom', title: 'Expired link' }],
        edges: [
          { from: 's2', to: 'b5a', label: 'Lane 1\nmulti-line' },
          { from: 'b5a', to: 's2', label: 'Return\nto main\nspine' },
        ],
      },
      {
        id: 'b6', from: 's2', title: 'Compact 1-col Mobile', action: 'Inspect 1-col mobile branch', cols: 1,
        nodes: [
          { id: 'b6a', kind: 'screen', screen: 'mobile', title: 'Mobile step 1', nextLabel: 'Long wide centered transition label across mobile branch' },
          { id: 'b6b', kind: 'screen', screen: 'mobile', title: 'Mobile step 2' },
        ],
      },
    ],
  };
  writeFileSync(join(multiSrc, 'spec.json'), JSON.stringify(multiSpec));
  const multiSite = join(work, 'multi-site');
  const multiBuilt = spawnSync('python3', [join(scripts, 'layout.py'), join(multiSrc, 'spec.json'), '--output', join(multiSrc, 'journey.json'), '--build', multiSite], {encoding:'utf8'});
  assert.equal(multiBuilt.status, 0, multiBuilt.stderr);

  const legacySrc = join(work, 'legacy-src');
  cpSync(multiSrc, legacySrc, {recursive:true});
  const legacyJourney = JSON.parse(readFileSync(join(legacySrc, 'journey.json'), 'utf8'));
  // Simulate pre-fix layout.py coordinates: multi-origin branches overlapping triggers, plus a branch->spine return edge and an above-spine custom bus.
  const spineDeltaY = 164;
  for (const n of legacyJourney.graph.nodes) n.y += spineDeltaY;
  for (const e of legacyJourney.graph.edges) {
    for (const p of e.points) p[1] += spineDeltaY;
    if (e.labelAt) e.labelAt[1] += spineDeltaY;
  }
  legacyJourney.graph.height += spineDeltaY;
  const b1 = legacyJourney.branches[0];
  const b5 = legacyJourney.branches[4];
  const s1Node = legacyJourney.graph.nodes[0];
  const s2Node = legacyJourney.graph.nodes[1];
  const s3Node = legacyJourney.graph.nodes[2];
  const forcedOverlapY = s1Node.y + 390;
  const shift1 = forcedOverlapY - b1.bounds.y;
  const shift5 = forcedOverlapY - b5.bounds.y;
  const shiftBranch = (branch, dy, fromNode, midY) => {
    branch.bounds.y += dy;
    for (const n of branch.nodes) n.y += dy;
    const entryX = fromNode.x + Math.round(fromNode.width / 2);
    const dstNode = branch.nodes[0];
    const dstX = dstNode.x + Math.round(dstNode.width / 2);
    branch.edges[0].points = [[entryX, fromNode.y + 340], [entryX, midY], [dstX, midY], [dstX, branch.bounds.y]];
    for (const e of branch.edges.slice(1)) {
      for (const p of e.points) p[1] += dy;
      if (e.labelAt) e.labelAt[1] += dy;
    }
  };
  shiftBranch(b1, shift1, s1Node, forcedOverlapY - 34);
  b1.edges[0].label = 'Legacy lane 0';
  b1.edges[0].labelAt = [Math.round((s1Node.x + 220 + b1.nodes[0].x + 220) / 2), forcedOverlapY - 54];
  b1.edges.push({
    from: b1.nodes[3].id,
    to: b1.nodes[1].id,
    points: [
      [b1.nodes[3].x + 220, b1.nodes[3].y],
      [b1.nodes[3].x + 220, Math.round((b1.nodes[0].y + 380 + b1.nodes[3].y) / 2)],
      [b1.nodes[1].x + 220, Math.round((b1.nodes[0].y + 380 + b1.nodes[3].y) / 2)],
      [b1.nodes[1].x + 220, b1.nodes[1].y + 360],
    ],
    label: 'Retry up',
    labelAt: [Math.round((b1.nodes[3].x + b1.nodes[1].x) / 2 + 220), Math.round((b1.nodes[0].y + 380 + b1.nodes[3].y) / 2)],
  });
  const row1EntryGutterY = Math.round((b1.nodes[0].y + 380 + b1.nodes[3].y) / 2);
  b1.edges[4] = {
    from: s1Node.id,
    to: b1.nodes[3].id,
    points: [
      [s1Node.x + 220, s1Node.y + 340],
      [s1Node.x + 220, forcedOverlapY - 34],
      [b1.bounds.x - 14, forcedOverlapY - 34],
      [b1.bounds.x - 14, row1EntryGutterY],
      [b1.nodes[3].x + 220, row1EntryGutterY],
      [b1.nodes[3].x + 220, b1.nodes[3].y],
    ],
    label: 'Deep entry row 1',
    labelAt: [Math.round((b1.bounds.x - 14 + b1.nodes[3].x + 220) / 2), row1EntryGutterY - 20],
  };
  b1.edges.push({
    from: b1.nodes[0].id,
    to: b1.nodes[3].id,
    points: [
      [b1.nodes[0].x + 220, b1.nodes[0].y + 380],
      [b1.nodes[3].x + 220, b1.nodes[3].y],
    ],
    label: 'Vert skip',
    labelAt: [b1.nodes[0].x + 220, row1EntryGutterY],
  });
  b1.edges.push({
    from: s2Node.id,
    to: b1.nodes[3].id,
    points: [
      [b1.bounds.x + b1.bounds.width + 14, s2Node.y + 340],
      [b1.bounds.x + b1.bounds.width + 14, row1EntryGutterY],
      [b1.nodes[3].x + 220, row1EntryGutterY],
      [b1.nodes[3].x + 220, b1.nodes[3].y],
    ],
    label: 'Side align row 1',
    labelAt: [Math.round((b1.bounds.x + b1.bounds.width + 14 + b1.nodes[3].x + 220) / 2), row1EntryGutterY - 20],
  });
  b1.edges.push({
    from: b1.nodes[3].id,
    to: s1Node.id,
    points: [
      [b1.nodes[3].x + 220, b1.nodes[3].y],
      [b1.nodes[3].x + 220, row1EntryGutterY],
      [b1.bounds.x - 14, row1EntryGutterY],
      [b1.bounds.x - 14, forcedOverlapY - 20],
      [s1Node.x + 220 - 18, forcedOverlapY - 20],
      [s1Node.x + 220 - 18, s1Node.y + 340],
    ],
    label: 'Return escape',
    labelAt: [Math.round((b1.nodes[3].x + 220 + b1.bounds.x - 14) / 2), row1EntryGutterY],
  });
  b1.edges.push({
    from: s1Node.id,
    to: b1.nodes[1].id,
    points: [
      [s1Node.x + 220, s1Node.y + 340],
      [s1Node.x + 220, forcedOverlapY - 46],
      [b1.nodes[1].x + 220, forcedOverlapY - 46],
      [b1.nodes[1].x + 220, b1.bounds.y],
    ],
    label: 'Cross s2 span',
    labelAt: [s2Node.x + 220, forcedOverlapY - 66],
  });
  shiftBranch(b5, shift5, s2Node, forcedOverlapY - 46);
  b5.edges[0].labelAt = [Math.round((s2Node.x + 220 + b5.nodes[0].x + 220) / 2), forcedOverlapY - 46 - 29];
  b5.edges[1] = {
    from: b5.nodes[0].id,
    to: s2Node.id,
    points: [
      [b5.nodes[0].x + 220, b5.nodes[0].y],
      [b5.nodes[0].x + 220, b5.bounds.y + 52],
      [b5.bounds.x - 14, b5.bounds.y + 52],
      [b5.bounds.x - 14, forcedOverlapY - 26],
      [s2Node.x + 220 + 18, forcedOverlapY - 26],
      [s2Node.x + 220 + 18, s2Node.y + 340],
    ],
    label: 'Return\nto main\nspine',
    labelAt: [Math.round((b5.bounds.x - 14 + s2Node.x + 220 + 18) / 2), forcedOverlapY - 26],
  };
  const vertB2 = legacyJourney.branches[1];
  vertB2.bounds.x = s1Node.x - 28;
  vertB2.bounds.y = forcedOverlapY;
  vertB2.nodes[0].x = s1Node.x;
  vertB2.nodes[0].y = forcedOverlapY + 64;
  vertB2.edges[0] = {
    from: s1Node.id,
    to: vertB2.nodes[0].id,
    points: [[s1Node.x + 220, s1Node.y + 340], [s1Node.x + 220, forcedOverlapY]],
    label: 'Vert compact',
    labelAt: [s1Node.x + 220, forcedOverlapY - 24],
  };
  const aboveB6 = {
    id: 'b_above',
    from: s2Node.id,
    title: 'Above Spine Branch',
    action: 'Open above branch',
    bounds: { x: s2Node.x - 28, y: 8, width: 280, height: 152 },
    nodes: [{ id: 'b_above_a', kind: 'text', title: 'Upper note', state: 'Custom upward route', x: s2Node.x, y: 72, width: 220 }],
    edges: [{
      from: s2Node.id,
      to: 'b_above_a',
      points: [[s2Node.x + 220, s2Node.y], [s2Node.x + 220, s2Node.y - 12], [s2Node.x + 110, s2Node.y - 12], [s2Node.x + 110, 160]],
    }],
  };
  legacyJourney.branches = [b1, vertB2, b5, aboveB6];
  writeFileSync(join(legacySrc, 'journey.json'), JSON.stringify(legacyJourney));
  const legacySite = join(work, 'legacy-site');
  const legacyBuilt = spawnSync('python3', [join(scripts, 'build.py'), join(legacySrc, 'journey.json'), '--output', legacySite], {encoding:'utf8'});
  assert.equal(legacyBuilt.status, 0, legacyBuilt.stderr);

  const lanesSrc = join(work, 'lanes-src');
  cpSync(example, lanesSrc, {recursive:true});
  const lanesSpec = {
    id: 'multi-lane-runtime',
    title: 'Multi-Lane Runtime Test',
    platform: 'desktop-web',
    defaultProvenance: {
      sourceRevision: 'rev-multi',
      device: 'Chrome 1280x820',
      runtime: 'Chrome',
      locale: 'en',
      captureDate: '2026-12-19T19:30:00+08:00',
      fixture: true,
    },
    screens: {
      overview: { title: 'Overview', variants: { light: { src: 'assets/outline-light.png' }, dark: { src: 'assets/outline-dark.png' } } },
      zoom: { title: 'Zoom', variants: { light: { src: 'assets/zoom-light.png' }, dark: { src: 'assets/zoom-dark.png' } } },
    },
    lanes: [
      {
        id: 'lane1',
        title: 'Lane 1 · Desktop',
        nodes: [
          { id: 'l1-a', kind: 'screen', screen: 'overview', title: 'Desktop 1', nextLabel: 'Continue' },
          { id: 'l1-b', kind: 'screen', screen: 'zoom', title: 'Desktop 2' },
        ],
        branches: [
          {
            id: 'l1-branch',
            from: 'l1-a',
            title: 'Desktop modal',
            action: 'Open modal',
            nodes: [
              { id: 'l1-m1', kind: 'screen', screen: 'zoom', title: 'Modal screen' },
              { id: 'l1-m2', kind: 'screen', screen: 'zoom', title: 'Modal done' },
            ],
          },
        ],
      },
      {
        id: 'lane2',
        title: 'Lane 2 · Mobile',
        platform: 'mobile',
        nodes: [
          { id: 'l2-a', kind: 'screen', screen: 'overview', title: 'Mobile 1', nextLabel: 'Next' },
          { id: 'l2-b', kind: 'screen', screen: 'zoom', title: 'Mobile 2' },
        ],
        branches: [
          {
            id: 'l2-branch',
            from: 'l2-a',
            title: 'Mobile retry',
            action: 'Open retry',
            nodes: [{ id: 'l2-r1', kind: 'screen', screen: 'zoom', title: 'Retry screen' }],
          },
        ],
      },
    ],
    edges: [{ from: 'l1-b', to: 'l2-b', label: 'Handoff' }, { from: 'l2-a', to: 'l1-a' }],
  };
  writeFileSync(join(lanesSrc, 'spec.json'), JSON.stringify(lanesSpec));
  const lanesSite = join(work, 'lanes-site');
  const lanesBuilt = spawnSync('python3', [join(scripts, 'layout.py'), join(lanesSrc, 'spec.json'), '--output', join(lanesSrc, 'journey.json'), '--build', lanesSite], {encoding:'utf8'});
  assert.equal(lanesBuilt.status, 0, lanesBuilt.stderr);

  // The same coordinates without `lane`, as any hand-authored journey: its main graph must never move.
  const fixedJourney = JSON.parse(readFileSync(join(lanesSrc, 'journey.json'), 'utf8'));
  for (const node of fixedJourney.graph.nodes) delete node.lane;
  writeFileSync(join(lanesSrc, 'fixed.json'), JSON.stringify(fixedJourney));
  const fixedSite = join(work, 'fixed-site');
  const fixedBuilt = spawnSync('python3', [join(scripts, 'build.py'), join(lanesSrc, 'fixed.json'), '--output', fixedSite], {encoding:'utf8'});
  assert.equal(fixedBuilt.status, 0, fixedBuilt.stderr);

  const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.json':'application/json', '.woff2':'font/woff2'};
  server = createServer((request, response) => {
    const reqPath = normalize(decodeURIComponent(new URL(request.url, 'http://localhost').pathname)).replace(/^(\.\.[/\\])+/, '');
    let baseDir = site;
    let relPath = reqPath;
    if (reqPath === '/multi' || reqPath.startsWith('/multi/')) {
      baseDir = multiSite;
      relPath = reqPath.slice('/multi'.length) || '/';
    } else if (reqPath === '/legacy-overlap' || reqPath.startsWith('/legacy-overlap/')) {
      baseDir = legacySite;
      relPath = reqPath.slice('/legacy-overlap'.length) || '/';
    } else if (reqPath === '/lanes' || reqPath.startsWith('/lanes/')) {
      baseDir = lanesSite;
      relPath = reqPath.slice('/lanes'.length) || '/';
    } else if (reqPath === '/fixed' || reqPath.startsWith('/fixed/')) {
      baseDir = fixedSite;
      relPath = reqPath.slice('/fixed'.length) || '/';
    }
    const file = join(baseDir, relPath.endsWith('/') ? `${relPath}index.html` : relPath);
    if (!file.startsWith(baseDir) || !existsSync(file)) { response.writeHead(404).end(); return; }
    response.writeHead(200, {'content-type':types[extname(file)] || 'application/octet-stream'}).end(readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(work, 'profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'],
  {stdio:['ignore', 'ignore', 'pipe']});
  const endpoint = await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${log}`)), 30000);
    chrome.stderr.on('data', chunk => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.on('exit', code => reject(new Error(`Chrome exited (${code}):\n${log}`)));
  });
  cdp = new Connection(endpoint);
  await cdp.ready;
});

after(async () => {
  cdp?.ws.close();
  if (chrome && chrome.exitCode === null) {
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    chrome.kill();
    await exited;
  }
  server?.close();
  // Chrome's helper processes can still be writing the profile as it exits.
  try { if (work) rmSync(work, {recursive:true, force:true, maxRetries:10, retryDelay:200}); }
  catch (error) { console.warn(`Could not remove ${work}: ${error.message}`); }
});

describe('journey viewer interactions', {skip}, () => {
  test('uses a zero-scrollbar GPU matrix camera and pans freely even when fitted', () => withPage('/', async page => {
    const arch = await page.evaluate(`(() => {
      const vp = document.querySelector('.journey-viewport');
      const canvas = document.querySelector('.journey-canvas');
      return {
        overflow: getComputedStyle(vp).overflow,
        touchAction: getComputedStyle(vp).touchAction,
        hasStage: !!document.querySelector('.journey-stage'),
        transform: canvas.style.transform,
      };
    })()`);
    assert.equal(arch.overflow, 'hidden');
    assert.equal(arch.touchAction, 'none');
    assert.equal(arch.hasStage, false);
    assert.match(arch.transform, /^matrix\(/);
    // Fit to screen, then drag freely in any direction.
    await page.click(await page.center('.fit-control'));
    await page.waitForSettle();
    const before = await page.camera();
    await page.drag(await page.center('#node-overview img'), [110, 75]);
    const after = await page.camera();
    assert.ok(Math.abs((after.x - before.x) - 110) <= 1, `dx: ${after.x - before.x}`);
    assert.ok(Math.abs((after.y - before.y) - 75) <= 1, `dy: ${after.y - before.y}`);
  }));

  test('pans from a screenshot without enlarging it, then a fresh click enlarges', () => withPage('/', async page => {
    const before = await page.camera();
    assert.equal(await page.evaluate(`document.querySelector('#node-overview img').getAttribute('draggable')`), 'false');
    await page.drag(await page.center('#node-overview img'), [-60, -80]);
    const after = await page.camera();
    assert.ok(Math.abs((after.x - before.x) - (-60)) <= 1);
    assert.ok(Math.abs((after.y - before.y) - (-80)) <= 1);
    assert.equal(await page.dialogOpen(), false);
    // Movement below the threshold is still a click.
    const point = await page.center('#node-overview img');
    await page.mouse('mousePressed', point);
    await page.mouse('mouseMoved', [point[0] + 2, point[1] + 1]);
    await page.mouse('mouseReleased', [point[0] + 2, point[1] + 1], {buttons:0});
    assert.equal(await page.dialogOpen(), true);
  }));

  test('glides with inertial deceleration on a flick and catches mid-flight on press', () => withPage('/', async page => {
    const start = await page.camera();
    await page.flick(await page.center('#node-overview img'), [-120, -60], 5, 14);
    const rightAfterRelease = await page.camera();
    const settled = await page.waitForSettle();
    assert.ok(rightAfterRelease.x < start.x - 100, 'moved during drag');
    assert.ok(settled.x < rightAfterRelease.x - 40, `glided with inertia (${rightAfterRelease.x} -> ${settled.x})`);
    assert.ok(settled.y < rightAfterRelease.y - 20, `glided vertically (${rightAfterRelease.y} -> ${settled.y})`);
    // Catch mid-flight: a pointerdown during inertia halts motion immediately.
    await page.flick([450, 350], [160, 0], 5, 14);
    await sleep(25);
    const beforeCatch = await page.camera();
    await page.mouse('mousePressed', [450, 350]);
    const atCatch = await page.camera();
    await page.mouse('mouseReleased', [450, 350], {buttons:0});
    await sleep(150);
    const afterWait = await page.camera();
    assert.ok(atCatch.x >= beforeCatch.x - 1, 'glide was moving forward before catch');
    assert.ok(Math.abs(afterWait.x - atCatch.x) <= 1, `caught glide dead still (${atCatch.x} -> ${afterWait.x})`);
    assert.equal(await page.dialogOpen(), false, 'catching a glide never opens a screenshot');
  }));

  test('applies rubber-band resistance past soft bounds and springs back on release', () => withPage('/', async page => {
    const from = [200, 300];
    await page.mouse('mousePressed', from);
    await page.mouse('mouseMoved', [210, 300]);
    await page.mouse('mouseMoved', [1800, 300]);
    const stretched = await page.camera();
    assert.ok(stretched.x > 675, `stretched past soft bound (${stretched.x})`);
    assert.ok(stretched.x < 1200, `rubber-band damped raw pull (${stretched.x})`);
    await page.mouse('mouseReleased', [1800, 300], {buttons:0});
    const settled = await page.waitForSettle();
    assert.ok(settled.x < stretched.x - 50, `sprang back from ${stretched.x} to ${settled.x}`);
    assert.ok(Math.abs(settled.x - 675) <= 2, `settled neatly at soft edge (${settled.x})`);
  }));

  test('supports two-finger touch pinch-zoom + pan and 2-to-1 finger handoff', () => withPage('/', async page => {
    const before = await page.camera();
    await page.evaluate(`(() => {
      const vp = document.querySelector('.journey-viewport');
      const fire = (type, id, x, y) => vp.dispatchEvent(new PointerEvent(type, {
        bubbles:true, cancelable:true, pointerId:id, pointerType:'touch', clientX:x, clientY:y, isPrimary:id === 1, buttons:type === 'pointerup' ? 0 : 1,
      }));
      fire('pointerdown', 1, 350, 350);
      fire('pointerdown', 2, 550, 350);
      fire('pointermove', 1, 250, 380);
      fire('pointermove', 2, 650, 380);
    })()`);
    const duringPinch = await page.camera();
    assert.ok(Math.abs(duringPinch.scale - before.scale * 2) < 0.05, `pinch doubled scale (${before.scale} -> ${duringPinch.scale})`);
    await page.evaluate(`(() => {
      const vp = document.querySelector('.journey-viewport');
      const fire = (type, id, x, y) => vp.dispatchEvent(new PointerEvent(type, {
        bubbles:true, cancelable:true, pointerId:id, pointerType:'touch', clientX:x, clientY:y, buttons:type === 'pointerup' ? 0 : 1,
      }));
      window.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, pointerId:2, pointerType:'touch', clientX:650, clientY:380, buttons:0}));
      fire('pointermove', 1, 310, 420);
      window.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, pointerId:1, pointerType:'touch', clientX:310, clientY:420, buttons:0}));
    })()`);
    const afterHandoff = await page.camera();
    assert.ok(Math.abs(afterHandoff.scale - duringPinch.scale) < 0.01);
    assert.ok(Math.abs((afterHandoff.x - duringPinch.x) - 60) <= 2);
    assert.ok(Math.abs((afterHandoff.y - duringPinch.y) - 40) <= 2);
  }));

  test('pans in 2D with wheel/trackpad and locks focal point during cursor zoom', () => withPage('/', async page => {
    const before = await page.camera();
    await page.wheelPan([450, 350], 70, 50);
    const panned = await page.camera();
    assert.ok(Math.abs((panned.x - before.x) - (-70)) <= 1);
    assert.ok(Math.abs((panned.y - before.y) - (-50)) <= 1);
    await page.wheelPan([450, 350], 0, 80, 8);
    const shiftPanned = await page.camera();
    assert.ok(Math.abs((shiftPanned.x - panned.x) - (-80)) <= 1);
    assert.ok(Math.abs(shiftPanned.y - panned.y) <= 1);
    const cursor = [600, 320];
    const vpRect = await page.evaluate(`(() => { const r = document.querySelector('.journey-viewport').getBoundingClientRect(); return [r.left, r.top]; })()`);
    const worldBefore = [(cursor[0] - vpRect[0] - shiftPanned.x) / shiftPanned.scale, (cursor[1] - vpRect[1] - shiftPanned.y) / shiftPanned.scale];
    await page.pinch(cursor, -120);
    const zoomed = await page.waitForSettle();
    assert.ok(zoomed.scale > shiftPanned.scale + 0.15);
    const screenAfter = [worldBefore[0] * zoomed.scale + zoomed.x + vpRect[0], worldBefore[1] * zoomed.scale + zoomed.y + vpRect[1]];
    assert.ok(Math.abs(screenAfter[0] - cursor[0]) < 1.5);
    assert.ok(Math.abs(screenAfter[1] - cursor[1]) < 1.5);
  }));

  test('supports middle-mouse and Space+drag panning even over interactive controls', () => withPage('/', async page => {
    await page.bringIntoView('#node-zoomed .branch-trigger');
    const branchBtn = await page.center('#node-zoomed .branch-trigger');
    const before = await page.camera();
    await page.drag(branchBtn, [-70, -40], {button:'middle', buttons:4});
    const afterMid = await page.camera();
    assert.ok(Math.abs((afterMid.x - before.x) - (-70)) <= 2);
    assert.equal(await page.evaluate(`!!document.querySelector('#node-fit-result')`), false);
    const branchBtn2 = await page.center('#node-zoomed .branch-trigger');
    await page.send('Input.dispatchKeyEvent', {type:'keyDown', key:' ', code:'Space', windowsVirtualKeyCode:32});
    await page.drag(branchBtn2, [50, 30]);
    await page.send('Input.dispatchKeyEvent', {type:'keyUp', key:' ', code:'Space', windowsVirtualKeyCode:32});
    const afterSpace = await page.camera();
    assert.ok(Math.abs((afterSpace.x - afterMid.x) - 50) <= 2);
    assert.equal(await page.evaluate(`!!document.querySelector('#node-fit-result')`), false);
  }));

  test('supports keyboard spatial navigation and respects prefers-reduced-motion', () => withPage('/', {reducedMotion:true}, async page => {
    await page.evaluate(`document.querySelector('.journey-viewport').focus()`);
    const at100 = await page.camera();
    assert.equal(await page.zoom(), '100%');
    await page.key('ArrowRight', 'ArrowRight', 39);
    const panned = await page.camera();
    assert.ok(panned.x < at100.x - 100);
    await page.key('+', 'Equal', 187);
    assert.ok((await page.camera()).scale > 1.2);
    await page.key('0', 'Digit0', 48);
    assert.ok((await page.camera()).scale < 0.6);
    await page.key('1', 'Digit1', 49);
    assert.equal(await page.zoom(), '100%');
  }));

  test('keeps keyboard activation after a pan', () => withPage('/', async page => {
    await page.drag(await page.center('#node-overview img'), [-40, -40]);
    await page.evaluate(`document.querySelector('#node-overview .screen-button').focus()`);
    await page.key('Enter', 'Enter', 13);
    assert.equal(await page.dialogOpen(), true);
  }));

  test('fits a deep-linked screen to a narrow window instead of forcing 100%', () => withPage('/?node=zoomed', {width:390, height:700}, async page => {
    const [width, height] = await page.evaluate(`(() => {
      const rect = document.querySelector('#node-zoomed').getBoundingClientRect();
      return [rect.width, rect.height];
    })()`);
    const available = await page.evaluate(`[document.querySelector('.journey-viewport').clientWidth, document.querySelector('.journey-viewport').clientHeight]`);
    assert.ok(width <= available[0] - 48 + 0.5, `${width} fits ${available[0]}`);
    assert.ok(height <= available[1] - 48 + 0.5, `${height} fits ${available[1]}`);
  }));

  test('returns from the detail through every path to a live canvas', () => withPage('/', async page => {
    const closers = {
      escape: () => page.key('Escape', 'Escape', 27),
      backdrop: () => page.click([5, 5]),
      back: () => page.evaluate('history.back()'),
    };
    const historyLength = await page.evaluate('history.length');
    let listeners;
    for (let round = 0; round < 2; round++) for (const [name, leave] of Object.entries(closers)) {
      await page.bringIntoView('#node-overview');
      await page.drag([450, 350], [-25, -20]);
      const covered = await page.camera();
      await page.click(await page.center('#node-overview img'));
      assert.equal(await page.dialogOpen(), true, name);
      assert.equal(await page.search(), '?detail=overview', name);
      await leave();
      await page.waitFor(`!document.querySelector('dialog').open && location.search === ''`, `${name} to leave the detail`);
      await sleep(50);
      const restored = await page.camera();
      assert.ok(Math.abs(restored.x - covered.x) <= 1 && Math.abs(restored.y - covered.y) <= 1, `${name}: restored camera`);
      assert.equal(await page.evaluate(`document.activeElement === document.querySelector('#node-overview .screen-button')`), true, name);
      await page.drag(await page.center('#node-overview img'), [-20, -40]);
      const afterDrag = await page.camera();
      assert.ok(Math.abs((afterDrag.x - restored.x) - (-20)) <= 1 && Math.abs((afterDrag.y - restored.y) - (-40)) <= 1, `${name}: drag after return`);
      assert.equal(await page.evaluate(`document.querySelector('.journey-viewport').classList.contains('is-panning')`), false, name);
      const before = await page.zoom();
      await page.pinch(await page.center('#node-overview img'));
      await page.waitForSettle();
      assert.notEqual(await page.zoom(), before, `${name}: zoom after return`);
      await atFullSize(page);
      if (round === 0 && name === 'escape') listeners = await page.evaluate('window.__listeners');
    }
    assert.equal(await page.evaluate('window.__listeners'), listeners, 'repeated cycles add no listeners');
    assert.ok(await page.evaluate('history.length') <= historyLength + 1);
    await sleep(1100);
    assert.equal(await page.evaluate('window.__fallbacks'), 0);
  }));

  test('never pans on hover after a press released elsewhere', () => withPage('/', async page => {
    const before = await page.camera();
    const image = await page.center('#node-overview img');
    await page.mouse('mousePressed', image);
    await page.mouse('mouseReleased', await page.center('.zoom-controls'), {buttons:0});
    await page.mouse('mouseMoved', [image[0], image[1] - 150], {button:'none', buttons:0});
    assert.deepEqual(await page.camera(), before);
    await page.mouse('mousePressed', image);
    await page.mouse('mouseMoved', [image[0], image[1] - 150], {button:'none', buttons:0});
    await page.mouse('mouseMoved', [image[0], image[1] - 250], {button:'none', buttons:0});
    assert.deepEqual(await page.camera(), before);
    assert.equal(await page.evaluate(`document.querySelector('.journey-viewport').classList.contains('is-panning')`), false);
  }));

  test('keeps pinch zoom on the canvas, and magnifies + pans the screenshot while the detail is open', () => withPage('/', async page => {
    const before = await page.zoom();
    await page.pinch(await page.center('.journey-header h1'));
    await page.waitForSettle();
    const zoomed = await page.zoom();
    assert.notEqual(zoomed, before);
    await page.bringIntoView('#node-overview');
    await page.click(await page.center('#node-overview img'));
    const full = '.dialog-image img';
    const width = await page.evaluate(`document.querySelector('${full}').getBoundingClientRect().width`);
    await page.pinch(await page.center(full));
    assert.equal(await page.zoom(), zoomed);
    assert.ok(await page.evaluate(`document.querySelector('${full}').getBoundingClientRect().width`) > width);
    assert.equal(await page.evaluate('visualViewport.scale'), 1);
    const scrollBefore = await page.evaluate(`(() => { const f = document.querySelector('.dialog-image'); return [f.scrollLeft, f.scrollTop]; })()`);
    await page.drag(await page.center(full), [-60, -40]);
    const scrollAfter = await page.evaluate(`(() => { const f = document.querySelector('.dialog-image'); return [f.scrollLeft, f.scrollTop]; })()`);
    assert.ok(scrollAfter[0] > scrollBefore[0] || scrollAfter[1] > scrollBefore[1], 'detail drag panned zoomed screenshot');
    await page.click([5, 5]);
    assert.equal(await page.evaluate(`document.querySelector('${full}').getAttribute('style')`), null);
  }));

  test('opens a deep-linked detail and closes it in place', () => withPage('/?detail=start', async page => {
    assert.equal(await page.dialogOpen(), true, 'aliases resolve to their screen');
    const historyLength = await page.evaluate('history.length');
    await page.key('Escape', 'Escape', 27);
    await page.waitFor(`location.search === ''`);
    assert.equal(await page.evaluate('history.length'), historyLength);
    assert.equal(await page.evaluate('window.__backs'), 0);
  }));

  test('opens the screenshot clicked right after a close', () => withPage('/', async page => {
    await page.evaluate(`(() => {
      const button = document.querySelector('#node-overview .screen-button');
      button.click();
      document.querySelector('dialog').click();
      button.click();
    })()`);
    await page.waitFor(`document.querySelector('dialog').open && location.search === '?detail=overview'`, 'the reopened detail');
    await sleep(100);
    assert.equal(await page.search(), '?detail=overview', 'a late close event leaves the reopened detail alone');
    assert.equal(await page.dialogOpen(), true);
    assert.equal(await page.evaluate(`document.querySelector('#screen-dialog-title').textContent`), 'Open the journey');
    await page.evaluate(`document.querySelector('dialog').close(); document.querySelector('#node-zoomed .screen-button').click()`);
    await page.waitFor(`document.querySelector('dialog').open && location.search === '?detail=zoomed'`, 'the next detail');
    await sleep(100);
    assert.equal(await page.search(), '?detail=zoomed');
    assert.equal(await page.dialogOpen(), true);
    assert.equal(await page.evaluate(`document.querySelector('#screen-dialog-title').textContent`), 'Inspect the flow');
    await page.evaluate('history.back()');
    await page.waitFor(`!document.querySelector('dialog').open && location.search === ''`);
    await sleep(1100);
    assert.equal(await page.evaluate('window.__fallbacks'), 0);
  }));

  test('keeps the detail open when the second click of a double-click lands on the backdrop', () => withPage('/', async page => {
    await page.evaluate(`document.querySelector('#node-overview .screen-button').click()`);
    await page.evaluate(`document.querySelector('dialog').dispatchEvent(new MouseEvent('click', {bubbles:true, detail:2, clientX:-10, clientY:-10}))`);
    assert.equal(await page.dialogOpen(), true);
  }));

  test('lets a branch action inside the detail own the view and focus', () => withPage('/', async page => {
    await page.bringIntoView('#node-zoomed');
    await page.click(await page.center('#node-zoomed img'));
    await page.click(await page.center('.dialog-actions button'));
    await page.waitFor(`!document.querySelector('dialog').open && location.search === ''`);
    await page.waitForSettle();
    assert.equal(await page.evaluate('document.activeElement.id'), 'node-fit-result');
    await sleep(1100);
    assert.equal(await page.evaluate('window.__fallbacks'), 0);
  }));

  test('closes a detail restored by a reload in place instead of leaving the page', () => withPage('/', async page => {
    await page.click(await page.center('#node-overview img'));
    await page.send('Page.reload');
    await page.waitFor(`document.readyState === 'complete' && document.querySelector('dialog')?.open`, 'the restored detail');
    await page.evaluate('window.__sameDocument = true');
    await page.click([5, 5]);
    await page.waitFor(`location.search === ''`);
    await sleep(100);
    assert.equal(await page.evaluate('window.__sameDocument === true && window.__backs === 0'), true);
  }));

  test('drops a detail id that names no screenshot', () => withPage('/?node=zoomed&detail=missing', async page => {
    assert.equal(await page.dialogOpen(), false);
    assert.equal(await page.search(), '?node=zoomed');
  }));

  test('reopens after a dropped Back traversal instead of blocking the canvas', () => withPage('/', async page => {
    await page.evaluate(`(() => {
      const button = document.querySelector('#node-overview .screen-button');
      button.click();
      window.__dropBack = true;
      document.querySelector('dialog').click();
      button.click();
    })()`);
    assert.equal(await page.dialogOpen(), false);
    await page.waitFor(`document.querySelector('dialog').open`, 'the guard to reopen', 2500);
    assert.equal(await page.evaluate('window.__fallbacks'), 1);
  }));

  test('drives the floating controls, the theme switch and a branch chip', () => withPage('/', async page => {
    // The self-hosted Mona Sans font loads locally with zero remote requests.
    assert.equal(await page.evaluate(`!document.querySelector('link[href^="https://"]') && document.fonts.ready.then(() => [...document.fonts].some(face => face.family.includes('Mona Sans') && face.status === 'loaded'))`), true);
    // The canvas opens at 100% from its top-left corner rather than fitted.
    assert.equal(await page.zoom(), '100%');
    const initial = await page.camera();
    assert.deepEqual([Math.round(initial.x), Math.round(initial.y)], [0, 0]);
    await page.click(await page.center('.zoom-step[aria-label="Zoom in"]'));
    await page.waitForSettle();
    assert.equal(await page.zoom(), '125%');
    await page.click(await page.center('.zoom-step[aria-label="Zoom out"]'));
    await page.waitForSettle();
    assert.equal(await page.zoom(), '100%');
    // Fit shows the whole 1600×1400 canvas, then follows the window until the reader zooms.
    await page.click(await page.center('.fit-control'));
    await page.waitForSettle();
    const fitted = await page.zoom();
    assert.ok(parseInt(fitted) < 60, fitted);
    await page.send('Emulation.setDeviceMetricsOverride', {width:1200, height:900, deviceScaleFactor:1, mobile:false});
    await page.waitFor(`document.querySelector('.zoom-value').textContent !== '${fitted}'`, 'the fitted canvas to follow the window');
    await page.click(await page.center('.zoom-step[aria-label="Zoom in"]'));
    await page.waitForSettle();
    const zoomed = await page.zoom();
    await page.send('Emulation.setDeviceMetricsOverride', {width:900, height:700, deviceScaleFactor:1, mobile:false});
    await sleep(200);
    assert.equal(await page.zoom(), zoomed);
    const pressed = () => page.evaluate(`[document.documentElement.dataset.theme, ...[...document.querySelectorAll('.theme-option')].map(button => button.getAttribute('aria-pressed'))].join(' ')`);
    assert.equal(await pressed(), 'light true false');
    await page.click(await page.center('.journey-header .theme-option:last-child'));
    await page.waitFor(`document.documentElement.dataset.theme === 'dark'`, 'dark theme transition');
    assert.equal(await pressed(), 'dark false true');
    const chip = '#node-zoomed .branch-trigger';
    await page.bringIntoView(chip);
    await page.click(await page.center(chip));
    await page.waitForSettle();
    assert.equal(await page.evaluate(`document.querySelector('${chip}').getAttribute('aria-expanded')`), 'true');
    // Expanded branch renders an in-canvas spatial frame with an inline Collapse control (never polluting the header).
    const branchUI = await page.evaluate(`(() => ({
      headerCollapse: document.querySelectorAll('.journey-header .branch-collapse, .header-overflow').length,
      inCanvasFrame: !!document.querySelector('.journey-canvas .branch-region[data-branch="fit"]'),
      frameHeaderText: document.querySelector('.branch-region')?.textContent?.trim() ?? '',
      collapseLabel: document.querySelector('.branch-region .branch-collapse')?.getAttribute('aria-label'),
      framePointerEvents: getComputedStyle(document.querySelector('.branch-region')).pointerEvents,
    }))()`);
    assert.equal(branchUI.headerCollapse, 0, 'header stays clean when branch expands');
    assert.equal(branchUI.inCanvasFrame, true, 'expanded branch renders inside the canvas');
    assert.equal(branchUI.frameHeaderText, '', 'expanded branch frame omits redundant title and screen count');
    assert.equal(branchUI.collapseLabel, 'Collapse Fit to screen');
    assert.equal(branchUI.framePointerEvents, 'none', 'empty frame background allows canvas panning');
    await page.click(await page.center('.branch-region .branch-collapse'));
    await page.waitForSettle();
    assert.equal(await page.evaluate(`!!document.querySelector('.branch-region')`), false, 'inline Collapse closes the branch frame');
    assert.equal(await page.evaluate(`document.querySelector('${chip}').getAttribute('aria-expanded')`), 'false');
    await page.evaluate(`localStorage.removeItem('journey-theme')`);
  }));

  test('steps through every screen from the detail within one history entry', () => withPage('/', async page => {
    await page.click(await page.center('#node-overview img'));
    const length = await page.evaluate('history.length');
    const state = () => page.evaluate(`[location.search, document.querySelector('.outline-item[aria-current]').textContent, ...document.querySelectorAll('.detail-step')].map(item => typeof item === 'string' ? item : String(item.disabled)).join(' | ')`);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.outline-item')].map(item => item.textContent).join(', ')`), 'Open the journey, Inspect the flow, Return to the overview');
    assert.equal(await state(), '?detail=overview | Open the journey | true | false');
    await page.evaluate(`document.head.append(Object.assign(document.createElement('style'), {textContent:'.dialog-actions .branch-trigger { padding-block:14px; line-height:2; }'}))`);
    const nextAt = await page.center('.detail-step:last-child');
    await page.click(nextAt);
    assert.equal(await state(), '?detail=zoomed | Inspect the flow | false | false');
    assert.deepEqual(await page.center('.detail-step:last-child'), nextAt);
    await page.evaluate(`document.querySelector('.detail-step:last-child').focus()`);
    await page.key('Enter', 'Enter', 13);
    assert.equal(await state(), '?detail=fit-result | Return to the overview | false | true');
    assert.equal(await page.evaluate(`document.activeElement === document.querySelector('.detail-step')`), true);
    assert.equal(await page.evaluate(`!!document.querySelector('#node-fit-result')`), true);
    assert.equal(await page.evaluate('history.length'), length);
    await page.key('Escape', 'Escape', 27);
    await page.waitFor(`!document.querySelector('dialog').open && location.search === ''`, 'Escape to close the detail');
    assert.equal(await page.evaluate(`document.activeElement === document.querySelector('#node-overview .screen-button')`), true);
  }));

  test('copies the optional header install command and renders the repo link', () => withPage('/', async page => {
    await page.evaluate(`navigator.clipboard.writeText = text => { window.__copied = text; return Promise.resolve(); }`);
    await page.click(await page.center('.header-install'));
    await page.waitFor(`document.querySelector('.header-install-status').textContent === 'Copied'`);
    assert.equal(await page.evaluate('window.__copied'), 'npx skills add OffloopHQ/ui-journey-review');
    assert.deepEqual(await page.evaluate(`(() => { const a = document.querySelector('.header-repo'); return [a.href, a.target, a.rel]; })()`),
      ['https://github.com/OffloopHQ/ui-journey-review', '_blank', 'noopener noreferrer']);
  }));

  test('locates nodes without shifting a canvas that fits across, and collapsing restores the view', () => withPage('/?node=overview', {width:1700, height:1000}, async page => {
    const canvasLeft = () => page.evaluate(`Math.round(document.querySelector('.journey-canvas').getBoundingClientRect().left)`);
    const centred = await canvasLeft();
    await page.evaluate(`history.replaceState(null, '', '?node=zoomed'); dispatchEvent(new PopStateEvent('popstate'))`);
    await page.waitForSettle();
    assert.equal(await canvasLeft(), centred, 'the canvas does not jump between located nodes');
    const at = () => page.evaluate(`Math.round(document.querySelector('#node-zoomed').getBoundingClientRect().left)`);
    const before = await at();
    await page.evaluate(`document.querySelector('#node-zoomed .branch-trigger').click()`);
    await page.waitForSettle();
    await page.evaluate(`document.querySelector('#node-zoomed .branch-trigger').click()`);
    await page.waitForSettle();
    assert.equal(await at(), before);
  }));

  test('shapes screenshot cards by platform with smooth corners where supported', () => withPage('/', async page => {
    const shape = selector => page.evaluate(`(() => { const style = getComputedStyle(document.querySelector('${selector}')); const corner = style.cornerTopLeftShape || style.cornerShape || 'round'; return [style.borderTopLeftRadius, corner === 'superellipse(1)' ? 'round' : corner]; })()`);
    const smooth = await page.evaluate(`CSS.supports('corner-shape: superellipse(1.5)')`);
    assert.deepEqual(await shape('#node-overview .screen-button'), smooth ? ['20px', 'superellipse(1.5)'] : ['16px', 'round']);
    assert.deepEqual(await shape('#node-zoomed .screen-button'), smooth ? ['40px', 'superellipse(1.5)'] : ['32px', 'round']);
    assert.equal((await shape('.zoom-controls'))[1], 'round');
    await page.click(await page.center('#node-overview img'));
    assert.equal((await shape('.dialog-image'))[0], smooth ? '20px' : '16px');
    await page.click(await page.center('.detail-step:last-child'));
    await page.waitFor(`document.querySelector('.dialog-image img').complete && getComputedStyle(document.querySelector('dialog')).getPropertyValue('--detail-scale') !== ''`);
    await sleep(50);
    const scale = await page.evaluate(`Number(getComputedStyle(document.querySelector('dialog')).getPropertyValue('--detail-scale'))`);
    assert.equal(parseFloat((await shape('.dialog-image'))[0]).toFixed(1), (32 * scale * (smooth ? 1.25 : 1)).toFixed(1));
  }));

  test('scrubs through screens with the rotary focus wheel, morphs via FLIP, and unifies detail bar buttons', () => withPage('/', {width:1200, height:800}, async page => {
    // Opening from a canvas card launches a WAAPI FLIP animation on .dialog-image.
    await page.click(await page.center('#node-overview img'));
    assert.equal(await page.dialogOpen(), true);
    const hasOpenAnim = await page.evaluate(`document.querySelector('.dialog-image').getAnimations().length > 0`);
    assert.equal(hasOpenAnim, true, 'detail open plays shared-element FLIP animation');
    // Unified bottom bar button geometry: ghost Prev/Next match branch chip radius and height.
    const btnGeom = await page.evaluate(`(() => {
      const step = getComputedStyle(document.querySelector('.detail-step'));
      const chip = getComputedStyle(document.querySelector('#node-zoomed .branch-trigger'));
      return {
        stepRadius: step.borderTopLeftRadius,
        chipRadius: chip.borderTopLeftRadius,
        stepHeight: document.querySelector('.detail-step').getBoundingClientRect().height,
      };
    })()`);
    assert.equal(btnGeom.stepRadius, btnGeom.chipRadius, 'ghost button radius matches chip radius');
    assert.equal(Math.round(btnGeom.stepHeight), 36, 'detail step keeps 36px row height');
    // Left outline stays title-only (no inline description) with a subtle 10% active indicator, and detail clips cleanly at 1x.
    const wheelState = await page.evaluate(`(() => {
      const entries = [...document.querySelectorAll('.outline-entry')];
      const activeBefore = getComputedStyle(document.querySelector('.outline-item[aria-current]'), '::before');
      return {
        cursor: getComputedStyle(document.querySelector('.detail-outline')).cursor,
        transforms: entries.map(el => el.style.transform),
        opacities: entries.map(el => Number(el.style.opacity)),
        outlineHasStatus: !!document.querySelector('.detail-outline #detail-status'),
        indicatorOpacity: Number(activeBefore.opacity),
        frameOverflow: getComputedStyle(document.querySelector('.dialog-image')).overflow,
      };
    })()`);
    assert.equal(wheelState.cursor, 'default', 'outline avoids ns-resize cursor');
    assert.equal(wheelState.outlineHasStatus, false, 'left outline hides screen description');
    assert.ok(Math.abs(wheelState.indicatorOpacity - 0.1) < 0.01, `active indicator uses 10% opacity (got ${wheelState.indicatorOpacity})`);
    assert.equal(wheelState.frameOverflow, 'hidden', 'detail frame clips corners cleanly at 1x');
    assert.doesNotMatch(wheelState.transforms[0], /rotateX|scale/, 'no 3D warp on active item');
    assert.doesNotMatch(wheelState.transforms[1], /rotateX|scale/, 'no 3D warp on neighbour item');
    assert.equal(wheelState.opacities[0], 1);
    assert.ok(wheelState.opacities[1] < 1);
    // Wheel-scrolling over the left outline rapidly scrubs to the next screen.
    const wheelCenter = await page.center('.detail-outline');
    await page.wheelPan(wheelCenter, 0, 56);
    await page.waitFor(`location.search === '?detail=zoomed'`, 'wheel scroll to switch screen');
    await sleep(220);
    // Symmetric breathing room both above and below the active item.
    const gaps = await page.evaluate(`(() => {
      const r = [...document.querySelectorAll('.outline-entry')].map(el => el.getBoundingClientRect());
      return {above: r[1].top - r[0].bottom, below: r[2].top - r[1].bottom};
    })()`);
    assert.ok(gaps.above >= 10 && gaps.below >= 10 && Math.abs(gaps.above - gaps.below) <= 4, `symmetric gaps: ${JSON.stringify(gaps)}`);
    // ArrowDown steps further to the branch screen; ArrowUp returns.
    await page.key('ArrowDown', 'ArrowDown', 40);
    await page.waitFor(`location.search === '?detail=fit-result'`, 'ArrowDown to advance');
    await page.key('ArrowUp', 'ArrowUp', 38);
    await page.waitFor(`location.search === '?detail=zoomed'`, 'ArrowUp to step back');
    // Closing spawns a transient reverse-FLIP ghost that cleans itself up automatically.
    await page.key('Escape', 'Escape', 27);
    await page.waitFor(`!document.querySelector('dialog').open && location.search === ''`);
    await page.waitFor(`!document.querySelector('.flip-ghost') && !document.querySelector('.flip-veil')`, 'reverse-FLIP ghost cleanup');
  }));

  test('provides live minimap scrubbing, Cmd+K quick-jump palette, flow edge tracing, and detail swipe-to-dismiss', () => withPage('/', {width:1200, height:800}, async page => {
    // Self-hosted Mona Sans VF (double-story "a" default, opsz+wght) + pure achromatic gray tokens + uniform control height.
    const loadHints = await page.evaluate(`(async () => {
      await document.fonts.ready;
      const preload = document.querySelector('link[rel="preload"][as="font"]');
      const remoteLinks = [...document.querySelectorAll('link[href^="https://"]')].map(el => el.href);
      const htmlStyle = getComputedStyle(document.documentElement);
      const selectors = ['body', '.journey-title h1', '.header-repo', '.header-install-status', '.zoom-label', '.screen-title', '.screen-state', '.edge-label'];
      const styles = selectors.map(sel => {
        const s = getComputedStyle(document.querySelector(sel));
        return {family: s.fontFamily, features: s.fontFeatureSettings};
      });
      const neutralTokens = ['--bg', '--branch-bg', '--surface', '--ink'].map(tok => htmlStyle.getPropertyValue(tok).trim());
      const monaLoaded = [...document.fonts].some(face => face.family.includes('Mona Sans') && face.status === 'loaded');
      return {
        fontPreload: preload?.getAttribute('href'),
        remoteLinks,
        monaLoaded,
        opticalSizing: htmlStyle.fontOpticalSizing,
        neutralTokens,
        styles,
        zoomHeight: Math.round(document.querySelector('.zoom-controls').getBoundingClientRect().height),
        fitHeight: Math.round(document.querySelector('.fit-control').getBoundingClientRect().height),
        heroPriority: document.querySelector('#node-overview img')?.getAttribute('fetchpriority'),
      };
    })()`);
    assert.match(loadHints.fontPreload || '', /^mona-sans\.woff2\?v=/);
    assert.deepEqual(loadHints.remoteLinks, []);
    assert.equal(loadHints.monaLoaded, true);
    assert.equal(loadHints.opticalSizing, 'auto');
    assert.ok(loadHints.neutralTokens.every(v => /^oklch\([\d.]+\s+0\s+0\)$/.test(v)), `pure achromatic grays: ${loadHints.neutralTokens}`);
    assert.ok(loadHints.styles.every(s => s.family.includes('Mona Sans') && !s.features.includes('ss05')), `native Mona Sans without ss05: ${JSON.stringify(loadHints.styles)}`);
    assert.equal(loadHints.zoomHeight, 36);
    assert.equal(loadHints.fitHeight, 36);
    assert.equal(loadHints.heroPriority, 'high');
    // Initial loading placeholder renders in static HTML and clears automatically once screenshots finish.
    const rawHtml = readFileSync(join(work, 'site/index.html'), 'utf8');
    assert.match(rawHtml, /Loading journey\.\.\./);
    assert.match(rawHtml, /loader-progress/);
    await page.waitFor(`!document.querySelector('.journey-loader') && !document.querySelector('#journey').classList.contains('is-loading')`, 'initial loader to dismiss after images load');
    // Minimap is visible for a 1600x1400 canvas in a 1200x800 viewport, scrubs camera, and toggles with M.
    assert.equal(await page.evaluate(`document.querySelector('.canvas-minimap').classList.contains('is-hidden')`), false);
    const beforeMap = await page.camera();
    const mapRect = await page.evaluate(`(() => { const r = document.querySelector('.canvas-minimap canvas').getBoundingClientRect(); return {left:r.left, top:r.top, width:r.width, height:r.height}; })()`);
    await page.click([mapRect.left + mapRect.width * 0.85, mapRect.top + mapRect.height * 0.85]);
    const afterMap = await page.camera();
    assert.ok(afterMap.x < beforeMap.x - 50 || afterMap.y < beforeMap.y - 50, 'minimap click navigated camera');
    await page.evaluate(`document.querySelector('.journey-viewport').focus()`);
    await page.key('m', 'KeyM', 77);
    assert.equal(await page.evaluate(`document.querySelector('.canvas-minimap').classList.contains('is-hidden')`), true);
    await page.key('m', 'KeyM', 77);
    // Flow edge tracing highlights connected edges, matching arrowheads, and edge labels on hover.
    await page.bringIntoView('#node-overview');
    await page.mouse('mouseMoved', await page.center('#node-overview img'), {button:'none', buttons:0});
    assert.equal(await page.evaluate(`(() => {
      const path = document.querySelector('.connection[data-trace="out"]');
      const label = document.querySelector('.edge-label[data-trace="1"]');
      return document.querySelector('.connections').classList.contains('has-trace') &&
        Boolean(path) && path.getAttribute('marker-end') === 'url(#arrow-neutral-trace)' && Boolean(label);
    })()`), true);
    // Quick-Jump Command Palette opens with '/', fuzzy-finds a collapsed branch screen, and flies there.
    await page.evaluate(`document.querySelector('.journey-viewport').focus()`);
    await page.key('/', 'Slash', 191);
    assert.equal(await page.evaluate(`!document.querySelector('.palette-backdrop').hidden`), true);
    await page.evaluate(`(() => { const i = document.querySelector('.palette-input'); i.value = 'Return'; i.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await page.key('Enter', 'Enter', 13);
    await page.waitForSettle();
    assert.equal(await page.evaluate(`document.querySelector('.palette-backdrop').hidden`), true);
    assert.equal(await page.evaluate(`!!document.querySelector('#node-fit-result')`), true, 'palette auto-expanded branch and jumped to screen');
    // Detail swipe-down-to-dismiss cleanly closes the enlarged screenshot.
    await page.bringIntoView('#node-overview');
    await page.click(await page.center('#node-overview img'));
    assert.equal(await page.dialogOpen(), true);
    await sleep(450);
    await page.drag(await page.center('.dialog-image img'), [0, 140]);
    await page.waitFor(`!document.querySelector('dialog').open && location.search === ''`, 'swipe-down to dismiss detail');
  }));

  test('zooms around the canvas centre for gestures without a pointer position', () => withPage('/', async page => {
    const before = await page.camera();
    const vpCenter = await page.evaluate(`(() => { const v = document.querySelector('.journey-viewport'); return [v.clientWidth / 2, v.clientHeight / 2]; })()`);
    const worldCenterBefore = [(vpCenter[0] - before.x) / before.scale, (vpCenter[1] - before.y) / before.scale];
    const prevented = await page.evaluate(`[['gesturestart', 1], ['gesturechange', 1.5], ['gestureend', 1.5]].map(([type, scale]) => {
      const event = new Event(type, {bubbles:true, cancelable:true});
      Object.defineProperty(event, 'scale', {value:scale});
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    })`);
    assert.deepEqual(prevented, [true, true, true]);
    assert.equal(await page.zoom(), '150%');
    const after = await page.camera();
    const worldCenterAfter = [(vpCenter[0] - after.x) / after.scale, (vpCenter[1] - after.y) / after.scale];
    assert.ok(Math.abs(worldCenterAfter[0] - worldCenterBefore[0]) < 1, 'centre X stayed anchored');
    assert.ok(Math.abs(worldCenterAfter[1] - worldCenterBefore[1]) < 1, 'centre Y stayed anchored');
  }));

  test('warms dual-layer standby images, swaps themes with zero DOM churn, and restores dark theme with zero FOUC', () => withPage('/', async page => {
    // Pure-CSS --lqip integer is emitted on every screen button from build-time PNG decoding.
    const lqip = await page.evaluate(`document.querySelector('#node-overview .screen-button').style.getPropertyValue('--lqip')`);
    assert.match(lqip.trim(), /^-?\d+$/, `valid --lqip integer (got ${lqip})`);

    // Hovering the theme toggle escalates opposite-theme standby layer warming immediately.
    await page.mouse('mouseMoved', await page.center('.theme-switch'), {button:'none', buttons:0});
    await page.waitFor(`!!document.querySelector('#node-overview img[data-layer="dark"].is-standby')`, 'dark standby layer warmed on hover');

    // Capture exact DOM identity of both layers before toggling theme: neither node is detached or has .src mutated.
    await page.evaluate(`(() => {
      window.__lightImg = document.querySelector('#node-overview img[data-layer="light"]');
      window.__darkImg = document.querySelector('#node-overview img[data-layer="dark"]');
      window.__lightSrc = window.__lightImg.src;
      window.__darkSrc = window.__darkImg.src;
    })()`);

    await page.click(await page.center('.journey-header .theme-option:last-child'));
    await page.waitFor(`document.documentElement.dataset.theme === 'dark'`, 'dark theme active');
    const swapped = await page.evaluate(`(() => ({
      sameLightNode: document.querySelector('#node-overview img[data-layer="light"]') === window.__lightImg,
      sameDarkNode: document.querySelector('#node-overview img[data-layer="dark"]') === window.__darkImg,
      lightSrcUnchanged: window.__lightImg.src === window.__lightSrc,
      darkSrcUnchanged: window.__darkImg.src === window.__darkSrc,
      darkActive: window.__darkImg.classList.contains('is-active'),
      lightStandby: window.__lightImg.classList.contains('is-standby'),
      darkComplete: window.__darkImg.complete && window.__darkImg.naturalWidth > 0,
    }))()`);
    assert.deepEqual(swapped, {
      sameLightNode: true,
      sameDarkNode: true,
      lightSrcUnchanged: true,
      darkSrcUnchanged: true,
      darkActive: true,
      lightStandby: true,
      darkComplete: true,
    });

    // Reloading while dark is persisted applies data-theme="dark" in <head> before runtime runs (zero FOUC) and injects dark preloads.
    await page.send('Page.reload');
    await page.waitFor(`document.readyState === 'complete' && document.documentElement.dataset.theme === 'dark' && [...document.images].every(i => i.complete)`, 'dark reload');
    const reloadState = await page.evaluate(`(() => ({
      theme: document.documentElement.dataset.theme,
      darkPreloads: [...document.querySelectorAll('link[rel="preload"][as="image"]')].filter(l => l.href.includes('-dark.')).length,
      activeLayer: document.querySelector('#node-overview img.is-active')?.dataset.layer,
    }))()`);
    assert.equal(reloadState.theme, 'dark');
    assert.ok(reloadState.darkPreloads >= 1, 'dark reload injected dark image preloads');
    assert.equal(reloadState.activeLayer, 'dark');
    await page.evaluate(`localStorage.removeItem('journey-theme')`);
  }));

  test('renders multi-branch triggers, branch frames, arrows, and long edge labels with zero DOM overlap', () => withPage('/multi/', {width:1400, height:900}, async page => {
    await page.evaluate(`document.fonts.ready`);
    // Expand all 6 branches via DOM click to stress worst-case multi-branch canvas.
    await page.evaluate(`for (const btn of document.querySelectorAll('.branch-trigger')) btn.click();`);
    await page.waitFor(`document.querySelectorAll('.branch-region').length === 6`, 'all 6 branches expanded');
    await atFullSize(page);
    await sleep(400);

    const audit = await page.evaluate(`(() => {
      const overlaps = (a, b, pad = 0) => !(a.right + pad <= b.left || b.right + pad <= a.left || a.bottom + pad <= b.top || b.bottom + pad <= a.top);
      const triggers = [...document.querySelectorAll('#node-s1 .branch-trigger')].map(el => el.getBoundingClientRect());
      const triggerPairsOverlap = [];
      for (let i = 0; i < triggers.length; i++) {
        for (let j = i + 1; j < triggers.length; j++) {
          if (overlaps(triggers[i], triggers[j], -0.5)) triggerPairsOverlap.push([i, j]);
          // Side-by-side triggers on the same row must have visible horizontal gap (>= 6px).
          if (Math.abs(triggers[i].top - triggers[j].top) < 4 && Math.abs(triggers[j].left - triggers[i].right) < 6) {
            triggerPairsOverlap.push(['gap', i, j, triggers[j].left - triggers[i].right]);
          }
        }
      }
      const maxTriggerBottom = Math.max(...triggers.map(r => r.bottom));

      const regions = [...document.querySelectorAll('.branch-region')].map(el => ({
        id: el.dataset.branch,
        rect: el.getBoundingClientRect(),
        headerText: el.textContent.trim(),
        collapseRect: el.querySelector('.branch-collapse').getBoundingClientRect(),
      }));
      const regionOverTrigger = regions.filter(r => triggers.some(t => overlaps(r.rect, t))).map(r => r.id);
      const headerIssues = regions.filter(r =>
        r.headerText !== '' ||
        r.collapseRect.top < r.rect.top - 1 ||
        r.collapseRect.right > r.rect.right + 1,
      ).map(r => r.id);

      const canvasRect = document.querySelector('.journey-canvas').getBoundingClientRect();
      const s1Entries = [...document.querySelectorAll('.connection[data-from="s1"]:not([data-to="s2"])')].map(path => {
        const pt0 = path.getPointAtLength(0);
        const startClientY = canvasRect.top + pt0.y;
        return { to: path.dataset.to, startClientY, clearance: startClientY - maxTriggerBottom };
      });

      const labels = [...document.querySelectorAll('.edge-label')];
      const blockers = [
        ...document.querySelectorAll('.journey-node .screen-button, .journey-node .screen-title, .journey-node .screen-state, .journey-node.text-node, .branch-trigger, .branch-collapse'),
      ].map(el => ({ cls: el.className, rect: el.getBoundingClientRect() }));
      const labelOverlaps = [];
      for (let i = 0; i < labels.length; i++) {
        const lbl = labels[i];
        const lr = lbl.getBoundingClientRect();
        for (const blk of blockers) {
          if (overlaps(lr, blk.rect)) {
            labelOverlaps.push({ label: lbl.textContent, blocker: blk.cls, lr, br: blk.rect });
          }
        }
        for (let j = i + 1; j < labels.length; j++) {
          if (overlaps(lr, labels[j].getBoundingClientRect())) {
            labelOverlaps.push({ label: lbl.textContent, blocker: labels[j].textContent });
          }
        }
      }
      const pathOverlaps = [];
      const paths = [...document.querySelectorAll('.connection')];
      for (const path of paths) {
        const len = path.getTotalLength();
        for (let d = 0; d <= len; d += 4) {
          const pt = path.getPointAtLength(d);
          const px = canvasRect.left + pt.x;
          const py = canvasRect.top + pt.y;
          for (const lbl of labels) {
            const lr = lbl.getBoundingClientRect();
            const isOwner = lbl.dataset.from === path.dataset.from && lbl.dataset.to === path.dataset.to;
            // Owner wrap/vertical labels sit on their own midpoint line; non-owner paths and lifted 2-pt horizontal labels must not intersect pills.
            if (!isOwner && px > lr.left + 1 && px < lr.right - 1 && py > lr.top + 1 && py < lr.bottom - 1) {
              pathOverlaps.push({ from: path.dataset.from, to: path.dataset.to, label: lbl.textContent });
              break;
            }
            if (isOwner) {
              const p0 = path.getPointAtLength(0);
              const p1 = path.getPointAtLength(len);
              if (Math.abs(p0.y - p1.y) <= 1 && Math.abs(p0.x - p1.x) > 20 && px > lr.left + 1 && px < lr.right - 1 && py > lr.top + 1 && py < lr.bottom - 1) {
                pathOverlaps.push({ from: path.dataset.from, to: path.dataset.to, ownerHorizontalLabel: lbl.textContent });
                break;
              }
            }
          }
        }
      }
      const b6Rect = document.querySelector('.branch-region[data-branch="b6"]').getBoundingClientRect();
      return { triggerCount: triggers.length, triggerPairsOverlap, regionOverTrigger, headerIssues, s1Entries, labelOverlaps, pathOverlaps, b6Width: b6Rect.width };
    })()`);

    assert.equal(audit.triggerCount, 4);
    assert.deepEqual(audit.triggerPairsOverlap, []);
    assert.deepEqual(audit.regionOverTrigger, []);
    assert.deepEqual(audit.headerIssues, []);
    for (const entry of audit.s1Entries) {
      assert.ok(entry.clearance >= 6, `entry arrow to ${entry.to} clears triggers (got ${entry.clearance}px)`);
    }
    assert.deepEqual(audit.labelOverlaps, []);
    assert.deepEqual(audit.pathOverlaps, []);
    assert.ok(audit.b6Width > 320, `1-col branch preserves widened boxW (got ${audit.b6Width}px)`);
  }));

  test('runtime guards legacy triggers, preserves multi-origin lane separation, above routes, return edges, row push, and collapse toggle', () => withPage('/legacy-overlap/', {width:1400, height:900}, async page => {
    await page.evaluate(`document.fonts.ready`);
    await page.evaluate(`
      document.querySelector('#node-s1 .branch-trigger').click();
      for (const btn of document.querySelectorAll('#node-s2 .branch-trigger')) btn.click();
    `);
    await page.waitFor(`!!document.querySelector('.branch-region[data-branch="b1"]') && !!document.querySelector('.branch-region[data-branch="b5"]') && !!document.querySelector('.branch-region[data-branch="b_above"]')`, 'legacy branches expanded');
    await atFullSize(page);
    await sleep(400);

    // Check b1 collapse and re-expand restores clean shifted state.
    await page.evaluate(`document.querySelector('.branch-region[data-branch="b1"] .branch-collapse').click();`);
    await page.waitFor(`!document.querySelector('.branch-region[data-branch="b1"]')`, 'b1 collapsed');
    await page.evaluate(`document.querySelector('#node-s1 .branch-trigger').click();`);
    await page.waitFor(`!!document.querySelector('.branch-region[data-branch="b1"]')`, 'b1 re-expanded');
    await atFullSize(page);
    await sleep(400);

    // Inflate row-0 cards (#node-b1b taller than #node-b1a) and #node-s2 triggers, then re-trigger sync via sibling branch b2.
    await page.evaluate(`
      document.head.append(Object.assign(document.createElement('style'), {textContent:'#node-b1a .screen-title { margin-bottom: 80px; } #node-b1b .screen-title { margin-bottom: 140px; } #node-s2 .branch-triggers { margin-top: 84px; } .edge-label[data-from="s1"][data-to="s2"] { max-width: 90px !important; white-space: normal; }'}));
      document.querySelectorAll('#node-s1 .branch-trigger')[1].click();
    `);
    await page.waitFor(`!!document.querySelector('.branch-region[data-branch="b2"]')`, 'b2 expanded to re-sync layout');
    await atFullSize(page);
    await sleep(400);

    const defended = await page.evaluate(`(() => {
      const triggers = [...document.querySelectorAll('#node-s1 .branch-trigger')].map(el => el.getBoundingClientRect());
      const maxTriggerBottom = Math.max(...triggers.map(r => r.bottom));
      const s2Triggers = [...document.querySelectorAll('#node-s2 .branch-trigger')].map(el => el.getBoundingClientRect());
      const s2TriggerBottom = Math.max(...s2Triggers.map(r => r.bottom));
      const regionRect = document.querySelector('.branch-region[data-branch="b1"]').getBoundingClientRect();
      const canvasRect = document.querySelector('.journey-canvas').getBoundingClientRect();
      const busYFromPath = el => Number(el.getAttribute('d').match(/Q *[-0-9.]+ +([-0-9.]+)/)?.[1]);
      const b1Entry = document.querySelector('.connection[data-from="s1"][data-to="b1a"]');
      const b1dEntry = document.querySelector('.connection[data-from="s1"][data-to="b1d"]');
      const b1EntryLblEl = document.querySelector('.edge-label[data-from="s1"][data-to="b1a"]');
      const b5Entry = document.querySelector('.connection[data-from="s2"][data-to="b5a"]');
      const b5EntryLbl = document.querySelector('.edge-label[data-from="s2"][data-to="b5a"]').getBoundingClientRect();
      const b1MidY = busYFromPath(b1Entry);
      const b5MidY = busYFromPath(b5Entry);
      const b1dStartY = canvasRect.top + b1dEntry.getPointAtLength(0).y;
      const retEdge = document.querySelector('.connection[data-from="b5a"][data-to="s2"]');
      const b5aRect = document.querySelector('#node-b5a').getBoundingClientRect();
      const retStartClientY = canvasRect.top + retEdge.getPointAtLength(0).y;
      const ret5Lbl = document.querySelector('.edge-label[data-from="b5a"][data-to="s2"]').getBoundingClientRect();
      const crossS2BusY = busYFromPath(document.querySelector('.connection[data-from="s1"][data-to="b1b"]'));
      const crossS2Lbl = document.querySelector('.edge-label[data-from="s1"][data-to="b1b"]').getBoundingClientRect();
      const retEscLbl = document.querySelector('.edge-label[data-from="b1d"][data-to="s1"]').getBoundingClientRect();
      const b2VertEdge = document.querySelector('.connection[data-from="s1"][data-to="b2a"]');
      const b2VertLbl = document.querySelector('.edge-label[data-from="s1"][data-to="b2a"]').getBoundingClientRect();
      const startClientY = canvasRect.top + b1Entry.getPointAtLength(0).y;
      const b6Entry = document.querySelector('.connection[data-from="s2"][data-to="b_above_a"]');
      const b6MidY = Math.round(b6Entry.getPointAtLength(b6Entry.getTotalLength() / 2).y);
      const b1bRect = document.querySelector('#node-b1b').getBoundingClientRect();
      const b1dRect = document.querySelector('#node-b1d').getBoundingClientRect();
      const wrapLbl = document.querySelector('.edge-label[data-from="b1c"][data-to="b1d"]').getBoundingClientRect();
      const row1EntryLbl = document.querySelector('.edge-label[data-from="s1"][data-to="b1d"]').getBoundingClientRect();
      const vertSkipLbl = document.querySelector('.edge-label[data-from="b1a"][data-to="b1d"]').getBoundingClientRect();
      const sideRow1Lbl = document.querySelector('.edge-label[data-from="s2"][data-to="b1d"]').getBoundingClientRect();
      const retryLbl = document.querySelector('.edge-label[data-from="b1d"][data-to="b1b"]').getBoundingClientRect();
      const wrapSpineLbl = document.querySelector('.edge-label[data-from="s1"][data-to="s2"]').getBoundingClientRect();
      const s1s2Path = document.querySelector('.connection[data-from="s1"][data-to="s2"]');
      const s1s2ClientY = canvasRect.top + s1s2Path.getPointAtLength(0).y;
      return {
        regionGap: regionRect.top - maxTriggerBottom,
        arrowClearance: startClientY - maxTriggerBottom,
        row1EntryClearance: b1dStartY - maxTriggerBottom,
        b5MultiLineEntryClearance: b5EntryLbl.top - s2TriggerBottom,
        crossS2SpanBusClearance: (canvasRect.top + crossS2BusY) - s2TriggerBottom,
        crossS2SpanLblClearance: crossS2Lbl.top - s2TriggerBottom,
        b5Ret3LineClearance: ret5Lbl.top - s2TriggerBottom,
        b1dRetEscClearance: retEscLbl.top - b1bRect.bottom,
        b2VertClearance: b2VertLbl.top - (canvasRect.top + b2VertEdge.getPointAtLength(0).y),
        b2VertEndClearance: (canvasRect.top + b2VertEdge.getPointAtLength(b2VertEdge.getTotalLength()).y) - b2VertLbl.bottom,
        entryLabelDelta: Math.abs(parseFloat(b1EntryLblEl.style.top) - (b1MidY - 20)),
        b1MidY,
        b5MidY,
        retAlignDelta: Math.abs(retStartClientY - b5aRect.top),
        b6MidY,
        row1Clearance: b1dRect.top - b1bRect.bottom,
        wrapLblClearance: wrapLbl.top - b1bRect.bottom,
        row1EntryLblClearance: row1EntryLbl.top - b1bRect.bottom,
        vertSkipLblClearance: vertSkipLbl.top - b1bRect.bottom,
        sideRow1LblClearance: sideRow1Lbl.top - b1bRect.bottom,
        retryLblClearance: retryLbl.top - b1bRect.bottom,
        spineWrappedLblClearance: s1s2ClientY - wrapSpineLbl.bottom,
      };
    })()`);

    assert.ok(defended.regionGap >= 48, `runtime pushed legacy branch clear of triggers (got ${defended.regionGap}px)`);
    assert.ok(defended.arrowClearance >= 6, `runtime anchored entry arrow below triggers (got ${defended.arrowClearance}px)`);
    assert.ok(defended.row1EntryClearance >= 6, `6-pt spine->row1 entry arrow clears triggers (got ${defended.row1EntryClearance}px)`);
    assert.ok(defended.b5MultiLineEntryClearance >= 4, `multi-line entry label clears grown spine triggers (got ${defended.b5MultiLineEntryClearance}px)`);
    assert.ok(defended.crossS2SpanBusClearance >= 8, `entry bus spanning non-origin spine node clears its triggers (got ${defended.crossS2SpanBusClearance}px)`);
    assert.ok(defended.crossS2SpanLblClearance >= 4, `entry label spanning non-origin spine node clears its triggers (got ${defended.crossS2SpanLblClearance}px)`);
    assert.ok(defended.b5Ret3LineClearance >= 4, `6-pt 3-line return label clears grown spine triggers under dy > 0 (got ${defended.b5Ret3LineClearance}px)`);
    assert.ok(defended.b1dRetEscClearance >= 4, `6-pt return escape gutter label clears taller row-0 sibling (got ${defended.b1dRetEscClearance}px)`);
    assert.ok(defended.b2VertClearance >= 4, `2-pt vertical entry label near [rawBoundY-40, rawBoundY] clears snapped arrow start (got ${defended.b2VertClearance}px)`);
    assert.ok(defended.b2VertEndClearance >= 4, `2-pt vertical entry label clears branch box top (got ${defended.b2VertEndClearance}px)`);
    assert.ok(defended.entryLabelDelta <= 4, `entry label near [rawBoundY-40, rawBoundY) tracks lane under dy > 0 (delta=${defended.entryLabelDelta})`);
    assert.notEqual(defended.b1MidY, defended.b5MidY, 'distinct origin bus lanes stay separated even when dy > 0');
    assert.ok(defended.retAlignDelta <= 2, `branch->spine return edge starts on shifted branch node (delta=${defended.retAlignDelta})`);
    assert.equal(defended.b6MidY, 208, 'upward custom 4-pt edge keeps original midY instead of overwriting to midpoint');
    assert.ok(defended.row1Clearance >= 48, `row 1 shifts down cleanly when tall row-0 sibling wraps (got ${defended.row1Clearance}px)`);
    assert.ok(defended.wrapLblClearance >= 4, `cross-row wrap label clears tall row-0 sibling (got ${defended.wrapLblClearance}px)`);
    assert.ok(defended.row1EntryLblClearance >= 4, `6-pt spine->row1 gutter label clears tall row-0 sibling (got ${defended.row1EntryLblClearance}px)`);
    assert.ok(defended.vertSkipLblClearance >= 4, `2-pt vertical cross-band label clears taller row-0 sibling (got ${defended.vertSkipLblClearance}px)`);
    assert.ok(defended.sideRow1LblClearance >= 4, `4-pt side-aligned spine->row1 gutter label clears tall row-0 sibling (got ${defended.sideRow1LblClearance}px)`);
    assert.ok(defended.retryLblClearance >= 4, `upward retry label clears tall row-0 sibling (got ${defended.retryLblClearance}px)`);
    assert.ok(defended.spineWrappedLblClearance >= 4, `wrapped horizontal edge label lifts off arrow (got ${defended.spineWrappedLblClearance}px)`);
  }));

  test('multi-lane layout stays compact when collapsed and pushes lower lanes clear when an upper branch expands', () => withPage('/lanes/', {width:1400, height:900}, async page => {
    await page.evaluate(`document.fonts.ready`);
    await page.waitFor(`document.querySelectorAll('.journey-node').length === 6`, 'all 6 lane nodes rendered');
    await atFullSize(page);

    const initial = await page.evaluate(`(() => {
      const l1 = document.querySelector('#node-l1-a').getBoundingClientRect();
      const l2 = document.querySelector('#node-l2-a').getBoundingClientRect();
      const h2 = document.querySelector('#node-lane2-header').getBoundingClientRect();
      return {
        l1Bottom: l1.bottom,
        l2Top: l2.top,
        h2Top: h2.top,
        gap: l2.top - l1.bottom,
      };
    })()`);
    assert.ok(initial.gap >= 60 && initial.gap <= 220, `collapsed lanes stay compact (gap=${initial.gap}px)`);

    // Expand Lane 1 branch -> Lane 2 and its edges must shift down clear of Lane 1's expanded branch.
    await page.evaluate(`document.querySelector('#node-l1-a .branch-trigger').click()`);
    await page.waitFor(`!!document.querySelector('.branch-region[data-branch="l1-branch"]')`, 'lane1 branch expanded');
    await atFullSize(page);
    await sleep(300);

    const expanded1 = await page.evaluate(`(() => {
      const r1 = document.querySelector('.branch-region[data-branch="l1-branch"]').getBoundingClientRect();
      const l2 = document.querySelector('#node-l2-a').getBoundingClientRect();
      const h2 = document.querySelector('#node-lane2-header').getBoundingClientRect();
      const cross = document.querySelector('.connection[data-from="l1-b"][data-to="l2-b"]');
      const canvasRect = document.querySelector('.journey-canvas').getBoundingClientRect();
      const l2b = document.querySelector('#node-l2-b').getBoundingClientRect();
      return {
        clearance: l2.top - r1.bottom,
        headerShifted: h2.top - ${initial.h2Top},
        nodeShifted: l2.top - ${initial.l2Top},
        crossEndDelta: Math.abs((canvasRect.top + cross.getPointAtLength(cross.getTotalLength()).y) - l2b.top),
      };
    })()`);
    assert.ok(expanded1.clearance >= 60, `lane 2 shifts clear below lane 1 expanded branch (clearance=${expanded1.clearance}px)`);
    assert.ok(expanded1.headerShifted > 200 && Math.abs(expanded1.headerShifted - expanded1.nodeShifted) <= 2, 'lane 2 header shifts rigidly with lane 2 nodes');
    assert.ok(expanded1.crossEndDelta <= 4, `cross-lane edge tracks shifted lane 2 target (delta=${expanded1.crossEndDelta}px)`);

    // Also expand Lane 2 branch simultaneously -> must sit cleanly below shifted Lane 2.
    await page.evaluate(`document.querySelector('#node-l2-a .branch-trigger').click()`);
    await page.waitFor(`!!document.querySelector('.branch-region[data-branch="l2-branch"]')`, 'lane2 branch expanded');
    await atFullSize(page);
    await sleep(300);

    const expandedBoth = await page.evaluate(`(() => {
      const r1 = document.querySelector('.branch-region[data-branch="l1-branch"]').getBoundingClientRect();
      const l2 = document.querySelector('#node-l2-a').getBoundingClientRect();
      const r2 = document.querySelector('.branch-region[data-branch="l2-branch"]').getBoundingClientRect();
      return {
        l2ClearOfR1: l2.top - r1.bottom,
        r2ClearOfL2: r2.top - l2.bottom,
      };
    })()`);
    assert.ok(expandedBoth.l2ClearOfR1 >= 60, `lane 2 stays clear of lane 1 branch (got ${expandedBoth.l2ClearOfR1}px)`);
    assert.ok(expandedBoth.r2ClearOfL2 >= 40, `lane 2 branch sits cleanly below shifted lane 2 (got ${expandedBoth.r2ClearOfL2}px)`);

    // Collapse Lane 1 branch -> Lane 2 pulls back up to compact initial position.
    await page.evaluate(`document.querySelector('.branch-region[data-branch="l1-branch"] .branch-collapse').click()`);
    await page.waitFor(`!document.querySelector('.branch-region[data-branch="l1-branch"]')`, 'lane1 branch collapsed');
    await atFullSize(page);
    await sleep(300);

    const collapsedBack = await page.evaluate(`(() => {
      const l1 = document.querySelector('#node-l1-a').getBoundingClientRect();
      const l2 = document.querySelector('#node-l2-a').getBoundingClientRect();
      return { gap: l2.top - l1.bottom };
    })()`);
    assert.ok(Math.abs(collapsedBack.gap - initial.gap) <= 2, `collapsing lane 1 restores compact gap (got ${collapsedBack.gap}px vs ${initial.gap}px)`);
  }));

  // Canvas-space length of every main edge that runs behind a card or an open branch, plus labels on top of one.
  const LANE_CONFLICTS = `(() => {
    const box = el => ({id:el.dataset.node || el.dataset.branch, x:el.offsetLeft, y:el.offsetTop, w:el.offsetWidth, h:el.offsetHeight});
    const boxes = [...document.querySelectorAll('.journey-node, .branch-region')].map(box);
    const main = new Set([...document.querySelectorAll('.journey-node:not(.branch-node)')].map(el => el.dataset.node));
    const found = [];
    for (const path of document.querySelectorAll('path.connection')) {
      const {from, to} = path.dataset;
      if (!main.has(from) || !main.has(to)) continue;
      for (const b of boxes) {
        let inside = 0;
        for (let at = 0; at <= path.getTotalLength(); at += 4) {
          const p = path.getPointAtLength(at);
          if (p.x > b.x + 4 && p.x < b.x + b.w - 4 && p.y > b.y + 4 && p.y < b.y + b.h - 4) inside += 4;
        }
        if (inside > 8) found.push(from + '->' + to + ' through ' + b.id + ' for ' + inside + 'px');
      }
    }
    for (const label of document.querySelectorAll('.edge-label')) {
      if (!main.has(label.dataset.from) || !main.has(label.dataset.to)) continue;
      const x = parseFloat(label.style.left), y = parseFloat(label.style.top), w = label.offsetWidth / 2, h = label.offsetHeight / 2;
      for (const b of boxes) if (x + w > b.x && x - w < b.x + b.w && y + h > b.y && y - h < b.y + b.h) found.push(label.textContent + ' over ' + b.id);
    }
    return found;
  })()`;

  test('edges between lanes go around an open branch, and a saved view follows its lane', () => withPage('/lanes/', {width:1400, height:900, reducedMotion:true}, async page => {
    await page.evaluate(`document.fonts.ready`);
    const toggle = async id => {
      await page.evaluate(`document.querySelector('#node-${id} .branch-trigger').click()`);
      await page.waitForSettle();
    };
    const triggerTop = id => page.evaluate(`document.querySelector('#node-${id} .branch-trigger').getBoundingClientRect().top`);
    assert.equal(await page.evaluate(`document.querySelector('#node-l2-a .screen-button').dataset.platform`), 'mobile', 'lane platform shapes its cards');
    assert.equal(await page.evaluate(`document.querySelector('#node-l1-a .screen-button').dataset.platform`), 'desktop-web');
    assert.deepEqual(await page.evaluate(LANE_CONFLICTS), [], 'collapsed lanes');
    const paths = `[...document.querySelectorAll('path.connection')].map(path => path.getAttribute('d')).join('|')`;
    const before = await page.evaluate(paths);

    await toggle('l1-a');
    assert.deepEqual(await page.evaluate(LANE_CONFLICTS), [], 'lane 1 branch open');
    await page.bringIntoView('#node-l2-a .branch-trigger');
    await page.waitForSettle();
    const seenAt = await triggerTop('l2-a');
    await toggle('l2-a');
    assert.deepEqual(await page.evaluate(LANE_CONFLICTS), [], 'both branches open');
    // Closing lane 1 pulls lane 2 up, so lane 2's saved view has to follow it.
    await toggle('l1-a');
    await toggle('l2-a');
    const restoredAt = await triggerTop('l2-a');
    assert.ok(Math.abs(restoredAt - seenAt) <= 1, `lane 2 trigger returns to ${seenAt} (got ${restoredAt})`);
    assert.equal(await page.evaluate(paths), before, 'collapsing restores every route');
  }));

  test('a journey without lanes keeps its main nodes where they were authored', () => withPage('/fixed/', {width:1400, height:900, reducedMotion:true}, async page => {
    await page.evaluate(`document.fonts.ready`);
    const tops = `[...document.querySelectorAll('.journey-node:not(.branch-node)')].map(el => el.style.top).join()`;
    const before = await page.evaluate(tops);
    await page.evaluate(`document.querySelector('#node-l1-a .branch-trigger').click()`);
    await page.waitFor(`!!document.querySelector('.branch-region[data-branch="l1-branch"]')`, 'branch expanded');
    assert.equal(await page.evaluate(tops), before);
  }));

  test('follows a data-theme set by the host page, and the system scheme when the host clears it', () => withPage('/', async page => {
    const state = `(() => ({
      pressed: document.querySelector('.journey-header .theme-option[aria-pressed="true"]')?.getAttribute('aria-label'),
      layer: document.querySelector('#node-overview img.is-active')?.dataset.layer,
      theme: document.documentElement.dataset.theme,
    }))()`;
    const layer = name => `document.querySelector('#node-overview img.is-active')?.dataset.layer === '${name}'`;
    await page.evaluate(`document.documentElement.dataset.theme = 'dark'`);
    await page.waitFor(layer('dark'), 'dark screenshots after the host set dark');
    assert.deepEqual(await page.evaluate(state), {pressed:'Dark', layer:'dark', theme:'dark'});
    await page.evaluate(`document.documentElement.dataset.theme = 'light'`);
    await page.waitFor(layer('light'), 'light screenshots after the host set light');
    assert.deepEqual(await page.evaluate(state), {pressed:'Light', layer:'light', theme:'light'});
    await page.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'dark'}]});
    await page.evaluate(`document.documentElement.removeAttribute('data-theme')`);
    await page.waitFor(`document.documentElement.dataset.theme === 'dark' && ${layer('dark')}`, 'the system scheme after the host cleared it');
    assert.deepEqual(await page.evaluate(state), {pressed:'Dark', layer:'dark', theme:'dark'});
  }));

  test('remembers only the theme the reader picks, not one the host page sets', () => withPage('/', async page => {
    const stored = `localStorage.getItem('journey-theme')`;
    const layer = name => `document.querySelector('#node-overview img.is-active')?.dataset.layer === '${name}'`;
    const pick = name => page.evaluate(`document.querySelector('.journey-header .theme-option[aria-label="${name}"]').click()`);
    const host = async name => {
      await page.evaluate(`document.documentElement.dataset.theme = '${name}'`);
      await page.waitFor(layer(name), `${name} screenshots after the host set ${name}`);
    };
    try {
      await page.evaluate(`localStorage.removeItem('journey-theme')`);
      await host('dark');
      assert.equal(await page.evaluate(stored), null, 'a host theme is not remembered');
      await pick('Light');
      await page.waitFor(layer('light'), 'light screenshots after the reader picked Light');
      assert.equal(await page.evaluate(stored), 'light');
      await pick('Dark');
      await page.waitFor(layer('dark'), 'dark screenshots after the reader picked Dark');
      await host('light');
      assert.equal(await page.evaluate(stored), 'dark', 'a host theme leaves the reader\'s choice alone');
      await page.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:'dark'}]});
      await page.evaluate(`localStorage.removeItem('journey-theme'); document.documentElement.removeAttribute('data-theme');`);
      await page.waitFor(layer('dark'), 'the system scheme after the host cleared it');
      assert.equal(await page.evaluate(stored), null, 'the system scheme is not remembered either');
      // The host sets the theme the reader just picked, before the animated switch has painted it.
      await host('light');
      await page.evaluate(`document.querySelector('.journey-header .theme-option[aria-label="Dark"]').click();
        document.documentElement.dataset.theme = 'dark';`);
      await page.waitFor(layer('dark'), 'dark screenshots after the reader and the host both chose dark');
      assert.equal(await page.evaluate(stored), 'dark', 'a pick survives a host theme that arrives mid-transition');
    } finally {
      await page.evaluate(`localStorage.removeItem('journey-theme')`);
    }
  }));
});
