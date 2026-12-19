"""Auto-hydrate PNG/JPEG/WebP dimensions, SHA-256 checksums, and non-overlapping layout (Python 3.10+)."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import sys

DEFAULT_MOBILE_W = 200
DEFAULT_DESKTOP_W = 440
DEFAULT_DECISION_W = 160
DEFAULT_TEXT_W = 220
SCREEN_BORDER_H = 2
DECISION_H = 76
TEXT_H = 88
SPINE_GAP = 104
LANE_GAP = 104
LANE_HEADER_W = 240
LANE_HEADER_GAP = 72
LANE_TRACK_BOTTOM = 24
LANE_TRACK_GAP = 14
LANE_EXIT_OFFSET = 16
LANE_EXIT_STEP = 8
LANE_CHANNEL_PAD = 14
LANE_CHANNEL_OFFSET = 22
BRANCH_COL_GAP = 56
BRANCH_LABELED_COL_GAP = 104
BRANCH_ROW_GAP = 60
BRANCH_LABELED_ROW_GAP = 76
BRANCH_PAD_X = 28
BRANCH_PAD_TOP = 36
BRANCH_PAD_BOTTOM = 28
BRANCH_SIBLING_GAP = 36
BRANCH_TOP_GAP = 88
BRANCH_LANE_STEP = 24
BRANCH_TRIGGER_TOP = 16
BRANCH_TRIGGER_GAP = 8
BRANCH_TRIGGER_H = 36
BRANCH_ENTRY_CLEARANCE = 8
CANVAS_PAD_X = 56
CANVAS_PAD_Y = 56

PLATFORMS = ('desktop-web', 'mobile')
PNG_SIG = b'\x89PNG\r\n\x1a\n'
NARROW_CHARS = set("ilIjtfr.,;:'|![]()/\\ ")
WIDE_CHARS = set('MWGOQDmw@%&#_→←×—–')


def _js_round(val: float | int) -> int:
    return math.floor(val + 0.5)


def read_image_dimensions(buf: bytes) -> tuple[int, int, str]:
    """Parse pixel dimensions from PNG, JPEG, or WebP bytes without external dependencies."""
    if not isinstance(buf, (bytes, bytearray)) or len(buf) < 12:
        raise ValueError('Unsupported or truncated image buffer')

    # PNG: 8-byte signature + IHDR width/height at offsets 16..24
    if len(buf) >= 24 and buf[:8] == PNG_SIG:
        width, height = struct.unpack('>II', buf[16:24])
        return width, height, 'png'

    # WebP: RIFF....WEBP followed by VP8X / VP8L / VP8 chunk
    if buf[:4] == b'RIFF' and buf[8:12] == b'WEBP':
        chunk = buf[12:16]
        if chunk == b'VP8X' and len(buf) >= 30:
            width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
            height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
            return width, height, 'webp'
        if chunk == b'VP8L' and len(buf) >= 25 and buf[20] == 0x2F:
            bits = struct.unpack('<I', buf[21:25])[0]
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
            return width, height, 'webp'
        if chunk == b'VP8 ' and len(buf) >= 30:
            width = struct.unpack('<H', buf[26:28])[0] & 0x3FFF
            height = struct.unpack('<H', buf[28:30])[0] & 0x3FFF
            return width, height, 'webp'

    # JPEG: SOI (0xFF 0xD8) followed by SOF0..SOF15 markers
    if buf[0] == 0xFF and buf[1] == 0xD8:
        offset = 2
        n = len(buf)
        while offset + 4 <= n:
            while offset < n and buf[offset] != 0xFF:
                offset += 1
            while offset < n and buf[offset] == 0xFF:
                offset += 1
            if offset >= n:
                break
            marker = buf[offset]
            offset += 1
            if marker in (0xD9, 0xDA):  # EOI or SOS
                break
            if marker == 0x01 or 0xD0 <= marker <= 0xD7:
                continue
            if offset + 2 > n:
                break
            seg_len = struct.unpack('>H', buf[offset:offset + 2])[0]
            if seg_len < 2 or offset + seg_len > n:
                break
            is_sof = (
                0xC0 <= marker <= 0xC3
                or 0xC5 <= marker <= 0xC7
                or 0xC9 <= marker <= 0xCB
                or 0xCD <= marker <= 0xCF
            )
            if is_sof and offset + 7 <= n:
                height, width = struct.unpack('>HH', buf[offset + 3:offset + 7])
                return width, height, 'jpeg'
            offset += seg_len

    raise ValueError('Unrecognized raster image format (expected PNG, JPEG, or WebP)')


def inspect_image(file_path: Path | str) -> dict:
    """Inspect a local raster screenshot file: returns width, height, format, bytes, and sha256."""
    buf = Path(file_path).read_bytes()
    width, height, fmt = read_image_dimensions(buf)
    return {
        'width': width,
        'height': height,
        'format': fmt,
        'bytes': len(buf),
        'sha256': hashlib.sha256(buf).hexdigest(),
    }


def _char_width_units(ch: str, font_size: int | float, weight: int = 400) -> int:
    code = ord(ch)
    factor = 56
    if (
        0x2E80 <= code <= 0x9FFF
        or 0xAC00 <= code <= 0xD7AF
        or 0xF900 <= code <= 0xFAFF
        or 0xFF00 <= code <= 0xFFEF
        or code >= 0x1F300
    ):
        factor = 102
    elif ch in NARROW_CHARS:
        factor = 42
    elif ch in WIDE_CHARS:
        factor = 80
    elif (65 <= code <= 90) or (48 <= code <= 57) or ch in '+-=<>':
        factor = 65
    weight_boost = 104 if weight >= 500 else 100
    return round(font_size * factor * weight_boost)


def _estimate_text_width_units(text: str, font_size: int | float, weight: int = 400) -> int:
    total = 0
    for ch in (text or ''):
        total += _char_width_units(ch, font_size, weight)
    return total


def _ceil_units(units: int) -> int:
    return (units + 9999) // 10000


def _estimate_text_lines(text: str, max_width: int | float, font_size: int | float, weight: int = 400) -> int:
    raw = text or ''
    if not raw:
        return 1
    limit = _js_round(max(40, max_width) * 10000)
    space_w = _char_width_units(' ', font_size, weight)
    total_lines = 0
    for paragraph in raw.split('\n'):
        trimmed = paragraph.strip()
        if not trimmed:
            total_lines += 1
            continue
        para_lines = 1
        cur_w = 0
        for word in trimmed.split():
            word_w = _estimate_text_width_units(word, font_size, weight)
            if cur_w > 0 and cur_w + space_w + word_w <= limit:
                cur_w += space_w + word_w
            else:
                if cur_w > 0:
                    para_lines += 1
                if word_w <= limit:
                    cur_w = word_w
                else:
                    extra = ((word_w + limit - 1) // limit) - 1
                    para_lines += extra
                    cur_w = word_w - extra * limit
        total_lines += para_lines
    return max(1, total_lines)


def _estimate_edge_label_size(label: str) -> tuple[int, int]:
    lines = str(label or '').split('\n')
    max_line_units = max((_estimate_text_width_units(line, 12, 400) for line in lines), default=0)
    return _ceil_units(max_line_units) + 16, ((len(lines) * 174 + 9) // 10) + 8


def _edge_gap_for_label(label: str | None, base_gap: int) -> int:
    if not label:
        return base_gap
    label_w, _ = _estimate_edge_label_size(label)
    return max(base_gap, label_w + 40)


def _row_gap_for_label(label: str | None) -> int:
    if label:
        _, label_h = _estimate_edge_label_size(label)
        return max(label_h * 2 + 28, BRANCH_LABELED_ROW_GAP)
    return BRANCH_ROW_GAP


def _horizontal_label_y(line_y: int | float, label: str | None) -> int:
    _, label_h = _estimate_edge_label_size(label or '')
    return line_y - math.ceil(label_h / 2) - 7


def _estimate_screen_height(
    screen: dict | None,
    width: int | float,
    node: dict | None = None,
    *,
    is_branch: bool = False,
) -> int:
    v = (screen or {}).get('variants', {}).get('light', {})
    if v.get('width') and v.get('height'):
        aspect = v['height'] / v['width']
    else:
        aspect = 2.15 if (screen or {}).get('platform') == 'mobile' else 0.64
    title_lines = _estimate_text_lines((node or {}).get('title') or '', width, 13, 500)
    version_suffix = (
        f" · {screen.get('versionLabel')}"
        if (screen or {}).get('historical') and (screen or {}).get('versionLabel')
        else ''
    )
    state_text = f"{(node or {}).get('state') or ''}{version_suffix}"
    state_lines = _estimate_text_lines(state_text, width, 11, 400) if state_text else 1
    title_h = title_lines * 19 + 4
    state_min = 40 if is_branch else 24
    state_h = max(state_min, state_lines * 17) + 22
    return title_h + state_h + _js_round(width * aspect) + SCREEN_BORDER_H


def _default_width(node: dict, screens: dict, default_platform: str) -> int | float:
    if node.get('width') is not None:
        return node['width']
    kind = node.get('kind')
    if kind == 'decision':
        return DEFAULT_DECISION_W
    if kind == 'text':
        return DEFAULT_TEXT_W
    screen = screens.get(node.get('screen'), {})
    platform = node.get('platform') or screen.get('platform') or default_platform or 'desktop-web'
    return DEFAULT_MOBILE_W if platform == 'mobile' else DEFAULT_DESKTOP_W


def _estimate_node_height(
    node: dict,
    screens: dict,
    width: int | float,
    *,
    is_branch: bool = False,
) -> int:
    kind = node.get('kind')
    if kind == 'decision':
        lines = _estimate_text_lines(node.get('title') or '', max(40, width - 36), 13, 500)
        return max(DECISION_H, lines * 19 + 24)
    if kind == 'text':
        title_lines = _estimate_text_lines(node.get('title') or '', max(40, width - 24), 13, 500)
        state = node.get('state') or ''
        state_lines = _estimate_text_lines(state, max(40, width - 24), 12, 400) if state else 0
        return max(TEXT_H, 38 + title_lines * 19 + (4 + state_lines * 18 if state_lines else 0))
    return _estimate_screen_height(screens.get(node.get('screen')), width, node, is_branch=is_branch)


def _estimate_branch_triggers_height(actions: list[str], node_width: int | float) -> int:
    if not actions:
        return 0
    rows: list[int] = []
    cur_w = 0
    cur_h = 0
    text_max_w = max(40, node_width - 46)
    for action in actions:
        lines = str(action or '').split('\n')
        max_line_units = max((_estimate_text_width_units(line, 12, 500) for line in lines), default=0)
        pill_w = min(node_width, _ceil_units(max_line_units) + 46)
        pill_lines = _estimate_text_lines(action, text_max_w, 12, 500)
        pill_h = max(BRANCH_TRIGGER_H, pill_lines * 17 + 12)
        if cur_w > 0 and cur_w + BRANCH_TRIGGER_GAP + pill_w > node_width:
            rows.append(cur_h)
            cur_w = pill_w
            cur_h = pill_h
        else:
            cur_w = pill_w if cur_w == 0 else cur_w + BRANCH_TRIGGER_GAP + pill_w
            cur_h = max(cur_h, pill_h)
    if cur_h > 0:
        rows.append(cur_h)
    return BRANCH_TRIGGER_TOP + sum(rows) + max(0, len(rows) - 1) * BRANCH_TRIGGER_GAP


def _hydrate_screens(raw_screens: dict | None, base_dir: Path | None, default_provenance: dict | None) -> dict:
    screens = {}
    for key, screen in (raw_screens or {}).items():
        variants = {}
        raw_variants = screen.get('variants') or {}
        for theme in ('light', 'dark'):
            raw = raw_variants.get(theme)
            if not raw:
                raise ValueError(f'{key}: missing {theme} variant')
            width = raw.get('width')
            height = raw.get('height')
            digest = raw.get('sha256')
            if base_dir is not None and (not width or not height or not digest):
                info = inspect_image(base_dir / raw['src'])
                width = width if width is not None else info['width']
                height = height if height is not None else info['height']
                digest = digest if digest is not None else info['sha256']
            provenance = {
                **(default_provenance or {}),
                **(raw.get('provenance') or {}),
                'theme': theme,
            }
            variants[theme] = {
                'src': raw['src'],
                'width': width,
                'height': height,
                'sha256': digest,
                'provenance': provenance,
            }
        entry = {k: v for k, v in screen.items() if k != 'variants'}
        entry['variants'] = variants
        screens[key] = entry
    return screens


def _route_branch_edge(
    from_item: tuple[dict, int],
    to_item: tuple[dict, int],
    *,
    is_from_spine: bool = False,
    is_to_spine: bool = False,
    from_row: int = 0,
    to_row: int = 0,
    branch_bounds: dict | None = None,
    row_gutter_y: int | float | None = None,
    from_total_h: int | float | None = None,
    to_total_h: int | float | None = None,
    from_row_bottom: int | float | None = None,
    to_row_bottom: int | float | None = None,
    to_has_branches: bool = False,
    lane_y: int | float | None = None,
    ret_y: int | float | None = None,
    label: str = '',
) -> tuple[list[list[int]], list[int]]:
    from_node, from_h = from_item
    to_node, to_h = to_item

    if is_from_spine:
        ax = _js_round(from_node['x'] + from_node['width'] / 2)
        ay = from_node['y'] + (from_total_h if from_total_h is not None else from_h) + BRANCH_ENTRY_CLEARANCE
        bx = _js_round(to_node['x'] + to_node['width'] / 2)
        box_y = branch_bounds['y'] if branch_bounds else to_node['y']
        by = box_y if to_row == 0 else to_node['y']
        default_mid = _js_round((ay + box_y) / 2)
        if lane_y is not None and box_y > ay + 40:
            mid_y = min(box_y - 20, max(ay + 20, lane_y))
        else:
            mid_y = default_mid
        if to_row > 0 and branch_bounds:
            side_x = (
                branch_bounds['x'] - 14
                if ax <= branch_bounds['x'] + branch_bounds['width'] / 2
                else branch_bounds['x'] + branch_bounds['width'] + 14
            )
            gutter_y = row_gutter_y if row_gutter_y is not None else _js_round((box_y + by) / 2)
            if ax == side_x:
                pts = [[ax, ay], [ax, gutter_y], [bx, gutter_y], [bx, by]]
                label_at = [_js_round((side_x + bx) / 2), _horizontal_label_y(gutter_y, label)]
            else:
                pts = [[ax, ay], [ax, mid_y], [side_x, mid_y], [side_x, gutter_y], [bx, gutter_y], [bx, by]]
                label_at = (
                    [_js_round((ax + side_x) / 2), _horizontal_label_y(mid_y, label)]
                    if abs(ax - side_x) >= abs(side_x - bx)
                    else [_js_round((side_x + bx) / 2), _horizontal_label_y(gutter_y, label)]
                )
            return pts, label_at
        pts = [[ax, ay], [bx, by]] if ax == bx else [[ax, ay], [ax, mid_y], [bx, mid_y], [bx, by]]
        label_y = _horizontal_label_y(mid_y, label) if (lane_y is not None and box_y > ay + 40) else default_mid
        label_at = [_js_round((ax + bx) / 2), label_y if ax == bx else _horizontal_label_y(mid_y, label)]
        return pts, label_at

    if is_to_spine and branch_bounds:
        ax = _js_round(from_node['x'] + from_node['width'] / 2)
        ay = from_node['y']
        bx_center = _js_round(to_node['x'] + to_node['width'] / 2)
        left_x = branch_bounds['x'] - 14
        right_x = branch_bounds['x'] + branch_bounds['width'] + 14
        side_x = (
            left_x
            if abs(ax - left_x) + abs(left_x - bx_center) <= abs(ax - right_x) + abs(right_x - bx_center)
            else right_x
        )
        bx = bx_center + (-18 if side_x <= bx_center else 18) if to_has_branches else bx_center
        by = to_node['y'] + (to_total_h if to_total_h is not None else to_h) + BRANCH_ENTRY_CLEARANCE
        if ret_y is not None and branch_bounds['y'] > by + 32:
            lane_ret_y = max(by + 20, ret_y)
        else:
            lane_ret_y = branch_bounds['y'] - 20 if branch_bounds['y'] > by + 32 else _js_round((ay + by) / 2)
        escape_y = (
            (row_gutter_y if row_gutter_y is not None else _js_round((from_node['y'] - BRANCH_ROW_GAP + from_node['y']) / 2))
            if from_row > 0
            else branch_bounds['y'] + 52
        )
        pts = [[ax, ay], [ax, escape_y], [side_x, escape_y], [side_x, lane_ret_y], [bx, lane_ret_y], [bx, by]]
        label_at = (
            [_js_round((ax + side_x) / 2), escape_y]
            if from_row > 0 and abs(ax - side_x) >= abs(side_x - bx)
            else [_js_round((side_x + bx) / 2), lane_ret_y]
        )
        return pts, label_at

    overlap_top = max(from_node['y'], to_node['y'])
    overlap_bot = min(from_node['y'] + from_h, to_node['y'] + to_h)
    if overlap_top < overlap_bot and (
        from_node['x'] + from_node['width'] <= to_node['x']
        or to_node['x'] + to_node['width'] <= from_node['x']
    ):
        mid_y = _js_round((overlap_top + overlap_bot) / 2)
        if from_node['x'] + from_node['width'] <= to_node['x']:
            x1, x2 = from_node['x'] + from_node['width'], to_node['x']
        else:
            x1, x2 = from_node['x'], to_node['x'] + to_node['width']
        return [[x1, mid_y], [x2, mid_y]], [_js_round((x1 + x2) / 2), _horizontal_label_y(mid_y, label)]

    if to_node['y'] + to_h <= from_node['y']:
        ax = _js_round(from_node['x'] + from_node['width'] / 2)
        ay = from_node['y']
        bx = _js_round(to_node['x'] + to_node['width'] / 2)
        by = to_node['y'] + (to_total_h if to_total_h is not None else to_h)
        gutter_top = max(by, to_row_bottom if to_row_bottom is not None else by)
        mid_y = _js_round((ay + gutter_top) / 2)
        pts = [[ax, ay], [bx, by]] if ax == bx else [[ax, ay], [ax, mid_y], [bx, mid_y], [bx, by]]
        return pts, [_js_round((ax + bx) / 2), mid_y]

    ax = _js_round(from_node['x'] + from_node['width'] / 2)
    ay = from_node['y'] + from_h
    bx = _js_round(to_node['x'] + to_node['width'] / 2)
    by = to_node['y']
    gutter_top = max(ay, from_row_bottom if from_row_bottom is not None else ay)
    mid_y = _js_round((gutter_top + by) / 2)
    pts = [[ax, ay], [bx, by]] if ax == bx else [[ax, ay], [ax, mid_y], [bx, mid_y], [bx, by]]
    return pts, [_js_round((ax + bx) / 2), mid_y]


def _layout_lane(
    spine_spec: list[dict],
    raw_main_edges: list[dict] | None,
    lane_branches: list[dict],
    *,
    screens: dict,
    default_platform: str,
    start_x: int,
    start_y: int,
    spine_gap: int,
    max_branch_cols: int | None,
    extra_edges: list[dict] = (),
    foreign_spine_ids: dict[str, int] | None = None,
    header_spec: dict | None = None,
    header_x: int = CANVAS_PAD_X,
) -> dict:
    actions_by_spine_id: dict[str, list[str]] = {}
    for branch in lane_branches:
        actions_by_spine_id.setdefault(branch['from'], []).append(branch.get('action') or '')

    measured_spine = []
    for node in spine_spec:
        width = _default_width(node, screens, default_platform)
        card_height = _estimate_node_height(node, screens, width, is_branch=False)
        triggers_height = (
            _estimate_branch_triggers_height(actions_by_spine_id.get(node['id'], []), width)
            if node.get('kind') == 'screen'
            else 0
        )
        measured_spine.append((node, width, card_height, card_height + triggers_height))

    header_w = 0
    header_h = 0
    if header_spec is not None:
        header_w = _default_width(header_spec, screens, default_platform)
        header_h = _estimate_node_height(header_spec, screens, header_w, is_branch=False)

    max_spine_h = max([ch for _, _, ch, _ in measured_spine] + ([header_h] if header_spec is not None else []))
    spine_center_y = start_y + _js_round(max_spine_h / 2)

    placed_spine = []
    spine_by_id: dict[str, tuple[dict, int, int]] = {}
    placed_header = None
    if header_spec is not None:
        hx = header_spec['x'] if header_spec.get('x') is not None else header_x
        hy = header_spec['y'] if header_spec.get('y') is not None else max(start_y, spine_center_y - _js_round(header_h / 2))
        placed_header = {**header_spec, 'x': hx, 'y': hy, 'width': header_w}
        placed_spine.append(placed_header)
        spine_by_id[placed_header['id']] = (placed_header, header_h, header_h)

    cursor_x = start_x
    lane_body_nodes = []
    for idx, (node, width, card_height, total_height) in enumerate(measured_spine):
        x = node['x'] if node.get('x') is not None else cursor_x
        y = node['y'] if node.get('y') is not None else max(start_y, spine_center_y - _js_round(card_height / 2))
        placed = {**node, 'x': x, 'y': y, 'width': width}
        placed_spine.append(placed)
        lane_body_nodes.append(placed)
        spine_by_id[placed['id']] = (placed, card_height, total_height)

        step_gap = spine_gap
        if idx < len(measured_spine) - 1:
            next_node = measured_spine[idx + 1][0]
            if not isinstance(raw_main_edges, list) and node.get('nextLabel'):
                step_gap = _edge_gap_for_label(node['nextLabel'], spine_gap)
            for edge in [*(raw_main_edges if isinstance(raw_main_edges, list) else []), *extra_edges]:
                if edge.get('label') and (
                    (edge['from'] == node['id'] and edge['to'] == next_node['id'])
                    or (edge['from'] == next_node['id'] and edge['to'] == node['id'])
                ):
                    step_gap = max(step_gap, _edge_gap_for_label(edge['label'], spine_gap))
        cursor_x = x + width + step_gap

    spine_edges = []
    if placed_header is not None and lane_body_nodes:
        has_explicit_header_edge = any(
            e.get('from') == placed_header['id']
            for e in [*(raw_main_edges if isinstance(raw_main_edges, list) else []), *extra_edges]
        )
        if not has_explicit_header_edge:
            first_node = lane_body_nodes[0]
            spine_edges.append({
                'from': placed_header['id'],
                'to': first_node['id'],
                'points': [[placed_header['x'] + placed_header['width'], spine_center_y], [first_node['x'], spine_center_y]],
            })

    # A top-level edge between consecutive nodes replaces their automatic link instead of doubling it.
    replaced_links = []
    if isinstance(raw_main_edges, list):
        for edge in raw_main_edges:
            if isinstance(edge.get('points'), list) and len(edge['points']) >= 2:
                spine_edges.append(edge)
                continue
            src = spine_by_id.get(edge['from'])
            dst = spine_by_id.get(edge['to'])
            if not src or not dst:
                raise ValueError(f"Edge references unknown node: {edge['from']} -> {edge['to']}")
            x1 = src[0]['x'] + src[0]['width']
            x2 = dst[0]['x']
            overlap_top = max(src[0]['y'], dst[0]['y'])
            overlap_bot = min(src[0]['y'] + src[1], dst[0]['y'] + dst[1])
            y = _js_round((overlap_top + overlap_bot) / 2) if overlap_top < overlap_bot else spine_center_y
            built = {**edge, 'points': [[x1, y], [x2, y]]}
            if edge.get('label') and not edge.get('labelAt'):
                built['labelAt'] = [_js_round((x1 + x2) / 2), _horizontal_label_y(y, edge['label'])]
            spine_edges.append(built)
    else:
        for i in range(len(lane_body_nodes) - 1):
            a = lane_body_nodes[i]
            b = lane_body_nodes[i + 1]
            x1 = a['x'] + a['width']
            x2 = b['x']
            y = spine_center_y
            override = next((e for e in extra_edges if e['from'] == a['id'] and e['to'] == b['id']), None)
            if override is not None:
                replaced_links.append(override)
                if isinstance(override.get('points'), list) and len(override['points']) >= 2:
                    spine_edges.append(override)
                    continue
            label = (override or {}).get('label') or a.get('nextLabel')
            edge = {**(override or {}), 'from': a['id'], 'to': b['id'], 'points': [[x1, y], [x2, y]]}
            if label:
                edge['label'] = label
                if edge.get('labelAt') is None:
                    edge['labelAt'] = [_js_round((x1 + x2) / 2), _horizontal_label_y(y, label)]
            spine_edges.append(edge)
    for edge in extra_edges:
        if any(edge is used for used in replaced_links):
            continue
        if isinstance(edge.get('points'), list) and len(edge['points']) >= 2:
            spine_edges.append(edge)
            continue
        pts, label_at = _route_same_lane_edge(
            spine_by_id[edge['from']],
            spine_by_id[edge['to']],
            src_has_branches=bool(actions_by_spine_id.get(edge['from'])),
            dst_has_branches=bool(actions_by_spine_id.get(edge['to'])),
            label=edge.get('label') or '',
        )
        built = {**edge, 'points': pts}
        if edge.get('label') and not edge.get('labelAt'):
            built['labelAt'] = label_at
        spine_edges.append(built)

    clean_spine_nodes = [{k: v for k, v in n.items() if k != 'nextLabel'} for n in placed_spine]

    spine_bottom = max(n['y'] + spine_by_id[n['id']][2] for n in placed_spine)
    origin_lane_by_id: dict[str, int] = {}
    max_entry_label_h = 0
    max_return_label_h = 0
    for branch in lane_branches:
        branch_node_ids = {n['id'] for n in (branch.get('nodes') or [])}
        if branch.get('from') and branch['from'] not in origin_lane_by_id:
            origin_lane_by_id[branch['from']] = len(origin_lane_by_id)
        for edge in branch.get('edges') or []:
            if edge['from'] in spine_by_id and edge['from'] not in branch_node_ids:
                if edge['from'] not in origin_lane_by_id:
                    origin_lane_by_id[edge['from']] = len(origin_lane_by_id)
                if edge.get('label'):
                    _, lh = _estimate_edge_label_size(edge['label'])
                    max_entry_label_h = max(max_entry_label_h, lh)
            elif edge['to'] in spine_by_id and edge['from'] in branch_node_ids and edge.get('label'):
                _, lh = _estimate_edge_label_size(edge['label'])
                max_return_label_h = max(max_return_label_h, lh)
    lane_step = max(BRANCH_LANE_STEP, max_entry_label_h + 18) if max_entry_label_h > 0 else BRANCH_LANE_STEP
    lane0_offset = max(42, max_entry_label_h + BRANCH_ENTRY_CLEARANCE + 18) if max_entry_label_h > 0 else 42
    lane_count = len(origin_lane_by_id)
    ret_offset = max(20, math.ceil(max_return_label_h / 2) + 12) if max_return_label_h > 0 else 20
    return_clearance = max(46, ret_offset + math.ceil(max_return_label_h / 2) + 16) if max_return_label_h > 0 else 46
    branch_top_gap = max(
        BRANCH_TOP_GAP + max(0, lane_count - 1) * lane_step,
        lane0_offset + max(0, lane_count - 1) * lane_step + return_clearance,
    )
    branch_top_y = spine_bottom + branch_top_gap
    ret_y = branch_top_y - ret_offset
    placed_branches = []
    min_allowed_box_x = start_x if header_spec is not None else CANVAS_PAD_X
    spine_max_x = max(n['x'] + n['width'] for n in placed_spine)

    for branch in lane_branches:
        anchor = spine_by_id.get(branch['from'])
        if not anchor:
            raise ValueError(f"Branch {branch['id']} references unknown spine screen: {branch['from']}")

        branch_nodes_spec = branch.get('nodes') or []
        if not branch_nodes_spec:
            raise ValueError(f"Branch {branch['id']} requires at least one node")
        measured = []
        for n in branch_nodes_spec:
            width = _default_width(n, screens, default_platform)
            height = _estimate_node_height(n, screens, width, is_branch=True)
            measured.append((n, width, height))

        raw_branch_edges = branch.get('edges')
        has_branch_labels = any(n.get('nextLabel') for n in branch_nodes_spec) or (
            isinstance(raw_branch_edges, list) and any(e.get('label') for e in raw_branch_edges)
        )
        base_col_gap = BRANCH_LABELED_COL_GAP if has_branch_labels else BRANCH_COL_GAP

        raw_cols = branch.get('cols') if branch.get('cols') is not None else (max_branch_cols if max_branch_cols is not None else 3)
        cols = min(len(measured), raw_cols)
        col_widths = [0] * cols
        rows = math.ceil(len(measured) / cols)
        row_heights = [0] * rows
        grid_pos_by_id: dict[str, tuple[int, int]] = {}

        for idx, (n, w, h) in enumerate(measured):
            c = idx % cols
            r = idx // cols
            col_widths[c] = max(col_widths[c], w)
            row_heights[r] = max(row_heights[r], h)
            grid_pos_by_id[n['id']] = (c, r)

        col_gaps = [base_col_gap] * max(0, cols - 1)
        row_gaps = [BRANCH_ROW_GAP] * max(0, rows - 1)
        wrap_label_min_w = 0

        if isinstance(raw_branch_edges, list) and raw_branch_edges:
            for edge in raw_branch_edges:
                p1 = grid_pos_by_id.get(edge['from'])
                p2 = grid_pos_by_id.get(edge['to'])
                if not p2:
                    if p1 and p1[1] > 0 and p1[1] - 1 < len(row_gaps):
                        row_gaps[p1[1] - 1] = max(row_gaps[p1[1] - 1], _row_gap_for_label(edge.get('label')))
                        if edge.get('label'):
                            lw, _ = _estimate_edge_label_size(edge['label'])
                            wrap_label_min_w = max(wrap_label_min_w, lw + 24)
                    continue
                if not p1:
                    if p2[1] > 0 and p2[1] - 1 < len(row_gaps):
                        row_gaps[p2[1] - 1] = max(row_gaps[p2[1] - 1], _row_gap_for_label(edge.get('label')))
                        if edge.get('label'):
                            lw, _ = _estimate_edge_label_size(edge['label'])
                            wrap_label_min_w = max(wrap_label_min_w, lw + 24)
                    continue
                if p1[1] == p2[1] and abs(p1[0] - p2[0]) == 1 and edge.get('label'):
                    c = min(p1[0], p2[0])
                    col_gaps[c] = max(col_gaps[c], _edge_gap_for_label(edge['label'], base_col_gap))
                elif p1[1] != p2[1]:
                    min_r, max_r = min(p1[1], p2[1]), max(p1[1], p2[1])
                    if max_r - min_r == 1:
                        row_gaps[min_r] = max(row_gaps[min_r], _row_gap_for_label(edge.get('label')))
                    if edge.get('label'):
                        lw, _ = _estimate_edge_label_size(edge['label'])
                        wrap_label_min_w = max(wrap_label_min_w, lw + 24)
        else:
            for idx in range(len(measured) - 1):
                r1 = idx // cols
                r2 = (idx + 1) // cols
                c1 = idx % cols
                label = measured[idx][0].get('nextLabel')
                if r1 == r2 and c1 < cols - 1:
                    if label:
                        col_gaps[c1] = max(col_gaps[c1], _edge_gap_for_label(label, base_col_gap))
                elif r2 == r1 + 1:
                    row_gaps[r1] = max(row_gaps[r1], _row_gap_for_label(label))
                    if label:
                        lw, _ = _estimate_edge_label_size(label)
                        wrap_label_min_w = max(wrap_label_min_w, lw + 24)

        inner_w = sum(col_widths) + sum(col_gaps)
        inner_h = sum(row_heights) + sum(row_gaps)
        box_w = max(inner_w + BRANCH_PAD_X * 2, wrap_label_min_w)
        box_h = inner_h + BRANCH_PAD_TOP + BRANCH_PAD_BOTTOM
        side_pad = max(BRANCH_PAD_X, math.ceil((wrap_label_min_w - inner_w) / 2))

        desired_box_x = max(CANVAS_PAD_X, anchor[0]['x'] - BRANCH_PAD_X)
        box_x = max(desired_box_x, min_allowed_box_x)
        box_y = branch_top_y
        min_allowed_box_x = box_x + box_w + BRANCH_SIBLING_GAP

        col_x = [box_x + side_pad]
        for c in range(cols - 1):
            col_x.append(col_x[c] + col_widths[c] + col_gaps[c])
        row_y = [box_y + BRANCH_PAD_TOP]
        for r in range(rows - 1):
            row_y.append(row_y[r] + row_heights[r] + row_gaps[r])

        nodes = []
        branch_node_by_id = {}
        branch_row_bottom_by_id: dict[str, int | float] = {}
        for idx, (n, w, h) in enumerate(measured):
            c = idx % cols
            r = idx // cols
            nx = col_x[c]
            ny = row_y[r]
            placed = {
                **n,
                'x': n['x'] if n.get('x') is not None else nx,
                'y': n['y'] if n.get('y') is not None else ny,
                'width': w,
            }
            nodes.append(placed)
            branch_node_by_id[placed['id']] = (placed, h)
            branch_row_bottom_by_id[placed['id']] = row_y[r] + row_heights[r]

        bounds = branch.get('bounds') or {'x': box_x, 'y': box_y, 'width': box_w, 'height': box_h}

        def _lane_for_origin(origin_id: str) -> int:
            return spine_bottom + lane0_offset + origin_lane_by_id.get(origin_id, 0) * lane_step

        edges = []
        if isinstance(raw_branch_edges, list) and raw_branch_edges:
            for edge in raw_branch_edges:
                if isinstance(edge.get('points'), list) and len(edge['points']) >= 2:
                    edges.append(edge)
                    continue
                from_spine = spine_by_id.get(edge['from'])
                src = branch_node_by_id.get(edge['from']) or (from_spine[:2] if from_spine else None)
                dst_spine = spine_by_id.get(edge['to'])
                dst = branch_node_by_id.get(edge['to']) or (dst_spine[:2] if dst_spine else None)
                foreign = foreign_spine_ids or {}
                if (not src and edge['from'] in foreign) or (not dst and edge['to'] in foreign):
                    raise ValueError(
                        f"Branch {branch['id']} edge crosses lanes: {edge['from']} -> {edge['to']}; "
                        'branch edges without points must stay inside their own lane'
                    )
                if not src or not dst:
                    raise ValueError(f"Branch {branch['id']} edge references unknown node: {edge['from']} -> {edge['to']}")
                is_from_spine = bool(from_spine and edge['from'] not in branch_node_by_id)
                is_to_spine = bool(dst_spine and edge['to'] not in branch_node_by_id)
                from_grid = grid_pos_by_id.get(edge['from'])
                to_grid = grid_pos_by_id.get(edge['to'])
                from_row = from_grid[1] if from_grid else 0
                to_row = to_grid[1] if to_grid else 0
                gutter_row = from_row if is_to_spine else to_row
                row_gutter_y = (
                    row_y[gutter_row] - _js_round(row_gaps[gutter_row - 1] / 2)
                    if gutter_row > 0
                    else None
                )
                pts, label_at = _route_branch_edge(
                    src,
                    dst,
                    is_from_spine=is_from_spine,
                    is_to_spine=is_to_spine,
                    from_row=from_row,
                    to_row=to_row,
                    branch_bounds=bounds,
                    row_gutter_y=row_gutter_y,
                    from_total_h=from_spine[2] if is_from_spine and from_spine else None,
                    to_total_h=dst_spine[2] if is_to_spine and dst_spine else None,
                    from_row_bottom=branch_row_bottom_by_id.get(edge['from']),
                    to_row_bottom=branch_row_bottom_by_id.get(edge['to']),
                    to_has_branches=is_to_spine and bool(actions_by_spine_id.get(edge['to'])),
                    lane_y=_lane_for_origin(edge['from']) if is_from_spine else None,
                    ret_y=ret_y if is_to_spine else None,
                    label=edge.get('label') or '',
                )
                built = {**edge, 'points': pts}
                if edge.get('label') and not edge.get('labelAt'):
                    built['labelAt'] = label_at
                edges.append(built)
        else:
            entry_pts, _ = _route_branch_edge(
                anchor[:2],
                branch_node_by_id[nodes[0]['id']],
                is_from_spine=True,
                to_row=0,
                branch_bounds=bounds,
                from_total_h=anchor[2],
                lane_y=_lane_for_origin(branch['from']),
            )
            edges.append({'from': branch['from'], 'to': nodes[0]['id'], 'points': entry_pts})
            for idx in range(len(nodes) - 1):
                a = nodes[idx]
                b = nodes[idx + 1]
                pts, label_at = _route_branch_edge(
                    branch_node_by_id[a['id']],
                    branch_node_by_id[b['id']],
                    from_row_bottom=branch_row_bottom_by_id.get(a['id']),
                    to_row_bottom=branch_row_bottom_by_id.get(b['id']),
                    label=a.get('nextLabel') or '',
                )
                built = {'from': a['id'], 'to': b['id'], 'points': pts}
                if a.get('nextLabel'):
                    built['label'] = a['nextLabel']
                    built['labelAt'] = label_at
                edges.append(built)

        clean_branch_nodes = [{k: v for k, v in n.items() if k != 'nextLabel'} for n in nodes]
        rest_branch = {k: v for k, v in branch.items() if k != 'cols'}
        placed_branches.append({**rest_branch, 'bounds': bounds, 'nodes': clean_branch_nodes, 'edges': edges})

    return {
        'nodes': clean_spine_nodes,
        'edges': spine_edges,
        'branches': placed_branches,
        'spine_by_id': spine_by_id,
        'actions_by_spine_id': actions_by_spine_id,
        'spine_max_x': spine_max_x,
        'spine_bottom': spine_bottom,
    }


def _route_same_lane_edge(
    src: tuple[dict, int, int],
    dst: tuple[dict, int, int],
    *,
    src_has_branches: bool = False,
    dst_has_branches: bool = False,
    label: str = '',
) -> tuple[list[list[int]], list[int]]:
    src_node, src_h, src_total_h = src
    dst_node, dst_h, dst_total_h = dst
    overlap_top = max(src_node['y'], dst_node['y'])
    overlap_bot = min(src_node['y'] + src_h, dst_node['y'] + dst_h)
    if overlap_top < overlap_bot:
        y = _js_round((overlap_top + overlap_bot) / 2)
        if src_node['x'] + src_node['width'] <= dst_node['x']:
            x1, x2 = src_node['x'] + src_node['width'], dst_node['x']
        else:
            x1, x2 = src_node['x'], dst_node['x'] + dst_node['width']
        return [[x1, y], [x2, y]], [_js_round((x1 + x2) / 2), _horizontal_label_y(y, label)]

    ax = _js_round(src_node['x'] + src_node['width'] / 2)
    bx = _js_round(dst_node['x'] + dst_node['width'] / 2)
    if dst_node['y'] >= src_node['y'] + src_h:
        ay = src_node['y'] + (src_total_h + BRANCH_ENTRY_CLEARANCE if src_has_branches else src_h)
        by = dst_node['y']
        mid_y = _js_round((ay + by) / 2)
        pts = [[ax, ay], [bx, by]] if ax == bx else [[ax, ay], [ax, mid_y], [bx, mid_y], [bx, by]]
        label_at = [_js_round((ax + bx) / 2), mid_y if ax == bx else _horizontal_label_y(mid_y, label)]
        return pts, label_at

    ay = src_node['y']
    by = dst_node['y'] + (dst_total_h + BRANCH_ENTRY_CLEARANCE if dst_has_branches else dst_h)
    mid_y = _js_round((ay + by) / 2)
    pts = [[ax, ay], [bx, by]] if ax == bx else [[ax, ay], [ax, mid_y], [bx, mid_y], [bx, by]]
    label_at = [_js_round((ax + bx) / 2), mid_y if ax == bx else _horizontal_label_y(mid_y, label)]
    return pts, label_at


def _lane_channel_x(ax: int, bx: int, obstacles: list[tuple[int, int]]) -> int:
    """Vertical x that clears every (left, right) obstacle with the least sideways travel."""
    def is_clear(x):
        return x >= 8 and all(x <= left - LANE_CHANNEL_PAD or x >= right + LANE_CHANNEL_PAD for left, right in obstacles)

    candidates = [ax, bx]
    for left, right in obstacles:
        candidates += [left - LANE_CHANNEL_OFFSET, right + LANE_CHANNEL_OFFSET]
    # min() keeps the first of equal costs, matching the JavaScript engine.
    return min((x for x in candidates if is_clear(x)), key=lambda x: abs(ax - x) + abs(x - bx))


def _route_cross_lane_edge(cross: dict, lanes: list[dict], used_channels: list[dict]) -> tuple[list[list[int]], list[int]]:
    """Route between lanes through the gutters only: leave the upper card, pass any lanes in between in a
    clear vertical channel, and turn on this edge's own track in the gutter above the lower lane."""
    edge, upper, lower, downward = cross['edge'], cross['upper'], cross['lower'], cross['downward']
    upper_node, upper_h, upper_total_h = lanes[upper]['spine_by_id'][edge['from'] if downward else edge['to']]
    lower_node = lanes[lower]['spine_by_id'][edge['to'] if downward else edge['from']][0]
    has_triggers = bool(lanes[upper]['actions_by_spine_id'].get(upper_node['id']))
    ax = _js_round(upper_node['x'] + upper_node['width'] / 2)
    bx = _js_round(lower_node['x'] + lower_node['width'] / 2)
    ay = upper_node['y'] + (upper_total_h + BRANCH_ENTRY_CLEARANCE if has_triggers else upper_h)
    obstacles = [
        (_js_round(n['x']), _js_round(n['x'] + n['width']))
        for lane in lanes[upper + 1:lower]
        for n in lane['nodes']
    ]
    obstacles += [(u['x'], u['x']) for u in used_channels if u['upper'] < lower and upper < u['lower']]
    cx = ax if lower - upper == 1 else _lane_channel_x(ax, bx, obstacles)
    if cx != ax:
        used_channels.append({'x': cx, 'upper': upper, 'lower': lower})
    exit_y = lanes[upper]['spine_bottom'] + cross['exit']
    track_y = lanes[lower]['top'] - cross['track']
    pts = [[ax, ay]]
    if cx != ax:
        pts += [[ax, exit_y], [cx, exit_y]]
    if cx != bx:
        pts += [[cx, track_y], [bx, track_y]]
    pts.append([bx, lower_node['y']])
    if not downward:
        pts.reverse()
    if cx != bx:
        return pts, [_js_round((cx + bx) / 2), _horizontal_label_y(track_y, edge.get('label'))]
    return pts, [bx, track_y - math.ceil(_estimate_edge_label_size(edge.get('label'))[1] / 2)]


def _lane_header_id(lane: dict, lane_idx: int) -> str:
    return lane.get('headerId') or (f"{lane['id']}-header" if lane.get('id') else f'lane-{lane_idx + 1}-header')


def _finite_number(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _validate_lane(lane: dict, lane_idx: int) -> None:
    name = f'Lane {lane_idx + 1}'
    if not isinstance(lane, dict) or not isinstance(lane.get('nodes'), list) or not lane['nodes']:
        raise ValueError(f'{name} requires at least one node')
    if lane.get('title') is not None and not isinstance(lane['title'], str):
        raise ValueError(f'{name} title must be text')
    if lane.get('platform') is not None and lane['platform'] not in PLATFORMS:
        raise ValueError(f'{name} platform must be desktop-web or mobile')
    if lane.get('headerWidth') is not None and not (_finite_number(lane['headerWidth']) and lane['headerWidth'] > 0):
        raise ValueError(f'{name} headerWidth must be a positive number')
    if lane.get('title'):
        header_id = _lane_header_id(lane, lane_idx)
        if not isinstance(header_id, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]*', header_id):
            raise ValueError(f'{name} header needs a CSS-safe node ID, not "{header_id}"; change the lane id or set headerId')


def layout_journey(
    spec: dict,
    *,
    base_dir: Path | str | None = None,
    default_provenance: dict | None = None,
    spine_gap: int = SPINE_GAP,
    lane_gap: int = LANE_GAP,
    max_branch_cols: int | None = None,
) -> dict:
    """Compute non-overlapping spine, lane, edge, and branch coordinates and hydrate image metadata."""
    resolved_base = Path(base_dir).resolve() if base_dir is not None else None
    merged_prov = {**(spec.get('defaultProvenance') or {}), **(default_provenance or {})} or None
    default_platform = spec.get('platform') or 'desktop-web'
    screens = _hydrate_screens(spec.get('screens'), resolved_base, merged_prov)

    graph_in = spec.get('graph') or {}
    raw_lanes = spec.get('lanes')
    has_single_nodes = spec.get('nodes') is not None or graph_in.get('nodes') is not None

    if raw_lanes is not None:
        if has_single_nodes:
            raise ValueError('layout_journey accepts either lanes or top-level nodes/graph.nodes, not both')
        if not isinstance(raw_lanes, list) or not raw_lanes:
            raise ValueError('layout_journey lanes must be a non-empty list')
        if not (_finite_number(lane_gap) and lane_gap >= 0):
            raise ValueError('laneGap must be a non-negative number')

        lane_node_owner: dict[str, int] = {}
        for lane_idx, lane in enumerate(raw_lanes):
            _validate_lane(lane, lane_idx)
            for node in lane['nodes']:
                nid = node['id']
                if nid in lane_node_owner:
                    raise ValueError(f'Duplicate node ID across lanes: {nid}')
                lane_node_owner[nid] = lane_idx

        top_branches_by_lane: list[list[dict]] = [[] for _ in raw_lanes]
        for branch in spec.get('branches') or []:
            owner = lane_node_owner.get(branch.get('from'))
            if owner is None:
                raise ValueError(f"Branch {branch['id']} references unknown spine screen: {branch.get('from')}")
            top_branches_by_lane[owner].append(branch)
        for lane_idx, lane in enumerate(raw_lanes):
            if lane.get('title'):
                header_id = _lane_header_id(lane, lane_idx)
                if header_id in lane_node_owner:
                    raise ValueError(f'Duplicate node ID: {header_id}')
                lane_node_owner[header_id] = lane_idx

        # Top-level edges inside one lane belong to that lane; the rest get their own track in the gutter above
        # the lower lane, and that gutter grows when its tracks and labels need more than `lane_gap`.
        same_lane_edges: list[list[dict]] = [[] for _ in raw_lanes]
        top_edges: list[dict] = []
        track_top = [LANE_TRACK_BOTTOM for _ in raw_lanes]
        exit_count = [0 for _ in raw_lanes]
        raw_top_edges = spec.get('edges') if spec.get('edges') is not None else graph_in.get('edges')
        for edge in raw_top_edges if isinstance(raw_top_edges, list) else []:
            src_lane = lane_node_owner.get(edge['from'])
            dst_lane = lane_node_owner.get(edge['to'])
            has_points = isinstance(edge.get('points'), list) and len(edge['points']) >= 2
            if not has_points and (src_lane is None or dst_lane is None):
                raise ValueError(f"Edge references unknown node: {edge['from']} -> {edge['to']}")
            if src_lane is not None and src_lane == dst_lane:
                same_lane_edges[src_lane].append(edge)
                continue
            if has_points:
                top_edges.append({'edge': edge, 'routed': False})
                continue
            upper, lower = min(src_lane, dst_lane), max(src_lane, dst_lane)
            track = track_top[lower]
            label_h = _estimate_edge_label_size(edge['label'])[1] + 7 if edge.get('label') else 0
            track_top[lower] += label_h + LANE_TRACK_GAP
            exit_offset = LANE_EXIT_OFFSET
            if lower - upper > 1:
                exit_offset += exit_count[upper] * LANE_EXIT_STEP
                exit_count[upper] += 1
            top_edges.append({
                'edge': edge, 'upper': upper, 'lower': lower, 'downward': src_lane == upper,
                'track': track, 'exit': exit_offset, 'routed': True,
            })

        has_any_header = any(bool(lane.get('title')) for lane in raw_lanes)
        max_header_w = (
            max((lane.get('headerWidth') or LANE_HEADER_W) for lane in raw_lanes if lane.get('title'))
            if has_any_header
            else 0
        )
        spine_start_x = CANVAS_PAD_X + max_header_w + LANE_HEADER_GAP if has_any_header else CANVAS_PAD_X

        clean_spine_nodes = []
        spine_edges = []
        placed_branches = []
        placed_lanes: list[dict] = []
        seen_node_ids: set[str] = set()
        seen_branch_ids: set[str] = set()
        cursor_y = CANVAS_PAD_Y
        canvas_max_x = CANVAS_PAD_X * 2
        canvas_max_y = CANVAS_PAD_Y * 2

        for lane_idx, lane in enumerate(raw_lanes):
            lane_branches = [*(lane.get('branches') or []), *top_branches_by_lane[lane_idx]]

            # Screens without their own platform carry the lane's, so the viewer shapes their cards to match.
            def with_platform(node, lane_platform=lane.get('platform')):
                if (
                    lane_platform
                    and node.get('kind') == 'screen'
                    and not node.get('platform')
                    and not screens.get(node.get('screen'), {}).get('platform')
                ):
                    return {**node, 'platform': lane_platform}
                return node

            header_spec = None
            if lane.get('title'):
                header_spec = {
                    'id': _lane_header_id(lane, lane_idx),
                    'kind': 'text',
                    'title': lane['title'],
                    'width': lane.get('headerWidth') or LANE_HEADER_W,
                }
                if lane.get('state'):
                    header_spec['state'] = lane['state']

            res = _layout_lane(
                [with_platform(n) for n in lane['nodes']],
                lane.get('edges'),
                [{**b, 'nodes': [with_platform(n) for n in b.get('nodes') or []]} for b in lane_branches],
                screens=screens,
                default_platform=lane.get('platform') or default_platform,
                start_x=spine_start_x,
                start_y=cursor_y,
                spine_gap=spine_gap,
                max_branch_cols=max_branch_cols,
                extra_edges=same_lane_edges[lane_idx],
                foreign_spine_ids=lane_node_owner,
                header_spec=header_spec,
                header_x=CANVAS_PAD_X,
            )
            placed_lanes.append({**res, 'top': cursor_y})

            for n in res['nodes']:
                if n['id'] in seen_node_ids:
                    raise ValueError(f"Duplicate node ID: {n['id']}")
                seen_node_ids.add(n['id'])
            for b in res['branches']:
                if b['id'] in seen_branch_ids:
                    raise ValueError(f"Duplicate branch ID: {b['id']}")
                seen_branch_ids.add(b['id'])
                for n in b['nodes']:
                    if n['id'] in seen_node_ids:
                        raise ValueError(f"Duplicate node ID: {n['id']}")
                    seen_node_ids.add(n['id'])

            # The explicit lane index lets the viewer move whole lanes without guessing them from coordinates.
            clean_spine_nodes.extend({**n, 'lane': lane_idx} for n in res['nodes'])
            spine_edges.extend(res['edges'])
            placed_branches.extend(res['branches'])
            canvas_max_x = max(canvas_max_x, res['spine_max_x'] + CANVAS_PAD_X)
            canvas_max_y = max(canvas_max_y, res['spine_bottom'] + CANVAS_PAD_Y)
            if lane_idx + 1 < len(raw_lanes):
                exits = LANE_EXIT_OFFSET + exit_count[lane_idx] * LANE_EXIT_STEP if exit_count[lane_idx] else 0
                tracks = track_top[lane_idx + 1] + LANE_EXIT_OFFSET if track_top[lane_idx + 1] > LANE_TRACK_BOTTOM else 0
                cursor_y = res['spine_bottom'] + max(lane_gap, exits + tracks)

        used_channels: list[dict] = []
        for cross in top_edges:
            edge = cross['edge']
            if not cross['routed']:
                spine_edges.append(edge)
                continue
            pts, label_at = _route_cross_lane_edge(cross, placed_lanes, used_channels)
            built = {**edge, 'points': pts}
            if edge.get('label') and not edge.get('labelAt'):
                built['labelAt'] = label_at
            spine_edges.append(built)
    else:
        spine_spec = spec.get('nodes') if spec.get('nodes') is not None else graph_in.get('nodes', [])
        if not spine_spec:
            raise ValueError('layout_journey requires at least one main-spine node')
        raw_main_edges = spec.get('edges') if spec.get('edges') is not None else graph_in.get('edges')
        res = _layout_lane(
            spine_spec,
            raw_main_edges,
            spec.get('branches') or [],
            screens=screens,
            default_platform=default_platform,
            start_x=CANVAS_PAD_X,
            start_y=CANVAS_PAD_Y,
            spine_gap=spine_gap,
            max_branch_cols=max_branch_cols,
        )
        clean_spine_nodes = res['nodes']
        spine_edges = res['edges']
        placed_branches = res['branches']
        canvas_max_x = res['spine_max_x'] + CANVAS_PAD_X
        canvas_max_y = res['spine_bottom'] + CANVAS_PAD_Y

    out = {
        'schemaVersion': 2,
        'id': spec['id'],
        'title': spec['title'],
    }
    for key in ('subtitle', 'platform', 'install', 'repo'):
        if key in spec and spec[key] is not None:
            out[key] = spec[key]
    out['screens'] = screens
    out['graph'] = {
        'width': graph_in.get('width') if graph_in.get('width') is not None else canvas_max_x,
        'height': graph_in.get('height') if graph_in.get('height') is not None else canvas_max_y,
        'nodes': clean_spine_nodes,
        'edges': spine_edges,
    }
    if placed_branches:
        out['branches'] = placed_branches
    if spec.get('nodeAliases'):
        out['nodeAliases'] = spec['nodeAliases']
    return out


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('spec', nargs='?', type=Path, help='Concise journey spec JSON (assets resolved relative to this file unless --base-dir is set)')
    parser.add_argument('--base-dir', type=Path, help='Base directory for resolving relative asset paths (default: spec parent directory)')
    parser.add_argument('-o', '--output', type=Path, help='Write hydrated Journey v2 JSON to this file (default: print to stdout)')
    parser.add_argument('--build', type=Path, metavar='SITE_DIR', help='Also validate and export the static site into SITE_DIR')
    parser.add_argument('--spine-gap', type=int, default=SPINE_GAP, help=f'Horizontal gap between main-spine nodes (default: {SPINE_GAP})')
    parser.add_argument('--lane-gap', type=int, default=LANE_GAP, help=f'Vertical gap between lanes in multi-lane specs (default: {LANE_GAP})')
    parser.add_argument('--max-branch-cols', type=int, help='Maximum columns inside auto-laid-out branches (default: 3)')
    parser.add_argument('--inspect', nargs='+', type=Path, metavar='IMAGE', help='Inspect PNG/JPEG/WebP dimensions and SHA-256 checksums without laying out a journey')
    args = parser.parse_args(argv)

    try:
        if args.inspect:
            results = [{**inspect_image(p), 'path': str(p)} for p in args.inspect]
            print(json.dumps(results[0] if len(results) == 1 else results, indent=2))
            return

        if not args.spec:
            parser.error('Provide a spec JSON path, or use --inspect IMAGE ...')

        spec_path = args.spec.resolve()
        base_dir = args.base_dir.resolve() if args.base_dir else spec_path.parent
        spec = json.loads(spec_path.read_text(encoding='utf-8'))
        journey = layout_journey(
            spec,
            base_dir=base_dir,
            spine_gap=args.spine_gap,
            lane_gap=args.lane_gap,
            max_branch_cols=args.max_branch_cols,
        )
        rendered = json.dumps(journey, indent=2, ensure_ascii=False) + '\n'

        if args.output:
            out_path = args.output.resolve()
            if args.build and journey['screens'] and out_path.parent != base_dir and not (out_path.parent / 'assets').is_dir():
                parser.exit(
                    1,
                    f'Cannot build journey: --output directory ({out_path.parent}) does not contain assets/; '
                    f'write journey.json alongside assets/ (e.g. {base_dir / "journey.json"}) or copy assets/ there first.\n',
                )
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(rendered, encoding='utf-8')
            branch_count = len(journey.get('branches', []))
            print(
                f"Wrote {out_path}: {len(journey['screens'])} screens, "
                f"{len(journey['graph']['nodes'])} main nodes, {branch_count} branches "
                f"({journey['graph']['width']}x{journey['graph']['height']})"
            )
            if args.build:
                try:
                    from build import build as build_site
                    build_site(out_path, args.build)
                except (ValueError, KeyError, TypeError, OSError) as error:
                    parser.exit(1, f'Cannot build journey: {error}\n')
        else:
            if args.build:
                parser.error('--build requires --output so build.py has a journey.json file alongside assets/')
            sys.stdout.write(rendered)
    except (ValueError, KeyError, TypeError, OSError) as error:
        parser.exit(1, f'Cannot lay out journey: {error}\n')


if __name__ == '__main__':
    main()
