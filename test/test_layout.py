"""Tests for zero-dependency skill layout.py and build.py CLI flags (--validate, --serve)."""
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / 'skills/ui-journey-review/scripts'
sys.path.insert(0, str(SCRIPTS_DIR))
from build import build, validate
from layout import inspect_image, layout_journey, read_image_dimensions

EXAMPLE_DIR = ROOT / 'skills/ui-journey-review/assets/examples/viewer-walkthrough'
EXAMPLE_JSON = EXAMPLE_DIR / 'journey.json'


class SkillLayoutAndCliTests(unittest.TestCase):
    def test_read_image_dimensions_png_jpeg_webp(self):
        # Real PNG from bundled example
        info = inspect_image(EXAMPLE_DIR / 'assets/outline-light.png')
        self.assertEqual(info['format'], 'png')
        self.assertGreater(info['width'], 0)
        self.assertGreater(info['height'], 0)
        self.assertEqual(len(info['sha256']), 64)

        # Synthetic JPEG (SOI + valid 17-byte SOF0 segment with 640x480)
        jpeg = bytearray([0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08])
        jpeg += struct.pack('>HH', 480, 640)
        jpeg += bytes([0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9])
        self.assertEqual(read_image_dimensions(bytes(jpeg)), (640, 480, 'jpeg'))

        # Synthetic WebP VP8X (1024x768)
        vp8x = bytearray(b'RIFF\x00\x00\x00\x00WEBPVP8X' + b'\x00' * 14)
        w, h = 1024 - 1, 768 - 1
        vp8x[24:27] = bytes([w & 0xFF, (w >> 8) & 0xFF, (w >> 16) & 0xFF])
        vp8x[27:30] = bytes([h & 0xFF, (h >> 8) & 0xFF, (h >> 16) & 0xFF])
        self.assertEqual(read_image_dimensions(bytes(vp8x)), (1024, 768, 'webp'))

        # Synthetic WebP VP8L (320x240)
        bits = (320 - 1) | ((240 - 1) << 14)
        vp8l = b'RIFF\x00\x00\x00\x00WEBPVP8L\x00\x00\x00\x00\x2f' + struct.pack('<I', bits)
        self.assertEqual(read_image_dimensions(vp8l), (320, 240, 'webp'))

    def test_layout_journey_hydrates_and_places_non_overlapping_branches(self):
        spec = {
            'id': 'auto-skill-flow',
            'title': 'Auto Layout Skill Flow',
            'subtitle': 'Hydrated via layout.py',
            'defaultProvenance': {
                'sourceRevision': 'abc1234',
                'device': 'Chrome 1280x820',
                'runtime': 'Chromium',
                'locale': 'en',
                'captureDate': '2026-12-13T21:00:00+08:00',
                'fixture': True,
            },
            'screens': {
                'overview': {
                    'title': 'Overview',
                    'variants': {
                        'light': {'src': 'assets/outline-light.png'},
                        'dark': {'src': 'assets/outline-dark.png'},
                    },
                },
                'zoom': {
                    'title': 'Zoomed view',
                    'variants': {
                        'light': {'src': 'assets/zoom-light.png'},
                        'dark': {'src': 'assets/zoom-dark.png'},
                    },
                },
            },
            'nodes': [
                {'id': 'start', 'kind': 'text', 'title': 'Start', 'nextLabel': 'Open'},
                {'id': 'overview', 'kind': 'screen', 'screen': 'overview', 'title': 'Overview', 'nextLabel': 'Zoom in'},
                {'id': 'zoom', 'kind': 'screen', 'screen': 'zoom', 'title': 'Zoomed'},
            ],
            'branches': [
                {
                    'id': 'branch-a',
                    'from': 'overview',
                    'title': 'Branch A',
                    'action': 'Explore A',
                    'nodes': [
                        {'id': 'a1', 'kind': 'screen', 'screen': 'zoom', 'title': 'A1'},
                        {'id': 'a2', 'kind': 'text', 'title': 'A2'},
                    ],
                },
                {
                    'id': 'branch-b',
                    'from': 'zoom',
                    'title': 'Branch B',
                    'action': 'Explore B',
                    'nodes': [
                        {'id': 'b1', 'kind': 'screen', 'screen': 'overview', 'title': 'B1'},
                    ],
                },
            ],
        }

        journey = layout_journey(spec, base_dir=EXAMPLE_DIR)
        files = validate(journey, EXAMPLE_DIR)
        self.assertEqual(len(files), 4)
        self.assertEqual(journey['schemaVersion'], 2)
        self.assertNotIn('defaultProvenance', journey)

        b1, b2 = journey['branches'][0]['bounds'], journey['branches'][1]['bounds']
        self.assertGreater(b2['x'], b1['x'] + b1['width'], 'sibling branches must not overlap horizontally')

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            shutil.copytree(EXAMPLE_DIR / 'assets', tmp_path / 'assets')
            spec_path = tmp_path / 'spec.json'
            out_json = tmp_path / 'journey.json'
            site_dir = tmp_path / 'site'
            spec_path.write_text(json.dumps(spec), encoding='utf-8')

            proc = subprocess.run(
                [sys.executable, str(SCRIPTS_DIR / 'layout.py'), str(spec_path), '--output', str(out_json), '--build', str(site_dir)],
                capture_output=True, text=True, check=True,
            )
            self.assertIn('Wrote', proc.stdout)
            self.assertIn('Built auto-skill-flow: 4 verified captures', proc.stdout)
            self.assertTrue((site_dir / 'index.html').is_file())

    def test_layout_cli_inspect_and_build_cli_validate_and_serve(self):
        # layout.py --inspect
        inspect_proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / 'layout.py'), '--inspect', str(EXAMPLE_DIR / 'assets/outline-light.png')],
            capture_output=True, text=True, check=True,
        )
        parsed = json.loads(inspect_proc.stdout)
        self.assertEqual(parsed['format'], 'png')
        self.assertEqual(len(parsed['sha256']), 64)

        # build.py --validate
        val_proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / 'build.py'), str(EXAMPLE_JSON), '--validate'],
            capture_output=True, text=True, check=True,
        )
        self.assertIn('Valid viewer-walkthrough: 4 verified captures', val_proc.stdout)

        # build.py --serve --port 0
        with subprocess.Popen(
            [sys.executable, str(SCRIPTS_DIR / 'build.py'), str(EXAMPLE_JSON), '--serve', '--port', '0', '--host', '127.0.0.1'],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        ) as serve_proc:
            try:
                url = None
                assert serve_proc.stdout is not None
                for line in serve_proc.stdout:
                    m = re.search(r'http://127\.0\.0\.1:\d+', line)
                    if m:
                        url = m.group(0)
                        break
                self.assertIsNotNone(url, 'build.py --serve should print preview URL')
                with urlopen(url, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    html = resp.read().decode('utf-8')
                    self.assertIn('journey-data.js', html)
            finally:
                serve_proc.terminate()
                serve_proc.wait(timeout=5)

    def test_symlink_escape_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outside = root / 'outside'
            proj = root / 'proj'
            (proj / 'assets').mkdir(parents=True)
            outside.mkdir()
            secret = outside / 'secret.png'
            shutil.copyfile(EXAMPLE_DIR / 'assets/outline-light.png', secret)
            link = proj / 'assets/evil.png'
            os.symlink(secret, link)
            info = inspect_image(secret)
            data = {
                'schemaVersion': 2,
                'id': 'symlink-test',
                'title': 'Symlink Test',
                'screens': {
                    's1': {
                        'title': 'S1',
                        'variants': {
                            theme: {
                                'src': 'assets/evil.png',
                                'width': info['width'],
                                'height': info['height'],
                                'sha256': info['sha256'],
                                'provenance': {
                                    'sourceRevision': 'r1', 'device': 'd', 'runtime': 'r',
                                    'locale': 'en', 'captureDate': '2026-12-13', 'fixture': True, 'theme': theme,
                                },
                            }
                            for theme in ('light', 'dark')
                        },
                    },
                },
                'graph': {
                    'width': 400, 'height': 400,
                    'nodes': [{'id': 'n1', 'kind': 'screen', 'screen': 's1', 'title': 'N1', 'x': 10, 'y': 10}],
                    'edges': [],
                },
            }
            with self.assertRaisesRegex(ValueError, 'missing or external capture'):
                validate(data, proj)

    def test_branch_horizontal_routing_next_label_and_collapsed_canvas_height(self):
        spec = {
            'id': 'branch-routing',
            'title': 'Branch routing regression',
            'defaultProvenance': {
                'sourceRevision': 'rev1',
                'device': 'Chrome 1280x820',
                'runtime': 'Chromium',
                'locale': 'en',
                'captureDate': '2026-12-15T00:00:00Z',
                'fixture': True,
            },
            'screens': {
                'overview': {
                    'title': 'Overview',
                    'variants': {
                        'light': {'src': 'assets/outline-light.png'},
                        'dark': {'src': 'assets/outline-dark.png'},
                    },
                },
                'zoom': {
                    'title': 'Zoom',
                    'variants': {
                        'light': {'src': 'assets/zoom-light.png'},
                        'dark': {'src': 'assets/zoom-dark.png'},
                    },
                },
            },
            'nodes': [
                {'id': 'main-overview', 'kind': 'screen', 'screen': 'overview', 'title': 'Overview'},
            ],
            'branches': [
                {
                    'id': 'auto-chain',
                    'from': 'main-overview',
                    'title': 'Auto chained branch',
                    'action': 'Explore auto chain',
                    'nodes': [
                        {'id': 'step-1', 'kind': 'screen', 'screen': 'zoom', 'title': 'Step 1', 'nextLabel': 'Retry'},
                        {'id': 'step-2', 'kind': 'screen', 'screen': 'overview', 'title': 'Step 2'},
                    ],
                },
                {
                    'id': 'explicit-edges',
                    'from': 'main-overview',
                    'title': 'Explicit branch edges',
                    'action': 'Explore explicit',
                    'nodes': [
                        {'id': 'e1', 'kind': 'screen', 'screen': 'zoom', 'title': 'E1'},
                        {'id': 'e2', 'kind': 'screen', 'screen': 'overview', 'title': 'E2'},
                    ],
                    'edges': [
                        {'from': 'main-overview', 'to': 'e1'},
                        {'from': 'e1', 'to': 'e2', 'label': 'Next'},
                    ],
                },
            ],
        }
        journey = layout_journey(spec, base_dir=EXAMPLE_DIR)
        validate(journey, EXAMPLE_DIR)

        # Collapsed initial canvas height should NOT include collapsed branch height
        self.assertLess(journey['graph']['height'], journey['branches'][0]['bounds']['y'])

        # Auto-chained branch: nextLabel stripped & horizontal edge connects right-edge -> left-edge cleanly
        b_auto = journey['branches'][0]
        self.assertNotIn('nextLabel', b_auto['nodes'][0])
        self.assertEqual(len(b_auto['edges']), 2)
        chain_edge = b_auto['edges'][1]
        self.assertEqual(chain_edge['from'], 'step-1')
        self.assertEqual(chain_edge['to'], 'step-2')
        self.assertEqual(chain_edge['label'], 'Retry')
        n1, n2 = b_auto['nodes']
        self.assertEqual(len(chain_edge['points']), 2)
        self.assertEqual(chain_edge['points'][0][0], n1['x'] + n1['width'])
        self.assertEqual(chain_edge['points'][1][0], n2['x'])
        self.assertEqual(chain_edge['points'][0][1], chain_edge['points'][1][1])

        # Explicit main -> branch edge lands at bounds.y (not cutting through header) and horizontal edge stays horizontal
        b_exp = journey['branches'][1]
        entry_edge, sibling_edge = b_exp['edges']
        self.assertEqual(entry_edge['points'][-1][1], b_exp['bounds']['y'])
        e1, e2 = b_exp['nodes']
        self.assertEqual(sibling_edge['points'][0][0], e1['x'] + e1['width'])
        self.assertEqual(sibling_edge['points'][1][0], e2['x'])
        self.assertEqual(sibling_edge['points'][0][1], sibling_edge['points'][1][1])

        # --output in a different directory without assets/ fails cleanly without writing dangling journey.json
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            shutil.copytree(EXAMPLE_DIR / 'assets', tmp_path / 'assets')
            spec_path = tmp_path / 'spec.json'
            spec_path.write_text(json.dumps(spec), encoding='utf-8')
            other_json = tmp_path / 'other-dir' / 'journey.json'
            other_site = tmp_path / 'other-dir' / 'site'
            proc = subprocess.run(
                [sys.executable, str(SCRIPTS_DIR / 'layout.py'), str(spec_path), '--output', str(other_json), '--build', str(other_site)],
                capture_output=True, text=True,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn('Cannot build journey:', proc.stderr)
            self.assertFalse(other_json.exists(), 'should not leave broken journey.json behind')

    def test_multi_branch_triggers_long_labels_and_wrapped_branch_rows(self):
        spec = {
            'id': 'multi-branch-layout',
            'title': 'Multi Branch & Long Labels',
            'defaultProvenance': {
                'sourceRevision': 'rev1',
                'device': 'Chrome 1440x960',
                'runtime': 'Chromium',
                'locale': 'en',
                'captureDate': '2026-12-16T00:00:00Z',
                'fixture': True,
            },
            'screens': {
                'overview': {
                    'title': 'Overview',
                    'variants': {
                        'light': {'src': 'assets/outline-light.png'},
                        'dark': {'src': 'assets/outline-dark.png'},
                    },
                },
                'zoom': {
                    'title': 'Zoom',
                    'variants': {
                        'light': {'src': 'assets/zoom-light.png'},
                        'dark': {'src': 'assets/zoom-dark.png'},
                    },
                },
            },
            'nodes': [
                {
                    'id': 's1',
                    'kind': 'screen',
                    'screen': 'overview',
                    'title': 'Landing / (Open mode)',
                    'state': 'Start for free → /login',
                    'nextLabel': 'Unregistered user creates workspace',
                },
                {
                    'id': 's2',
                    'kind': 'screen',
                    'screen': 'zoom',
                    'title': 'Sign up',
                    'nextLabel': 'Signed in without permission',
                },
                {
                    'id': 's3',
                    'kind': 'text',
                    'title': 'Done',
                    'state': 'Continues downstream',
                },
            ],
            'branches': [
                {
                    'id': 'b1',
                    'from': 's1',
                    'title': 'Invite-required & Waitlist',
                    'action': 'If registrationAccess = invite_required',
                    'nodes': [
                        {
                            'id': 'b1a',
                            'kind': 'screen',
                            'screen': 'zoom',
                            'title': 'Waitlist intake form with extended validation headline',
                            'state': 'Multi-line email and invite code requirements for workspace access',
                            'nextLabel': 'Invalid email',
                        },
                        {'id': 'b1b', 'kind': 'screen', 'screen': 'overview', 'title': 'Inline validation', 'nextLabel': 'Valid submit → POST /waitlist'},
                        {'id': 'b1c', 'kind': 'screen', 'screen': 'zoom', 'title': 'Joined', 'state': 'Rank + referrals', 'nextLabel': 'Check Pricing'},
                        {'id': 'b1d', 'kind': 'screen', 'screen': 'overview', 'title': 'Pricing (Invite-required)', 'state': 'Switch CTA'},
                    ],
                },
                {
                    'id': 'b2',
                    'from': 's1',
                    'title': 'Referral Link',
                    'action': 'Open /invite/referral#<token>',
                    'nodes': [{'id': 'b2a', 'kind': 'screen', 'screen': 'overview', 'title': 'Referral preview'}],
                },
                {
                    'id': 'b3',
                    'from': 's1',
                    'title': 'Shared Links',
                    'action': 'Arrive via /share/channel or /share/file',
                    'nodes': [{'id': 'b3a', 'kind': 'screen', 'screen': 'zoom', 'title': 'Shared preview'}],
                },
                {
                    'id': 'b4',
                    'from': 's1',
                    'title': 'Protected Site Gate',
                    'action': 'Arrive via /site-access',
                    'nodes': [{'id': 'b4a', 'kind': 'screen', 'screen': 'overview', 'title': 'Sign in required'}],
                },
                {
                    'id': 'b5',
                    'from': 's2',
                    'title': 'Verification Outcomes',
                    'action': 'Other verification outcomes',
                    'nodes': [{'id': 'b5a', 'kind': 'screen', 'screen': 'zoom', 'title': 'Expired link'}],
                },
            ],
        }

        journey = layout_journey(spec, base_dir=EXAMPLE_DIR)
        validate(journey, EXAMPLE_DIR)

        s1, s2, s3 = journey['graph']['nodes']
        # Long spine labels widen gaps beyond default 104px so pills do not clip adjacent cards
        self.assertGreater(s2['x'] - (s1['x'] + s1['width']), 180)
        self.assertGreater(s3['x'] - (s2['x'] + s2['width']), 180)

        # Collapsed canvas height covers all 4 wrapped trigger pill rows while staying above branch bounds.y
        b1, b2, b3, b4, b5 = journey['branches']
        self.assertLess(journey['graph']['height'], b1['bounds']['y'])
        # s1 card bottom (440 * 760/1200 + ~70 = ~350) + 4 rows of trigger pills (~184) = ~590
        self.assertGreater(b1['bounds']['y'], s1['y'] + 520)

        # Entry arrow starts strictly below all wrapped trigger pills on s1
        b1_entry = b1['edges'][0]
        self.assertGreater(b1_entry['points'][0][1], s1['y'] + 500)
        self.assertLess(b1_entry['points'][0][1], b1_entry['points'][1][1])

        # Branches from different origin nodes (s1 vs s2) use separate horizontal bus lanes
        s1_lane_y = b2['edges'][0]['points'][1][1]
        s2_lane_y = b5['edges'][0]['points'][1][1]
        self.assertNotEqual(s1_lane_y, s2_lane_y)

        # Long horizontal branch label widens col gap between b1b and b1c
        b1b, b1c, b1d = b1['nodes'][1], b1['nodes'][2], b1['nodes'][3]
        self.assertGreater(b1c['x'] - (b1b['x'] + b1b['width']), 160)

        # Wrapped row-wrap edge ("Check Pricing") clears BOTH tall row-0 sibling (b1a) and shorter b1c
        wrap_edge = [e for e in b1['edges'] if e['from'] == 'b1c' and e['to'] == 'b1d'][0]
        self.assertEqual(wrap_edge['label'], 'Check Pricing')
        b1a = b1['nodes'][0]
        approx_img_h = round(440 * (760 / 1200))
        self.assertGreater(wrap_edge['labelAt'][1], b1a['y'] + approx_img_h + 80 + 20)
        self.assertGreater(wrap_edge['labelAt'][1], b1c['y'] + approx_img_h + 60 + 20)
        self.assertLess(wrap_edge['labelAt'][1], b1d['y'] - 20)

        # Sibling branches stay strictly non-overlapping horizontally
        for prev, nxt in zip(journey['branches'], journey['branches'][1:]):
            self.assertGreater(nxt['bounds']['x'], prev['bounds']['x'] + prev['bounds']['width'])

    def test_explicit_branch_routing_return_upward_labeled_lanes_and_narrow_wrap(self):
        spec = {
            'id': 'explicit-branch-routing',
            'title': 'Explicit Branch Routing',
            'defaultProvenance': {
                'sourceRevision': 'rev1',
                'device': 'Chrome 1440x960',
                'runtime': 'Chrome',
                'locale': 'en',
                'captureDate': '2026-12-16T00:00:00Z',
                'fixture': True,
            },
            'screens': {
                'overview': {
                    'title': 'Overview',
                    'variants': {
                        'light': {'src': 'assets/outline-light.png'},
                        'dark': {'src': 'assets/outline-dark.png'},
                    },
                },
                'mobile': {
                    'title': 'Mobile',
                    'platform': 'mobile',
                    'variants': {
                        'light': {'src': 'assets/zoom-light.png'},
                        'dark': {'src': 'assets/zoom-dark.png'},
                    },
                },
            },
            'nodes': [
                {'id': 's1', 'kind': 'screen', 'screen': 'overview', 'title': 'Start', 'nextLabel': 'Primary flow\nsecond line'},
                {'id': 's2', 'kind': 'screen', 'screen': 'overview', 'title': 'Next step'},
            ],
            'branches': [
                {
                    'id': 'b1',
                    'from': 's1',
                    'title': 'Explicit routes',
                    'action': 'Open routes',
                    'cols': 2,
                    'nodes': [
                        {'id': 'b1a', 'kind': 'screen', 'screen': 'overview', 'title': 'Long row-0 card wrapping across multiple lines cleanly', 'state': 'Tall row 0 sibling'},
                        {'id': 'b1b', 'kind': 'screen', 'screen': 'overview', 'title': 'Sibling'},
                        {'id': 'b1c', 'kind': 'screen', 'screen': 'overview', 'title': 'Row 1 target'},
                    ],
                    'edges': [
                        {'from': 's1', 'to': 'b1b', 'label': 'Enter row 0\nline two\nline three'},
                        {'from': 's1', 'to': 'b1c', 'label': 'Deep entry row 1'},
                        {'from': 'b1c', 'to': 'b1b', 'label': 'Retry up'},
                        {'from': 'b1c', 'to': 's2', 'label': 'Return to spine'},
                    ],
                },
                {
                    'id': 'b2',
                    'from': 's2',
                    'title': 'Mobile col-1',
                    'action': 'Compact mobile branch trigger',
                    'cols': 1,
                    'nodes': [
                        {'id': 'm1', 'kind': 'screen', 'screen': 'mobile', 'title': 'Step 1', 'nextLabel': 'Very long explanatory transition label in 1-col mobile flow'},
                        {'id': 'm2', 'kind': 'screen', 'screen': 'mobile', 'title': 'Step 2'},
                    ],
                },
                {
                    'id': 'b3',
                    'from': 's2',
                    'title': 'Labeled second origin',
                    'action': 'Trigger s2 edge label',
                    'nodes': [{'id': 'x1', 'kind': 'screen', 'screen': 'overview', 'title': 'Alt'}],
                    'edges': [
                        {'from': 's2', 'to': 'x1', 'label': 'Lane 1 label'},
                        {'from': 'x1', 'to': 's1', 'label': 'Return\nto main\nspine'},
                    ],
                },
            ],
        }
        journey = layout_journey(spec, base_dir=EXAMPLE_DIR)
        validate(journey, EXAMPLE_DIR)

        spine_edge = journey['graph']['edges'][0]
        self.assertLessEqual(spine_edge['labelAt'][1], spine_edge['points'][0][1] - 28)

        b1, b2, b3 = journey['branches']
        row0_edge = [e for e in b1['edges'] if e['from'] == 's1' and e['to'] == 'b1b'][0]
        row1_edge = [e for e in b1['edges'] if e['from'] == 's1' and e['to'] == 'b1c'][0]
        retry_edge = [e for e in b1['edges'] if e['from'] == 'b1c' and e['to'] == 'b1b'][0]
        return_edge = [e for e in b1['edges'] if e['from'] == 'b1c' and e['to'] == 's2'][0]

        self.assertEqual(row0_edge['points'][-1][1], b1['bounds']['y'])
        self.assertGreaterEqual(row0_edge['points'][1][1] - row0_edge['points'][0][1], 60)
        self.assertEqual(len(row1_edge['points']), 6)
        approx_img_h = round(440 * (760 / 1200))
        self.assertGreater(retry_edge['labelAt'][1], b1['nodes'][0]['y'] + approx_img_h + 80)
        s2 = journey['graph']['nodes'][1]
        self.assertEqual(len(return_edge['points']), 6)
        self.assertGreaterEqual(return_edge['points'][-1][1], s2['y'] + 340 + 8)
        self.assertNotEqual(return_edge['points'][-1][0], b2['edges'][0]['points'][0][0])
        self.assertLess(return_edge['points'][3][1], b1['bounds']['y'])
        b1a, b1b = b1['nodes'][0], b1['nodes'][1]
        for px, py in return_edge['points'][1:-1]:
            in_b1a = b1a['x'] < px < b1a['x'] + b1a['width'] and b1a['y'] < py < b1a['y'] + approx_img_h + 80
            in_b1b = b1b['x'] < px < b1b['x'] + b1b['width'] and b1b['y'] < py < b1b['y'] + approx_img_h + 60
            self.assertFalse(in_b1a or in_b1b)
        self.assertGreaterEqual(b3['edges'][0]['points'][1][1] - row0_edge['points'][1][1], 70)
        multi_ret_edge = [e for e in b3['edges'] if e['from'] == 'x1' and e['to'] == 's1'][0]
        self.assertGreaterEqual(multi_ret_edge['labelAt'][1] - 31, b3['edges'][0]['points'][1][1] + 12)
        self.assertLess(multi_ret_edge['labelAt'][1] + 31, b3['bounds']['y'])
        self.assertGreater(b2['bounds']['width'], b2['nodes'][0]['width'] + 56)
        self.assertGreater(b3['bounds']['x'], b2['bounds']['x'] + b2['bounds']['width'])

        side_aligned = layout_journey({
            'id': 'side-x-align',
            'title': 'Side X Align',
            'defaultProvenance': spec['defaultProvenance'],
            'screens': {
                'overview': spec['screens']['overview'],
            },
            'nodes': [
                {'id': 'n1', 'kind': 'screen', 'screen': 'overview', 'title': 'S1', 'nextLabel': 'Yes — Proceed →'},
                {'id': 'n2', 'kind': 'screen', 'screen': 'overview', 'title': 'S2'},
            ],
            'branches': [{
                'id': 'b',
                'from': 'n1',
                'title': 'Two rows',
                'action': 'Open',
                'cols': 1,
                'nodes': [
                    {'id': 'r0', 'kind': 'screen', 'screen': 'overview', 'title': 'R0', 'width': 748},
                    {'id': 'r1', 'kind': 'screen', 'screen': 'overview', 'title': 'R1', 'width': 748},
                ],
                'edges': [
                    {'from': 'n1', 'to': 'r0'},
                    {'from': 'r0', 'to': 'r1'},
                    {'from': 'n2', 'to': 'r1', 'label': 'Aligned side'},
                ],
            }],
        }, base_dir=EXAMPLE_DIR)
        sn1, sn2 = side_aligned['graph']['nodes']
        self.assertEqual(sn2['x'] - (sn1['x'] + sn1['width']), 158)
        sb = side_aligned['branches'][0]
        ax_side_edge = [e for e in sb['edges'] if e['from'] == 'n2' and e['to'] == 'r1'][0]
        self.assertEqual(len(ax_side_edge['points']), 4)
        self.assertGreater(ax_side_edge['points'][1][1], sb['nodes'][0]['y'] + 300)

        vert_aligned = layout_journey({
            'id': 'vert-x-align',
            'title': 'Vertical X Align',
            'defaultProvenance': spec['defaultProvenance'],
            'screens': {
                'overview': spec['screens']['overview'],
            },
            'nodes': [
                {'id': 'v1', 'kind': 'screen', 'screen': 'overview', 'title': 'V1', 'x': 84},
            ],
            'branches': [
                {
                    'id': 'vb1',
                    'from': 'v1',
                    'title': 'Aligned',
                    'action': 'Vert',
                    'nodes': [{'id': 'va', 'kind': 'screen', 'screen': 'overview', 'title': 'VA'}],
                    'edges': [{'from': 'v1', 'to': 'va', 'label': 'Enter VA\nline 2'}],
                },
                {
                    'id': 'vb2',
                    'from': 'v1',
                    'title': 'Sibling',
                    'action': 'Right',
                    'nodes': [{'id': 'vb', 'kind': 'screen', 'screen': 'overview', 'title': 'VB'}],
                    'edges': [{'from': 'v1', 'to': 'vb', 'label': 'Enter VB'}],
                },
            ],
        }, base_dir=EXAMPLE_DIR)
        vb1, vb2 = vert_aligned['branches']
        self.assertEqual(len(vb1['edges'][0]['points']), 2)
        self.assertLess(vb1['edges'][0]['labelAt'][1] + 22, vb2['edges'][0]['points'][1][1])

    def test_multi_lane_layout_headers_branches_cross_edges_and_validation(self):
        spec = {
            'id': 'multi-lane-flow',
            'title': 'Multi-Lane Product Journey',
            'subtitle': 'Desktop + iOS lanes',
            'platform': 'desktop-web',
            'defaultProvenance': {
                'sourceRevision': 'rev-multi',
                'device': 'Chrome 1280x820',
                'runtime': 'Chromium',
                'locale': 'en',
                'captureDate': '2026-12-19T19:30:00+08:00',
                'fixture': True,
            },
            'screens': {
                'overview': {
                    'title': 'Overview',
                    'variants': {
                        'light': {'src': 'assets/outline-light.png'},
                        'dark': {'src': 'assets/outline-dark.png'},
                    },
                },
                'zoom': {
                    'title': 'Zoom',
                    'variants': {
                        'light': {'src': 'assets/zoom-light.png'},
                        'dark': {'src': 'assets/zoom-dark.png'},
                    },
                },
            },
            'lanes': [
                {
                    'id': 'lane1',
                    'title': 'Lane 1 · Desktop',
                    'state': 'Onboarding & setup',
                    'nodes': [
                        {'id': 'l1-a', 'kind': 'screen', 'screen': 'overview', 'title': 'Step 1', 'nextLabel': 'Continue'},
                        {'id': 'l1-b', 'kind': 'screen', 'screen': 'zoom', 'title': 'Step 2'},
                    ],
                    'branches': [
                        {
                            'id': 'l1-auth',
                            'from': 'l1-a',
                            'title': 'Sign in',
                            'action': 'Sign in modal',
                            'nodes': [
                                {'id': 'l1-auth-1', 'kind': 'screen', 'screen': 'zoom', 'title': 'Device code'},
                            ],
                        },
                    ],
                },
                {
                    'id': 'lane2',
                    'title': 'Lane 2 · Mobile',
                    'state': 'Companion flow',
                    'platform': 'mobile',
                    'nodes': [
                        {'id': 'l2-a', 'kind': 'screen', 'screen': 'overview', 'title': 'Mobile 1', 'nextLabel': 'Next'},
                        {'id': 'l2-b', 'kind': 'screen', 'screen': 'zoom', 'title': 'Mobile 2'},
                    ],
                },
            ],
            'branches': [
                {
                    'id': 'l2-err',
                    'from': 'l2-a',
                    'title': 'Offline error',
                    'action': 'Offline state',
                    'nodes': [
                        {'id': 'l2-err-1', 'kind': 'text', 'title': 'Offline', 'state': 'Retry when connected'},
                    ],
                },
            ],
            'edges': [
                {'from': 'l1-b', 'to': 'l2-b', 'label': 'Syncs to mobile'},
            ],
        }

        journey = layout_journey(spec, base_dir=EXAMPLE_DIR, lane_gap=96)
        files = validate(journey, EXAMPLE_DIR)
        self.assertEqual(len(files), 4)
        self.assertEqual(journey['schemaVersion'], 2)

        nodes_by_id = {n['id']: n for n in journey['graph']['nodes']}
        self.assertIn('lane1-header', nodes_by_id)
        self.assertIn('lane2-header', nodes_by_id)
        # Lane spines align in crisp columns after the lane headers.
        self.assertEqual(nodes_by_id['l1-a']['x'], nodes_by_id['l2-a']['x'])
        self.assertEqual(nodes_by_id['lane1-header']['x'], nodes_by_id['lane2-header']['x'])
        # Lane 1 header->first edge connects dead-center horizontally.
        header_edge = [e for e in journey['graph']['edges'] if e['from'] == 'lane1-header' and e['to'] == 'l1-a'][0]
        self.assertEqual(header_edge['points'][0][1], header_edge['points'][1][1])
        self.assertGreater(header_edge['points'][0][1], nodes_by_id['l1-a']['y'] + 40)
        # Lane 2 sits cleanly below Lane 1's spine + triggers (compact collapsed view, no giant blank void).
        self.assertGreater(nodes_by_id['l2-a']['y'], nodes_by_id['l1-a']['y'] + 200)
        # Per-lane platform default applied to Lane 2 screen width.
        self.assertEqual(nodes_by_id['l2-a']['width'], 200)
        self.assertEqual(nodes_by_id['l1-a']['width'], 440)
        # Both lane-level and top-level branches were placed under their respective lanes.
        branches_by_id = {b['id']: b for b in journey['branches']}
        self.assertEqual(set(branches_by_id), {'l1-auth', 'l2-err'})
        self.assertLess(branches_by_id['l1-auth']['bounds']['y'], branches_by_id['l2-err']['bounds']['y'])
        # Cross-lane edge routed cleanly with labelAt.
        cross_edge = [e for e in journey['graph']['edges'] if e['from'] == 'l1-b' and e['to'] == 'l2-b'][0]
        self.assertGreaterEqual(len(cross_edge['points']), 2)
        self.assertIn('labelAt', cross_edge)

        # Helpful validator error if lanes spec is passed directly to build.py validate.
        with self.assertRaisesRegex(ValueError, 'layout\\.py'):
            validate(spec, EXAMPLE_DIR)

        # Mutually exclusive lanes and top-level nodes rejected.
        with self.assertRaisesRegex(ValueError, 'not both'):
            layout_journey({**spec, 'nodes': [{'id': 'extra', 'kind': 'text', 'title': 'Extra'}]}, base_dir=EXAMPLE_DIR)

        # Duplicate node IDs across lanes rejected.
        dup_spec = json.loads(json.dumps(spec))
        self.assertEqual([nodes_by_id[i]['lane'] for i in ('lane1-header', 'l1-a', 'l2-a')], [0, 0, 1])
        for patch, message in (
            ({'platform': 'ios'}, 'Lane 2 platform must be desktop-web or mobile'),
            ({'id': '2nd'}, 'Lane 2 header needs a CSS-safe node ID'),
            ({'headerWidth': 0}, 'Lane 2 headerWidth'),
        ):
            bad_spec = json.loads(json.dumps(spec))
            bad_spec['lanes'][1].update(patch)
            with self.assertRaisesRegex(ValueError, message):
                layout_journey(bad_spec, base_dir=EXAMPLE_DIR)
        with self.assertRaisesRegex(ValueError, 'laneGap must be a non-negative number'):
            layout_journey(spec, base_dir=EXAMPLE_DIR, lane_gap=-200)
        dup_spec['lanes'][1]['nodes'][0]['id'] = 'l1-a'
        with self.assertRaisesRegex(ValueError, 'Duplicate node ID'):
            layout_journey(dup_spec, base_dir=EXAMPLE_DIR)


if __name__ == '__main__':
    unittest.main()
