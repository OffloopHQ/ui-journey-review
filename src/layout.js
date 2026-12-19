import path from 'node:path';
import { inspectImage } from './image.js';

const DEFAULT_MOBILE_W = 200;
const DEFAULT_DESKTOP_W = 440;
const DEFAULT_DECISION_W = 160;
const DEFAULT_TEXT_W = 220;
const SCREEN_BORDER_H = 2;
const DECISION_H = 76;
const TEXT_H = 88;
const SPINE_GAP = 104;
const LANE_GAP = 104;
const LANE_HEADER_W = 240;
const LANE_HEADER_GAP = 72;
const LANE_TRACK_BOTTOM = 24;
const LANE_TRACK_GAP = 14;
const LANE_EXIT_OFFSET = 16;
const LANE_EXIT_STEP = 8;
const LANE_CHANNEL_PAD = 14;
const LANE_CHANNEL_OFFSET = 22;
const BRANCH_COL_GAP = 56;
const BRANCH_LABELED_COL_GAP = 104;
const BRANCH_ROW_GAP = 60;
const BRANCH_LABELED_ROW_GAP = 76;
const BRANCH_PAD_X = 28;
const BRANCH_PAD_TOP = 36;
const BRANCH_PAD_BOTTOM = 28;
const BRANCH_SIBLING_GAP = 36;
const BRANCH_TOP_GAP = 88;
const BRANCH_LANE_STEP = 24;
const BRANCH_TRIGGER_TOP = 16;
const BRANCH_TRIGGER_GAP = 8;
const BRANCH_TRIGGER_H = 36;
const BRANCH_ENTRY_CLEARANCE = 8;
const CANVAS_PAD_X = 56;
const CANVAS_PAD_Y = 56;

const NARROW_CHARS = new Set("ilIjtfr.,;:'|![]()/\\ ");
const WIDE_CHARS = new Set('MWGOQDmw@%&#_→←×—–');

const PLATFORMS = new Set(['desktop-web', 'mobile']);
const NODE_ID = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * Identity helper for strongly typed Journey v2 specs in TypeScript / JSDoc.
 * @template T
 * @param {T} spec
 * @returns {T}
 */
export function defineJourney(spec) {
  return spec;
}

function charWidthUnits(ch, fontSize, weight = 400) {
  const code = ch.codePointAt(0) || 0;
  let factor = 56;
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    code >= 0x1f300
  ) {
    factor = 102;
  } else if (NARROW_CHARS.has(ch)) {
    factor = 42;
  } else if (WIDE_CHARS.has(ch)) {
    factor = 80;
  } else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57) || '+-=<>'.includes(ch)) {
    factor = 65;
  }
  const weightBoost = weight >= 500 ? 104 : 100;
  return Math.round(fontSize * factor * weightBoost);
}

function estimateTextWidthUnits(text, fontSize, weight = 400) {
  let width = 0;
  for (const ch of String(text || '')) {
    width += charWidthUnits(ch, fontSize, weight);
  }
  return width;
}

function ceilUnits(units) {
  return Math.floor((units + 9999) / 10000);
}

function estimateTextLines(text, maxWidth, fontSize, weight = 400) {
  const raw = String(text || '');
  if (!raw) return 1;
  const limit = Math.round(Math.max(40, maxWidth) * 10000);
  const spaceW = charWidthUnits(' ', fontSize, weight);
  let totalLines = 0;
  for (const paragraph of raw.split('\n')) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      totalLines += 1;
      continue;
    }
    let paraLines = 1;
    let curW = 0;
    for (const word of trimmed.split(/\s+/)) {
      const wordW = estimateTextWidthUnits(word, fontSize, weight);
      if (curW > 0 && curW + spaceW + wordW <= limit) {
        curW += spaceW + wordW;
      } else {
        if (curW > 0) paraLines += 1;
        if (wordW <= limit) {
          curW = wordW;
        } else {
          const extra = Math.floor((wordW + limit - 1) / limit) - 1;
          paraLines += extra;
          curW = wordW - extra * limit;
        }
      }
    }
    totalLines += paraLines;
  }
  return Math.max(1, totalLines);
}

function estimateEdgeLabelSize(label) {
  const lines = String(label || '').split('\n');
  const maxLineUnits = Math.max(0, ...lines.map(line => estimateTextWidthUnits(line, 12, 400)));
  return {
    width: ceilUnits(maxLineUnits) + 16,
    height: Math.floor((lines.length * 174 + 9) / 10) + 8,
  };
}

function edgeGapForLabel(label, baseGap) {
  if (!label) return baseGap;
  const { width } = estimateEdgeLabelSize(label);
  return Math.max(baseGap, width + 40);
}

function rowGapForLabel(label) {
  return label
    ? Math.max(estimateEdgeLabelSize(label).height * 2 + 28, BRANCH_LABELED_ROW_GAP)
    : BRANCH_ROW_GAP;
}

function horizontalLabelY(lineY, label) {
  const { height } = estimateEdgeLabelSize(label);
  return lineY - Math.ceil(height / 2) - 7;
}

function estimateScreenHeight(screen, width, node = null, { isBranch = false } = {}) {
  const v = screen?.variants?.light;
  const aspect = v?.width && v?.height ? v.height / v.width : (screen?.platform === 'mobile' ? 2.15 : 0.64);
  const titleLines = estimateTextLines(node?.title || '', width, 13, 500);
  const versionSuffix = screen?.historical && screen?.versionLabel ? ` · ${screen.versionLabel}` : '';
  const stateText = `${node?.state || ''}${versionSuffix}`;
  const stateLines = stateText ? estimateTextLines(stateText, width, 11, 400) : 1;
  const titleH = titleLines * 19 + 4;
  const stateMin = isBranch ? 40 : 24;
  const stateH = Math.max(stateMin, stateLines * 17) + 22;
  return titleH + stateH + Math.round(width * aspect) + SCREEN_BORDER_H;
}

function defaultWidthForNode(node, screens, defaultPlatform) {
  if (node.width) return node.width;
  if (node.kind === 'decision') return DEFAULT_DECISION_W;
  if (node.kind === 'text') return DEFAULT_TEXT_W;
  const screen = screens[node.screen];
  const platform = node.platform ?? screen?.platform ?? defaultPlatform ?? 'desktop-web';
  return platform === 'mobile' ? DEFAULT_MOBILE_W : DEFAULT_DESKTOP_W;
}

function estimateNodeHeight(node, screens, width, { isBranch = false } = {}) {
  if (node.kind === 'decision') {
    const lines = estimateTextLines(node.title || '', Math.max(40, width - 36), 13, 500);
    return Math.max(DECISION_H, lines * 19 + 24);
  }
  if (node.kind === 'text') {
    const titleLines = estimateTextLines(node.title || '', Math.max(40, width - 24), 13, 500);
    const state = node.state || '';
    const stateLines = state ? estimateTextLines(state, Math.max(40, width - 24), 12, 400) : 0;
    return Math.max(TEXT_H, 38 + titleLines * 19 + (stateLines ? 4 + stateLines * 18 : 0));
  }
  return estimateScreenHeight(screens[node.screen], width, node, { isBranch });
}

function estimateBranchTriggersHeight(actions, nodeWidth) {
  if (!actions || actions.length === 0) return 0;
  const rows = [];
  let curW = 0;
  let curH = 0;
  const textMaxW = Math.max(40, nodeWidth - 46);
  for (const action of actions) {
    const lines = String(action || '').split('\n');
    const maxLineUnits = Math.max(0, ...lines.map(line => estimateTextWidthUnits(line, 12, 500)));
    const pillW = Math.min(nodeWidth, ceilUnits(maxLineUnits) + 46);
    const pillLines = estimateTextLines(action, textMaxW, 12, 500);
    const pillH = Math.max(BRANCH_TRIGGER_H, pillLines * 17 + 12);
    if (curW > 0 && curW + BRANCH_TRIGGER_GAP + pillW > nodeWidth) {
      rows.push(curH);
      curW = pillW;
      curH = pillH;
    } else {
      curW = curW === 0 ? pillW : curW + BRANCH_TRIGGER_GAP + pillW;
      curH = Math.max(curH, pillH);
    }
  }
  if (curH > 0) rows.push(curH);
  return (
    BRANCH_TRIGGER_TOP +
    rows.reduce((sum, h) => sum + h, 0) +
    Math.max(0, rows.length - 1) * BRANCH_TRIGGER_GAP
  );
}

async function hydrateScreens(rawScreens, { baseDir, defaultProvenance }) {
  const screens = {};
  for (const [key, screen] of Object.entries(rawScreens || {})) {
    const variants = {};
    for (const theme of ['light', 'dark']) {
      const raw = screen.variants?.[theme];
      if (!raw) throw new Error(`${key}: missing ${theme} variant`);
      let width = raw.width;
      let height = raw.height;
      let sha256 = raw.sha256;
      if (baseDir && (!width || !height || !sha256)) {
        const info = await inspectImage(path.resolve(baseDir, raw.src));
        width = width ?? info.width;
        height = height ?? info.height;
        sha256 = sha256 ?? info.sha256;
      }
      const provenance = {
        ...(defaultProvenance || {}),
        ...(raw.provenance || {}),
        theme,
      };
      variants[theme] = {
        src: raw.src,
        width,
        height,
        sha256,
        provenance,
      };
    }
    const { variants: _ignored, ...rest } = screen;
    screens[key] = { ...rest, variants };
  }
  return screens;
}

function routeBranchEdge(
  fromItem,
  toItem,
  {
    isFromSpine = false,
    isToSpine = false,
    fromRow = 0,
    toRow = 0,
    branchBounds = null,
    rowGutterY = null,
    toHasBranches = false,
    laneY = undefined,
    retY = undefined,
    label = '',
  } = {},
) {
  const fromNode = fromItem.node;
  const fromH = fromItem.height;
  const toNode = toItem.node;
  const toH = toItem.height;

  if (isFromSpine) {
    const ax = Math.round(fromNode.x + fromNode.width / 2);
    const ay = fromNode.y + (fromItem.totalHeight ?? fromH) + BRANCH_ENTRY_CLEARANCE;
    const bx = Math.round(toNode.x + toNode.width / 2);
    const boxY = branchBounds?.y ?? toNode.y;
    const by = toRow === 0 ? boxY : toNode.y;
    const defaultMid = Math.round((ay + boxY) / 2);
    const midY =
      laneY !== undefined && boxY > ay + 40
        ? Math.min(boxY - 20, Math.max(ay + 20, laneY))
        : defaultMid;
    if (toRow > 0 && branchBounds) {
      const sideX = ax <= branchBounds.x + branchBounds.width / 2
        ? branchBounds.x - 14
        : branchBounds.x + branchBounds.width + 14;
      const gutterY = rowGutterY ?? Math.round((boxY + by) / 2);
      const points = ax === sideX
        ? [[ax, ay], [ax, gutterY], [bx, gutterY], [bx, by]]
        : [[ax, ay], [ax, midY], [sideX, midY], [sideX, gutterY], [bx, gutterY], [bx, by]];
      const labelAt = ax !== sideX && Math.abs(ax - sideX) >= Math.abs(sideX - bx)
        ? [Math.round((ax + sideX) / 2), horizontalLabelY(midY, label)]
        : [Math.round((sideX + bx) / 2), horizontalLabelY(gutterY, label)];
      return { points, labelAt };
    }
    const points = ax === bx ? [[ax, ay], [bx, by]] : [[ax, ay], [ax, midY], [bx, midY], [bx, by]];
    const labelY = laneY !== undefined && boxY > ay + 40 ? horizontalLabelY(midY, label) : defaultMid;
    const labelAt = [Math.round((ax + bx) / 2), ax === bx ? labelY : horizontalLabelY(midY, label)];
    return { points, labelAt };
  }

  if (isToSpine && branchBounds) {
    const ax = Math.round(fromNode.x + fromNode.width / 2);
    const ay = fromNode.y;
    const bxCenter = Math.round(toNode.x + toNode.width / 2);
    const leftX = branchBounds.x - 14;
    const rightX = branchBounds.x + branchBounds.width + 14;
    const sideX =
      Math.abs(ax - leftX) + Math.abs(leftX - bxCenter) <= Math.abs(ax - rightX) + Math.abs(rightX - bxCenter)
        ? leftX
        : rightX;
    const bx = toHasBranches ? bxCenter + (sideX <= bxCenter ? -18 : 18) : bxCenter;
    const by = toNode.y + (toItem.totalHeight ?? toH) + BRANCH_ENTRY_CLEARANCE;
    const laneRetY = retY !== undefined && branchBounds.y > by + 32
      ? Math.max(by + 20, retY)
      : (branchBounds.y > by + 32 ? branchBounds.y - 20 : Math.round((ay + by) / 2));
    const escapeY = fromRow > 0
      ? (rowGutterY ?? Math.round((fromNode.y - BRANCH_ROW_GAP + fromNode.y) / 2))
      : branchBounds.y + 52;
    const points = [[ax, ay], [ax, escapeY], [sideX, escapeY], [sideX, laneRetY], [bx, laneRetY], [bx, by]];
    const labelAt = fromRow > 0 && Math.abs(ax - sideX) >= Math.abs(sideX - bx)
      ? [Math.round((ax + sideX) / 2), escapeY]
      : [Math.round((sideX + bx) / 2), laneRetY];
    return { points, labelAt };
  }

  const overlapTop = Math.max(fromNode.y, toNode.y);
  const overlapBot = Math.min(fromNode.y + fromH, toNode.y + toH);
  if (overlapTop < overlapBot && (fromNode.x + fromNode.width <= toNode.x || toNode.x + toNode.width <= fromNode.x)) {
    const midY = Math.round((overlapTop + overlapBot) / 2);
    const [x1, x2] = fromNode.x + fromNode.width <= toNode.x
      ? [fromNode.x + fromNode.width, toNode.x]
      : [fromNode.x, toNode.x + toNode.width];
    return {
      points: [[x1, midY], [x2, midY]],
      labelAt: [Math.round((x1 + x2) / 2), horizontalLabelY(midY, label)],
    };
  }

  if (toNode.y + toH <= fromNode.y) {
    const ax = Math.round(fromNode.x + fromNode.width / 2);
    const ay = fromNode.y;
    const bx = Math.round(toNode.x + toNode.width / 2);
    const by = toNode.y + (toItem.totalHeight ?? toH);
    const gutterTop = Math.max(by, toItem.rowBottom ?? by);
    const midY = Math.round((ay + gutterTop) / 2);
    const points = ax === bx ? [[ax, ay], [bx, by]] : [[ax, ay], [ax, midY], [bx, midY], [bx, by]];
    return { points, labelAt: [Math.round((ax + bx) / 2), midY] };
  }

  const ax = Math.round(fromNode.x + fromNode.width / 2);
  const ay = fromNode.y + fromH;
  const bx = Math.round(toNode.x + toNode.width / 2);
  const by = toNode.y;
  const gutterTop = Math.max(ay, fromItem.rowBottom ?? ay);
  const midY = Math.round((gutterTop + by) / 2);
  const points = ax === bx ? [[ax, ay], [bx, by]] : [[ax, ay], [ax, midY], [bx, midY], [bx, by]];
  return { points, labelAt: [Math.round((ax + bx) / 2), midY] };
}

function layoutLane({
  spineSpec,
  rawMainEdges,
  extraEdges = [],
  laneBranches,
  foreignSpineIds = null,
  screens,
  defaultPlatform,
  startX,
  startY,
  spineGap,
  maxBranchCols,
  headerSpec = null,
  headerX = CANVAS_PAD_X,
}) {
  const actionsBySpineId = new Map();
  for (const branch of laneBranches) {
    const list = actionsBySpineId.get(branch.from) || [];
    list.push(branch.action || '');
    actionsBySpineId.set(branch.from, list);
  }

  // Measure spine card heights for horizontal alignment, plus wrapped branch trigger heights below cards.
  const measuredSpine = spineSpec.map(node => {
    const width = defaultWidthForNode(node, screens, defaultPlatform);
    const cardHeight = estimateNodeHeight(node, screens, width, { isBranch: false });
    const triggersHeight = node.kind === 'screen'
      ? estimateBranchTriggersHeight(actionsBySpineId.get(node.id) || [], width)
      : 0;
    return { node, width, cardHeight, totalHeight: cardHeight + triggersHeight };
  });

  let headerW = 0;
  let headerH = 0;
  if (headerSpec) {
    headerW = defaultWidthForNode(headerSpec, screens, defaultPlatform);
    headerH = estimateNodeHeight(headerSpec, screens, headerW, { isBranch: false });
  }

  const maxSpineH = Math.max(...measuredSpine.map(m => m.cardHeight), ...(headerSpec ? [headerH] : []));
  const spineCenterY = startY + Math.round(maxSpineH / 2);

  const placedSpine = [];
  const laneBodyNodes = [];
  const spineById = new Map();
  let placedHeader = null;
  if (headerSpec) {
    const hx = headerSpec.x ?? headerX;
    const hy = headerSpec.y ?? Math.max(startY, spineCenterY - Math.round(headerH / 2));
    placedHeader = { ...headerSpec, x: hx, y: hy, width: headerW };
    placedSpine.push(placedHeader);
    spineById.set(placedHeader.id, { node: placedHeader, height: headerH, totalHeight: headerH });
  }

  let cursorX = startX;
  for (let i = 0; i < measuredSpine.length; i++) {
    const item = measuredSpine[i];
    const x = item.node.x ?? cursorX;
    const y = item.node.y ?? Math.max(startY, spineCenterY - Math.round(item.cardHeight / 2));
    const placed = {
      ...item.node,
      x,
      y,
      width: item.width,
    };
    placedSpine.push(placed);
    laneBodyNodes.push(placed);
    spineById.set(placed.id, { node: placed, height: item.cardHeight, totalHeight: item.totalHeight });

    let stepGap = spineGap;
    if (i < measuredSpine.length - 1) {
      const nextNode = measuredSpine[i + 1].node;
      if (!Array.isArray(rawMainEdges) && item.node.nextLabel) {
        stepGap = edgeGapForLabel(item.node.nextLabel, spineGap);
      }
      for (const edge of [...(Array.isArray(rawMainEdges) ? rawMainEdges : []), ...extraEdges]) {
        if (
          edge.label &&
          ((edge.from === item.node.id && edge.to === nextNode.id) ||
            (edge.from === nextNode.id && edge.to === item.node.id))
        ) {
          stepGap = Math.max(stepGap, edgeGapForLabel(edge.label, spineGap));
        }
      }
    }
    cursorX = x + item.width + stepGap;
  }

  // Route main-spine edges: explicit edges if provided, else sequential links along spine.
  const spineEdges = [];
  if (placedHeader && laneBodyNodes.length > 0) {
    const hasExplicitHeaderEdge =
      [...(Array.isArray(rawMainEdges) ? rawMainEdges : []), ...extraEdges].some(edge => edge.from === placedHeader.id);
    if (!hasExplicitHeaderEdge) {
      const firstNode = laneBodyNodes[0];
      spineEdges.push({
        from: placedHeader.id,
        to: firstNode.id,
        points: [[placedHeader.x + placedHeader.width, spineCenterY], [firstNode.x, spineCenterY]],
      });
    }
  }

  // A top-level edge between consecutive nodes replaces their automatic link instead of doubling it.
  const replacedLinks = new Set();
  if (Array.isArray(rawMainEdges)) {
    for (const edge of rawMainEdges) {
      if (Array.isArray(edge.points) && edge.points.length >= 2) {
        spineEdges.push(edge);
        continue;
      }
      const from = spineById.get(edge.from);
      const to = spineById.get(edge.to);
      if (!from || !to) throw new Error(`Edge references unknown node: ${edge.from} -> ${edge.to}`);
      const x1 = from.node.x + from.node.width;
      const x2 = to.node.x;
      const overlapTop = Math.max(from.node.y, to.node.y);
      const overlapBot = Math.min(from.node.y + from.height, to.node.y + to.height);
      const y = overlapTop < overlapBot ? Math.round((overlapTop + overlapBot) / 2) : spineCenterY;
      const built = {
        ...edge,
        points: [[x1, y], [x2, y]],
      };
      if (edge.label && !edge.labelAt) {
        built.labelAt = [Math.round((x1 + x2) / 2), horizontalLabelY(y, edge.label)];
      }
      spineEdges.push(built);
    }
  } else {
    for (let i = 0; i < laneBodyNodes.length - 1; i++) {
      const a = laneBodyNodes[i];
      const b = laneBodyNodes[i + 1];
      const x1 = a.x + a.width;
      const x2 = b.x;
      const y = spineCenterY;
      const override = extraEdges.find(edge => edge.from === a.id && edge.to === b.id);
      if (override) replacedLinks.add(override);
      if (Array.isArray(override?.points) && override.points.length >= 2) {
        spineEdges.push(override);
        continue;
      }
      const label = override?.label || a.nextLabel;
      const edge = { ...(override || {}), from: a.id, to: b.id, points: [[x1, y], [x2, y]] };
      if (label) {
        edge.label = label;
        edge.labelAt = override?.labelAt ?? [Math.round((x1 + x2) / 2), horizontalLabelY(y, label)];
      }
      spineEdges.push(edge);
    }
  }
  for (const edge of extraEdges) {
    if (replacedLinks.has(edge)) continue;
    if (Array.isArray(edge.points) && edge.points.length >= 2) {
      spineEdges.push(edge);
      continue;
    }
    const routed = routeSameLaneEdge(spineById.get(edge.from), spineById.get(edge.to), {
      srcHasBranches: (actionsBySpineId.get(edge.from) || []).length > 0,
      dstHasBranches: (actionsBySpineId.get(edge.to) || []).length > 0,
      label: edge.label || '',
    });
    const built = { ...edge, points: routed.points };
    if (edge.label && !edge.labelAt) built.labelAt = routed.labelAt;
    spineEdges.push(built);
  }

  // Strip helper-only `nextLabel` if present.
  const cleanSpineNodes = placedSpine.map(({ nextLabel: _n, ...rest }) => rest);

  // Place collapsible branches below the main spine (clearing all trigger pills and separating origin lanes).
  const spineBottom = Math.max(...placedSpine.map(n => n.y + spineById.get(n.id).totalHeight));
  const originLaneById = new Map();
  let maxEntryLabelH = 0;
  let maxReturnLabelH = 0;
  for (const branch of laneBranches) {
    const branchNodeIds = new Set((branch.nodes || []).map(n => n.id));
    if (branch.from && !originLaneById.has(branch.from)) originLaneById.set(branch.from, originLaneById.size);
    for (const edge of branch.edges || []) {
      if (spineById.has(edge.from) && !branchNodeIds.has(edge.from)) {
        if (!originLaneById.has(edge.from)) originLaneById.set(edge.from, originLaneById.size);
        if (edge.label) maxEntryLabelH = Math.max(maxEntryLabelH, estimateEdgeLabelSize(edge.label).height);
      } else if (spineById.has(edge.to) && branchNodeIds.has(edge.from) && edge.label) {
        maxReturnLabelH = Math.max(maxReturnLabelH, estimateEdgeLabelSize(edge.label).height);
      }
    }
  }
  const laneStep = maxEntryLabelH > 0 ? Math.max(BRANCH_LANE_STEP, maxEntryLabelH + 18) : BRANCH_LANE_STEP;
  const lane0Offset = maxEntryLabelH > 0 ? Math.max(42, maxEntryLabelH + BRANCH_ENTRY_CLEARANCE + 18) : 42;
  const laneCount = originLaneById.size;
  const retOffset = maxReturnLabelH > 0 ? Math.max(20, Math.ceil(maxReturnLabelH / 2) + 12) : 20;
  const returnClearance = maxReturnLabelH > 0 ? Math.max(46, retOffset + Math.ceil(maxReturnLabelH / 2) + 16) : 46;
  const branchTopGap = Math.max(
    BRANCH_TOP_GAP + Math.max(0, laneCount - 1) * laneStep,
    lane0Offset + Math.max(0, laneCount - 1) * laneStep + returnClearance,
  );
  const branchTopY = spineBottom + branchTopGap;
  const retY = branchTopY - retOffset;
  const placedBranches = [];
  let minAllowedBoxX = headerSpec ? startX : CANVAS_PAD_X;
  const spineMaxX = Math.max(...placedSpine.map(n => n.x + n.width));

  for (const branch of laneBranches) {
    const anchor = spineById.get(branch.from);
    if (!anchor) throw new Error(`Branch ${branch.id} references unknown spine screen: ${branch.from}`);

    const branchNodesSpec = branch.nodes || [];
    if (!branchNodesSpec.length) throw new Error(`Branch ${branch.id} requires at least one node`);
    const measured = branchNodesSpec.map(n => {
      const width = defaultWidthForNode(n, screens, defaultPlatform);
      const height = estimateNodeHeight(n, screens, width, { isBranch: true });
      return { node: n, width, height };
    });

    const rawBranchEdges = branch.edges;
    const hasBranchLabels =
      branchNodesSpec.some(n => Boolean(n.nextLabel)) ||
      (Array.isArray(rawBranchEdges) && rawBranchEdges.some(e => Boolean(e.label)));
    const baseColGap = hasBranchLabels ? BRANCH_LABELED_COL_GAP : BRANCH_COL_GAP;

    const cols = Math.min(measured.length, branch.cols ?? maxBranchCols ?? 3);
    const colWidths = Array.from({ length: cols }, () => 0);
    const rows = Math.ceil(measured.length / cols);
    const rowHeights = Array.from({ length: rows }, () => 0);
    const gridPosById = new Map();

    measured.forEach((m, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      colWidths[c] = Math.max(colWidths[c], m.width);
      rowHeights[r] = Math.max(rowHeights[r], m.height);
      gridPosById.set(m.node.id, { c, r });
    });

    const colGaps = Array.from({ length: Math.max(0, cols - 1) }, () => baseColGap);
    const rowGaps = Array.from({ length: Math.max(0, rows - 1) }, () => BRANCH_ROW_GAP);
    let wrapLabelMinW = 0;

    if (Array.isArray(rawBranchEdges) && rawBranchEdges.length > 0) {
      for (const edge of rawBranchEdges) {
        const p1 = gridPosById.get(edge.from);
        const p2 = gridPosById.get(edge.to);
        if (!p2) {
          if (p1 && p1.r > 0 && rowGaps[p1.r - 1] !== undefined) {
            rowGaps[p1.r - 1] = Math.max(rowGaps[p1.r - 1], rowGapForLabel(edge.label));
            if (edge.label) wrapLabelMinW = Math.max(wrapLabelMinW, estimateEdgeLabelSize(edge.label).width + 24);
          }
          continue;
        }
        if (!p1) {
          if (p2.r > 0 && rowGaps[p2.r - 1] !== undefined) {
            rowGaps[p2.r - 1] = Math.max(rowGaps[p2.r - 1], rowGapForLabel(edge.label));
            if (edge.label) wrapLabelMinW = Math.max(wrapLabelMinW, estimateEdgeLabelSize(edge.label).width + 24);
          }
          continue;
        }
        if (p1.r === p2.r && Math.abs(p1.c - p2.c) === 1 && edge.label) {
          const c = Math.min(p1.c, p2.c);
          colGaps[c] = Math.max(colGaps[c], edgeGapForLabel(edge.label, baseColGap));
        } else if (p1.r !== p2.r) {
          const minR = Math.min(p1.r, p2.r);
          const maxR = Math.max(p1.r, p2.r);
          if (maxR - minR === 1) {
            rowGaps[minR] = Math.max(rowGaps[minR], rowGapForLabel(edge.label));
          }
          if (edge.label) wrapLabelMinW = Math.max(wrapLabelMinW, estimateEdgeLabelSize(edge.label).width + 24);
        }
      }
    } else {
      for (let idx = 0; idx < measured.length - 1; idx++) {
        const r1 = Math.floor(idx / cols);
        const r2 = Math.floor((idx + 1) / cols);
        const c1 = idx % cols;
        const label = measured[idx].node.nextLabel;
        if (r1 === r2 && c1 < cols - 1) {
          if (label) colGaps[c1] = Math.max(colGaps[c1], edgeGapForLabel(label, baseColGap));
        } else if (r2 === r1 + 1) {
          rowGaps[r1] = Math.max(rowGaps[r1], rowGapForLabel(label));
          if (label) wrapLabelMinW = Math.max(wrapLabelMinW, estimateEdgeLabelSize(label).width + 24);
        }
      }
    }

    const innerW = colWidths.reduce((sum, w) => sum + w, 0) + colGaps.reduce((sum, g) => sum + g, 0);
    const innerH = rowHeights.reduce((sum, h) => sum + h, 0) + rowGaps.reduce((sum, g) => sum + g, 0);
    const boxW = Math.max(innerW + BRANCH_PAD_X * 2, wrapLabelMinW);
    const boxH = innerH + BRANCH_PAD_TOP + BRANCH_PAD_BOTTOM;
    const sidePad = Math.max(BRANCH_PAD_X, Math.ceil((wrapLabelMinW - innerW) / 2));

    const desiredBoxX = Math.max(CANVAS_PAD_X, anchor.node.x - BRANCH_PAD_X);
    const boxX = Math.max(desiredBoxX, minAllowedBoxX);
    const boxY = branchTopY;
    minAllowedBoxX = boxX + boxW + BRANCH_SIBLING_GAP;

    const colX = [boxX + sidePad];
    for (let c = 0; c < cols - 1; c++) colX.push(colX[c] + colWidths[c] + colGaps[c]);
    const rowY = [boxY + BRANCH_PAD_TOP];
    for (let r = 0; r < rows - 1; r++) rowY.push(rowY[r] + rowHeights[r] + rowGaps[r]);

    const nodes = [];
    const branchNodeById = new Map();
    measured.forEach((m, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      const nx = colX[c];
      const ny = rowY[r];
      const placed = { ...m.node, x: m.node.x ?? nx, y: m.node.y ?? ny, width: m.width };
      nodes.push(placed);
      branchNodeById.set(placed.id, {
        node: placed,
        height: m.height,
        rowBottom: rowY[r] + rowHeights[r],
      });
    });

    const bounds = branch.bounds ?? { x: boxX, y: boxY, width: boxW, height: boxH };
    const laneForOrigin = id => spineBottom + lane0Offset + (originLaneById.get(id) ?? 0) * laneStep;
    const edges = [];
    if (Array.isArray(rawBranchEdges) && rawBranchEdges.length > 0) {
      for (const edge of rawBranchEdges) {
        if (Array.isArray(edge.points) && edge.points.length >= 2) {
          edges.push(edge);
          continue;
        }
        const fromSpine = spineById.get(edge.from);
        const from = branchNodeById.get(edge.from) || fromSpine;
        const to = branchNodeById.get(edge.to) || spineById.get(edge.to);
        if ((!from && foreignSpineIds?.has(edge.from)) || (!to && foreignSpineIds?.has(edge.to))) {
          throw new Error(`Branch ${branch.id} edge crosses lanes: ${edge.from} -> ${edge.to}; branch edges without points must stay inside their own lane`);
        }
        if (!from || !to) throw new Error(`Branch ${branch.id} edge references unknown node: ${edge.from} -> ${edge.to}`);
        const isFromSpine = Boolean(fromSpine && !branchNodeById.has(edge.from));
        const toSpine = spineById.get(edge.to);
        const isToSpine = Boolean(toSpine && !branchNodeById.has(edge.to));
        const fromGrid = gridPosById.get(edge.from);
        const toGrid = gridPosById.get(edge.to);
        const fromRow = fromGrid?.r ?? 0;
        const toRow = toGrid?.r ?? 0;
        const gutterRow = isToSpine ? fromRow : toRow;
        const rowGutterY = gutterRow > 0
          ? rowY[gutterRow] - Math.round((rowGaps[gutterRow - 1] ?? BRANCH_ROW_GAP) / 2)
          : null;
        const routed = routeBranchEdge(from, to, {
          isFromSpine,
          isToSpine,
          fromRow,
          toRow,
          branchBounds: bounds,
          rowGutterY,
          toHasBranches: isToSpine && (actionsBySpineId.get(edge.to) || []).length > 0,
          laneY: isFromSpine ? laneForOrigin(edge.from) : undefined,
          retY: isToSpine ? retY : undefined,
          label: edge.label || '',
        });
        const built = { ...edge, points: routed.points };
        if (edge.label && !edge.labelAt) built.labelAt = routed.labelAt;
        edges.push(built);
      }
    } else if (nodes.length > 0) {
      const entry = routeBranchEdge(anchor, branchNodeById.get(nodes[0].id), {
        isFromSpine: true,
        toRow: 0,
        branchBounds: bounds,
        laneY: laneForOrigin(branch.from),
      });
      edges.push({ from: branch.from, to: nodes[0].id, points: entry.points });
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const routed = routeBranchEdge(branchNodeById.get(a.id), branchNodeById.get(b.id), {
          label: a.nextLabel || '',
        });
        const edge = { from: a.id, to: b.id, points: routed.points };
        if (a.nextLabel) {
          edge.label = a.nextLabel;
          edge.labelAt = routed.labelAt;
        }
        edges.push(edge);
      }
    }

    const cleanBranchNodes = nodes.map(({ nextLabel: _n, ...rest }) => rest);
    const { cols: _c, ...restBranch } = branch;
    placedBranches.push({
      ...restBranch,
      bounds,
      nodes: cleanBranchNodes,
      edges,
    });
  }

  return {
    nodes: cleanSpineNodes,
    edges: spineEdges,
    branches: placedBranches,
    spineById,
    actionsBySpineId,
    spineMaxX,
    spineBottom,
  };
}

function routeSameLaneEdge(src, dst, { srcHasBranches = false, dstHasBranches = false, label = '' } = {}) {
  const overlapTop = Math.max(src.node.y, dst.node.y);
  const overlapBot = Math.min(src.node.y + src.height, dst.node.y + dst.height);
  if (overlapTop < overlapBot) {
    const y = Math.round((overlapTop + overlapBot) / 2);
    const [x1, x2] =
      src.node.x + src.node.width <= dst.node.x
        ? [src.node.x + src.node.width, dst.node.x]
        : [src.node.x, dst.node.x + dst.node.width];
    return {
      points: [[x1, y], [x2, y]],
      labelAt: [Math.round((x1 + x2) / 2), horizontalLabelY(y, label)],
    };
  }

  const ax = Math.round(src.node.x + src.node.width / 2);
  const bx = Math.round(dst.node.x + dst.node.width / 2);
  if (dst.node.y >= src.node.y + src.height) {
    const ay = src.node.y + (srcHasBranches ? src.totalHeight + BRANCH_ENTRY_CLEARANCE : src.height);
    const by = dst.node.y;
    const midY = Math.round((ay + by) / 2);
    return {
      points: ax === bx ? [[ax, ay], [bx, by]] : [[ax, ay], [ax, midY], [bx, midY], [bx, by]],
      labelAt: [Math.round((ax + bx) / 2), ax === bx ? midY : horizontalLabelY(midY, label)],
    };
  }

  const ay = src.node.y;
  const by = dst.node.y + (dstHasBranches ? dst.totalHeight + BRANCH_ENTRY_CLEARANCE : dst.height);
  const midY = Math.round((ay + by) / 2);
  return {
    points: ax === bx ? [[ax, ay], [bx, by]] : [[ax, ay], [ax, midY], [bx, midY], [bx, by]],
    labelAt: [Math.round((ax + bx) / 2), ax === bx ? midY : horizontalLabelY(midY, label)],
  };
}

/** Vertical x that clears every `[left, right]` obstacle with the least sideways travel between `ax` and `bx`. */
function laneChannelX(ax, bx, obstacles) {
  const isClear = x =>
    x >= 8 && obstacles.every(([left, right]) => x <= left - LANE_CHANNEL_PAD || x >= right + LANE_CHANNEL_PAD);
  const candidates = [ax, bx, ...obstacles.flatMap(([left, right]) => [left - LANE_CHANNEL_OFFSET, right + LANE_CHANNEL_OFFSET])];
  let best = null;
  let bestCost = Infinity;
  for (const x of candidates) {
    const cost = Math.abs(ax - x) + Math.abs(x - bx);
    if (cost < bestCost && isClear(x)) {
      best = x;
      bestCost = cost;
    }
  }
  return best;
}

/**
 * Route between lanes through the gutters only: leave the upper card, pass any lanes in between in a
 * clear vertical channel, and turn on this edge's own track in the gutter above the lower lane.
 */
function routeCrossLaneEdge(cross, lanes, usedChannels) {
  const { edge, upper, lower, downward, track, exit } = cross;
  const upperItem = lanes[upper].spineById.get(downward ? edge.from : edge.to);
  const lowerItem = lanes[lower].spineById.get(downward ? edge.to : edge.from);
  const hasTriggers = (lanes[upper].actionsBySpineId.get(upperItem.node.id) || []).length > 0;
  const ax = Math.round(upperItem.node.x + upperItem.node.width / 2);
  const bx = Math.round(lowerItem.node.x + lowerItem.node.width / 2);
  const ay = upperItem.node.y + (hasTriggers ? upperItem.totalHeight + BRANCH_ENTRY_CLEARANCE : upperItem.height);
  const obstacles = [];
  for (let k = upper + 1; k < lower; k++) {
    for (const node of lanes[k].nodes) obstacles.push([Math.round(node.x), Math.round(node.x + node.width)]);
  }
  for (const used of usedChannels) {
    if (used.upper < lower && upper < used.lower) obstacles.push([used.x, used.x]);
  }
  const cx = lower - upper === 1 ? ax : laneChannelX(ax, bx, obstacles);
  if (cx !== ax) usedChannels.push({ x: cx, upper, lower });
  const exitY = lanes[upper].spineBottom + exit;
  const trackY = lanes[lower].top - track;
  const points = [[ax, ay]];
  if (cx !== ax) points.push([ax, exitY], [cx, exitY]);
  if (cx !== bx) points.push([cx, trackY], [bx, trackY]);
  points.push([bx, lowerItem.node.y]);
  if (!downward) points.reverse();
  const labelAt =
    cx !== bx
      ? [Math.round((cx + bx) / 2), horizontalLabelY(trackY, edge.label)]
      : [bx, trackY - Math.ceil(estimateEdgeLabelSize(edge.label).height / 2)];
  return { points, labelAt };
}

function laneHeaderId(lane, laneIdx) {
  return lane.headerId || (lane.id ? `${lane.id}-header` : `lane-${laneIdx + 1}-header`);
}

function validateLane(lane, laneIdx) {
  const name = `Lane ${laneIdx + 1}`;
  if (!lane || typeof lane !== 'object' || !Array.isArray(lane.nodes) || !lane.nodes.length) {
    throw new Error(`${name} requires at least one node`);
  }
  if (lane.title != null && typeof lane.title !== 'string') throw new Error(`${name} title must be text`);
  if (lane.platform != null && !PLATFORMS.has(lane.platform)) {
    throw new Error(`${name} platform must be desktop-web or mobile`);
  }
  if (lane.headerWidth != null && !(Number.isFinite(lane.headerWidth) && lane.headerWidth > 0)) {
    throw new Error(`${name} headerWidth must be a positive number`);
  }
  if (lane.title && !NODE_ID.test(laneHeaderId(lane, laneIdx))) {
    throw new Error(`${name} header needs a CSS-safe node ID, not "${laneHeaderId(lane, laneIdx)}"; change the lane id or set headerId`);
  }
}

/**
 * Compute non-overlapping spine, lane, edge, and branch coordinates and hydrate screenshot dimensions & SHA-256.
 * @param {Record<string, any>} spec
 * @param {{ baseDir?: string, defaultProvenance?: Record<string, any>, spineGap?: number, laneGap?: number, maxBranchCols?: number }} [options]
 */
export async function layoutJourney(spec, options = {}) {
  const spineGap = options.spineGap ?? SPINE_GAP;
  const laneGap = options.laneGap ?? LANE_GAP;
  const defaultPlatform = spec.platform ?? 'desktop-web';
  const defaultProvenance =
    spec.defaultProvenance || options.defaultProvenance
      ? { ...(spec.defaultProvenance || {}), ...(options.defaultProvenance || {}) }
      : undefined;
  const screens = await hydrateScreens(spec.screens, {
    baseDir: options.baseDir,
    defaultProvenance,
  });

  const rawLanes = spec.lanes;
  const hasSingleNodes = spec.nodes != null || spec.graph?.nodes != null;

  let cleanSpineNodes;
  let spineEdges;
  let placedBranches;
  let canvasMaxX;
  let canvasMaxY;

  if (rawLanes != null) {
    if (hasSingleNodes) {
      throw new Error('layoutJourney accepts either lanes or top-level nodes/graph.nodes, not both');
    }
    if (!Array.isArray(rawLanes) || !rawLanes.length) {
      throw new Error('layoutJourney lanes must be a non-empty array');
    }
    if (!(Number.isFinite(laneGap) && laneGap >= 0)) throw new Error('laneGap must be a non-negative number');

    const laneNodeOwner = new Map();
    rawLanes.forEach((lane, laneIdx) => {
      validateLane(lane, laneIdx);
      for (const node of lane.nodes) {
        if (laneNodeOwner.has(node.id)) {
          throw new Error(`Duplicate node ID across lanes: ${node.id}`);
        }
        laneNodeOwner.set(node.id, laneIdx);
      }
    });

    const topBranchesByLane = Array.from({ length: rawLanes.length }, () => []);
    for (const branch of spec.branches || []) {
      const owner = laneNodeOwner.get(branch.from);
      if (owner === undefined) {
        throw new Error(`Branch ${branch.id} references unknown spine screen: ${branch.from}`);
      }
      topBranchesByLane[owner].push(branch);
    }
    rawLanes.forEach((lane, laneIdx) => {
      const headerId = laneHeaderId(lane, laneIdx);
      if (lane.title && laneNodeOwner.has(headerId)) throw new Error(`Duplicate node ID: ${headerId}`);
      if (lane.title) laneNodeOwner.set(headerId, laneIdx);
    });

    // Top-level edges inside one lane belong to that lane; the rest get their own track in the gutter above
    // the lower lane, and that gutter grows when its tracks and labels need more than `laneGap`.
    const sameLaneEdges = Array.from({ length: rawLanes.length }, () => []);
    const topEdges = [];
    const trackTop = rawLanes.map(() => LANE_TRACK_BOTTOM);
    const exitCount = rawLanes.map(() => 0);
    const rawTopEdges = spec.edges ?? spec.graph?.edges;
    for (const edge of Array.isArray(rawTopEdges) ? rawTopEdges : []) {
      const from = laneNodeOwner.get(edge.from);
      const to = laneNodeOwner.get(edge.to);
      const hasPoints = Array.isArray(edge.points) && edge.points.length >= 2;
      if (!hasPoints && (from === undefined || to === undefined)) {
        throw new Error(`Edge references unknown node: ${edge.from} -> ${edge.to}`);
      }
      if (from !== undefined && from === to) {
        sameLaneEdges[from].push(edge);
        continue;
      }
      if (hasPoints) {
        topEdges.push({ edge });
        continue;
      }
      const upper = Math.min(from, to);
      const lower = Math.max(from, to);
      const track = trackTop[lower];
      trackTop[lower] += (edge.label ? estimateEdgeLabelSize(edge.label).height + 7 : 0) + LANE_TRACK_GAP;
      const exit = LANE_EXIT_OFFSET + (lower - upper > 1 ? exitCount[upper]++ * LANE_EXIT_STEP : 0);
      topEdges.push({ edge, upper, lower, downward: from === upper, track, exit, routed: true });
    }

    const hasAnyHeader = rawLanes.some(lane => Boolean(lane.title));
    const maxHeaderW = hasAnyHeader
      ? Math.max(...rawLanes.filter(lane => Boolean(lane.title)).map(lane => lane.headerWidth ?? LANE_HEADER_W))
      : 0;
    const spineStartX = hasAnyHeader ? CANVAS_PAD_X + maxHeaderW + LANE_HEADER_GAP : CANVAS_PAD_X;

    cleanSpineNodes = [];
    spineEdges = [];
    placedBranches = [];
    const placedLanes = [];
    const seenNodeIds = new Set();
    const seenBranchIds = new Set();
    let cursorY = CANVAS_PAD_Y;
    canvasMaxX = CANVAS_PAD_X * 2;
    canvasMaxY = CANVAS_PAD_Y * 2;

    for (let laneIdx = 0; laneIdx < rawLanes.length; laneIdx++) {
      const lane = rawLanes[laneIdx];
      const laneBranches = [...(lane.branches || []), ...topBranchesByLane[laneIdx]];
      // Screens without their own platform carry the lane's, so the viewer shapes their cards to match.
      const withPlatform = node =>
        lane.platform && node.kind === 'screen' && !node.platform && !screens[node.screen]?.platform
          ? { ...node, platform: lane.platform }
          : node;
      let headerSpec = null;
      if (lane.title) {
        headerSpec = {
          id: laneHeaderId(lane, laneIdx),
          kind: 'text',
          title: lane.title,
          width: lane.headerWidth ?? LANE_HEADER_W,
          ...(lane.state ? { state: lane.state } : {}),
        };
      }

      const res = layoutLane({
        spineSpec: lane.nodes.map(withPlatform),
        rawMainEdges: lane.edges,
        extraEdges: sameLaneEdges[laneIdx],
        laneBranches: laneBranches.map(branch => ({ ...branch, nodes: (branch.nodes || []).map(withPlatform) })),
        foreignSpineIds: laneNodeOwner,
        screens,
        defaultPlatform: lane.platform ?? defaultPlatform,
        startX: spineStartX,
        startY: cursorY,
        spineGap,
        maxBranchCols: options.maxBranchCols,
        headerSpec,
        headerX: CANVAS_PAD_X,
      });
      placedLanes.push({ ...res, top: cursorY });

      for (const n of res.nodes) {
        if (seenNodeIds.has(n.id)) throw new Error(`Duplicate node ID: ${n.id}`);
        seenNodeIds.add(n.id);
      }
      for (const b of res.branches) {
        if (seenBranchIds.has(b.id)) throw new Error(`Duplicate branch ID: ${b.id}`);
        seenBranchIds.add(b.id);
        for (const n of b.nodes) {
          if (seenNodeIds.has(n.id)) throw new Error(`Duplicate node ID: ${n.id}`);
          seenNodeIds.add(n.id);
        }
      }

      // The explicit lane index lets the viewer move whole lanes without guessing them from coordinates.
      cleanSpineNodes.push(...res.nodes.map(node => ({ ...node, lane: laneIdx })));
      spineEdges.push(...res.edges);
      placedBranches.push(...res.branches);
      canvasMaxX = Math.max(canvasMaxX, res.spineMaxX + CANVAS_PAD_X);
      canvasMaxY = Math.max(canvasMaxY, res.spineBottom + CANVAS_PAD_Y);
      if (laneIdx + 1 < rawLanes.length) {
        const exits = exitCount[laneIdx] ? LANE_EXIT_OFFSET + exitCount[laneIdx] * LANE_EXIT_STEP : 0;
        const tracks = trackTop[laneIdx + 1] > LANE_TRACK_BOTTOM ? trackTop[laneIdx + 1] + LANE_EXIT_OFFSET : 0;
        cursorY = res.spineBottom + Math.max(laneGap, exits + tracks);
      }
    }

    const usedChannels = [];
    for (const cross of topEdges) {
      if (!cross.routed) {
        spineEdges.push(cross.edge);
        continue;
      }
      const routed = routeCrossLaneEdge(cross, placedLanes, usedChannels);
      const built = { ...cross.edge, points: routed.points };
      if (cross.edge.label && !cross.edge.labelAt) built.labelAt = routed.labelAt;
      spineEdges.push(built);
    }
  } else {
    const spineSpec = spec.nodes || spec.graph?.nodes || [];
    if (!spineSpec.length) throw new Error('layoutJourney requires at least one main-spine node');
    const rawMainEdges = spec.edges || spec.graph?.edges;
    const res = layoutLane({
      spineSpec,
      rawMainEdges,
      laneBranches: spec.branches || [],
      screens,
      defaultPlatform,
      startX: CANVAS_PAD_X,
      startY: CANVAS_PAD_Y,
      spineGap,
      maxBranchCols: options.maxBranchCols,
    });
    cleanSpineNodes = res.nodes;
    spineEdges = res.edges;
    placedBranches = res.branches;
    canvasMaxX = res.spineMaxX + CANVAS_PAD_X;
    canvasMaxY = res.spineBottom + CANVAS_PAD_Y;
  }

  const out = {
    schemaVersion: 2,
    id: spec.id,
    title: spec.title,
    ...(spec.subtitle !== undefined ? { subtitle: spec.subtitle } : {}),
    ...(spec.platform !== undefined ? { platform: spec.platform } : {}),
    ...(spec.install !== undefined ? { install: spec.install } : {}),
    ...(spec.repo !== undefined ? { repo: spec.repo } : {}),
    screens,
    graph: {
      width: spec.graph?.width ?? canvasMaxX,
      height: spec.graph?.height ?? canvasMaxY,
      nodes: cleanSpineNodes,
      edges: spineEdges,
    },
    ...(placedBranches.length ? { branches: placedBranches } : {}),
    ...(spec.nodeAliases ? { nodeAliases: spec.nodeAliases } : {}),
  };

  return out;
}
