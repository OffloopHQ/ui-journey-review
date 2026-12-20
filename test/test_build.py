"""Contract coverage run by the repository's affected-path CI job."""
import copy
import json
import re
from pathlib import Path
import sys
import tempfile
import unittest
from html.parser import HTMLParser

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / 'skills/ui-journey-review/scripts'
sys.path.insert(0, str(SCRIPTS_DIR))
from build import FONT_FILE, build, validate

EXAMPLE = ROOT / 'skills/ui-journey-review/assets/examples/viewer-walkthrough/journey.json'
# The project's intro site is built with this viewer; it is absent from an installed skill.
SITE = ROOT / 'site/journey.json'


class ExportParser(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.elements = []
        self.title = ''
        self.doctype = None
        self.in_title = False
        self.feed(html)

    def handle_decl(self, declaration):
        self.doctype = declaration

    def handle_starttag(self, tag, attrs):
        self.elements.append((tag, dict(attrs)))
        if tag == 'title':
            self.in_title = True

    def handle_endtag(self, tag):
        if tag == 'title':
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data


class JourneyBuildTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(EXAMPLE.read_text())

    def test_portable_export_has_no_atlas_dependency(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            build(EXAMPLE, output)
            document = ExportParser((output / 'index.html').read_text())
            self.assertEqual(document.doctype.lower(), 'doctype html')
            for tag, attribute in [('script', 'src'), ('link', 'href')]:
                for element_tag, attributes in document.elements:
                    if element_tag != tag or attribute not in attributes:
                        continue
                    name = attributes[attribute].split('?')[0]
                    if not name.startswith('data:'):
                        self.assertTrue((output / name).is_file(), name)
            self.assertTrue((output / FONT_FILE).is_file())
            self.assertNotIn('@import', (output / 'journey.css').read_text())
            self.assertEqual(len(list((output / 'assets').iterdir())), 4)

    def test_export_begins_with_the_html_doctype(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            build(EXAMPLE, output)
            html = (output / 'index.html').read_text()
            self.assertTrue(html.startswith('<!DOCTYPE html>'), html[:60])

    def test_theme_init_script_is_raw_javascript(self):
        # Script text is not entity-decoded in HTML, so an escaped quote would break the script.
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            build(EXAMPLE, output)
            html = (output / 'index.html').read_text()
            script = re.search(r'<script data-theme-init="">(.*?)</script>', html, re.S).group(1)
            self.assertNotRegex(script, r'&(?:quot|amp|lt|gt|#\d+);')
            preloads = json.loads(re.search(r'for\(var h of (\[.*?\])\)', script).group(1))
            self.assertTrue(preloads)
            self.assertTrue(all(src.startswith('assets/') for src in preloads), preloads)

    def test_runtime_makes_no_remote_requests(self):
        runtime = SCRIPTS_DIR
        source = (runtime / 'journey.js').read_text() + (runtime / 'journey.css').read_text()
        urls = re.findall(r"""https?://[^\s'"`)]+""", source)
        self.assertEqual(urls, ['http://www.w3.org/2000/svg'])

    def test_platform_must_be_known(self):
        validate({**self.data, 'platform': 'mobile'}, EXAMPLE.parent)
        self.data['screens']['zoom']['platform'] = 'tablet'
        with self.assertRaisesRegex(ValueError, 'platform'):
            validate(self.data, EXAMPLE.parent)

    def test_missing_dark_capture_is_rejected(self):
        del self.data['screens']['zoom']['variants']['dark']
        with self.assertRaisesRegex(ValueError, 'light and dark'):
            validate(self.data, EXAMPLE.parent)

    def test_replaced_image_is_rejected(self):
        self.data['screens']['zoom']['variants']['dark']['sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'checksum'):
            validate(self.data, EXAMPLE.parent)

    def test_external_asset_is_rejected(self):
        self.data['screens']['zoom']['variants']['dark']['src'] = 'assets/../../private.png'
        with self.assertRaisesRegex(ValueError, 'assets/'):
            validate(self.data, EXAMPLE.parent)

    def test_main_cannot_reference_collapsed_branch(self):
        branch_node = copy.deepcopy(self.data['graph']['nodes'].pop())
        self.data['branches'] = [{'id':'detail','from':'overview','title':'Details','action':'Open details',
            'bounds':{'x':0,'y':0,'width':1500,'height':1500},'nodes':[branch_node],'edges':[]}]
        with self.assertRaisesRegex(ValueError, 'collapsed node'):
            validate(self.data, EXAMPLE.parent)

    def test_branch_cannot_start_on_a_decision(self):
        self.data['graph']['nodes'].append({'id':'result','kind':'decision','title':'Ready?','x':0,'y':0})
        self.data['branches'] = [{'id':'detail','from':'result','title':'Details','action':'Open details',
            'bounds':{'x':0,'y':0,'width':500,'height':500},
            'nodes':[{'id':'detail-state','kind':'text','title':'State','x':0,'y':0}],'edges':[]}]
        with self.assertRaisesRegex(ValueError, 'main screen'):
            validate(self.data, EXAMPLE.parent)

    def test_missing_condition_position_is_rejected(self):
        del self.data['graph']['edges'][0]['labelAt']
        with self.assertRaisesRegex(ValueError, 'labelAt'):
            validate(self.data, EXAMPLE.parent)

    def test_optional_header_install_and_repo_are_validated(self):
        validate({**self.data, 'install': 'npx skills add OffloopHQ/ui-journey-review', 'repo': 'https://github.com/OffloopHQ/ui-journey-review'}, EXAMPLE.parent)
        with self.assertRaisesRegex(ValueError, 'install'):
            validate({**self.data, 'install': '   '}, EXAMPLE.parent)
        with self.assertRaisesRegex(ValueError, 'repo'):
            validate({**self.data, 'repo': 'javascript:alert(1)'}, EXAMPLE.parent)

    def test_note_kind_is_rejected(self):
        self.data['graph']['nodes'].append({'id': 'explain', 'kind': 'note', 'title': 'Note', 'x': 0, 'y': 0, 'width': 400})
        with self.assertRaisesRegex(ValueError, 'invalid kind'):
            validate(self.data, EXAMPLE.parent)

    @unittest.skipUnless(SITE.is_file(), 'intro site not present')
    def test_intro_site_builds(self):
        with tempfile.TemporaryDirectory() as directory:
            build(SITE, Path(directory))
            self.assertTrue((Path(directory) / 'index.html').is_file())

    def test_build_optimizes_loading_waterfall_and_strips_runtime_provenance(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            build(EXAMPLE, output)
            data_js = (output / 'journey-data.js').read_text()
            self.assertNotIn('"provenance"', data_js)
            self.assertNotIn('"sha256"', data_js)
            self.assertRegex(data_js, r'"lqip":-?\d+')
            document = ExportParser((output / 'index.html').read_text())
            preloads = [attrs for tag, attrs in document.elements if tag == 'link' and attrs.get('rel') == 'preload']
            image_preloads = [a for a in preloads if a.get('as') == 'image']
            self.assertTrue(image_preloads, 'opening screenshots are preloaded')
            self.assertEqual(image_preloads[0].get('fetchpriority'), 'high')
            scripts = [attrs for tag, attrs in document.elements if tag == 'script']
            init_scripts = [s for s in scripts if 'data-theme-init' in s]
            ext_scripts = [s for s in scripts if 'src' in s]
            self.assertEqual(len(init_scripts), 1, 'blocking zero-FOUC theme init script is present')
            self.assertEqual(len(ext_scripts), 2, 'external runtime scripts are separate')
            self.assertTrue(all('defer' in s for s in ext_scripts), 'external scripts defer execution')

    def test_title_is_serialized_as_text(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'source'
            source.mkdir()
            # No screens are needed for a single factual state node.
            data = {'schemaVersion':2,'id':'text','title':'<script>alert(1)</script>',
                    'screens':{},'graph':{'width':500,'height':500,'nodes':[
                        {'id':'state','kind':'text','title':'Done','x':10,'y':10}], 'edges':[]}}
            path = source / 'journey.json'
            path.write_text(json.dumps(data))
            output = Path(directory) / 'output'
            build(path, output)
            html = (output / 'index.html').read_text()
            self.assertTrue(html.startswith('<!DOCTYPE html>'), 'export must start with clean HTML5 doctype (no XML prolog)')
            document = ExportParser(html)
            self.assertEqual(document.title, data['title'])
            self.assertEqual(len([tag for tag, attrs in document.elements if tag == 'script']), 3)
            self.assertNotIn('<script>alert(1)</script>', html)

    def test_validate_gives_helpful_error_for_layout_spec(self):
        spec = {
            'id': 'spec-only',
            'title': 'Concise spec',
            'defaultProvenance': {'sourceRevision': 'abc'},
            'screens': {},
            'nodes': [{'id': 'start', 'kind': 'text', 'title': 'Start'}],
        }
        with self.assertRaisesRegex(ValueError, r'layout\.py'):
            validate(spec, EXAMPLE.parent)


if __name__ == '__main__':
    unittest.main()
