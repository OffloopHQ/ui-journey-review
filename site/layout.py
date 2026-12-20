"""Lay out the intro site as a focused real-product iOS user journey review:
  Native iOS New User Journey: Landing to Chat (23 states × Light/Dark = 46 captures from Offloop on iPhone 17 Pro, iOS 27.0)

Total: 23 unique screens · 46 verified Light/Dark Retina captures · 3 collapsible branches.
Run from the repository root:
    python3 site/layout.py site/journey.json
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

out = Path(sys.argv[1])
site_dir = out.parent


def webp_info(path: Path):
    data = path.read_bytes()
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        chunk = data[12:16]
        if chunk == b'VP8X':
            w = 1 + (data[24] | (data[25] << 8) | (data[26] << 16))
            h = 1 + (data[27] | (data[28] << 8) | (data[29] << 16))
        elif chunk == b'VP8L' and data[20] == 0x2f:
            bits = struct.unpack('<I', data[21:25])[0]
            w = (bits & 0x3fff) + 1
            h = ((bits >> 14) & 0x3fff) + 1
        elif chunk == b'VP8 ':
            w = struct.unpack('<H', data[26:28])[0] & 0x3fff
            h = struct.unpack('<H', data[28:30])[0] & 0x3fff
        else:
            raise ValueError(f'Unsupported WebP chunk: {chunk!r}')
        return w, h, hashlib.sha256(data).hexdigest()
    w, h = struct.unpack('>II', data[16:24])
    return w, h, hashlib.sha256(data).hexdigest()


# Precomputed Lean Rada 20-bit Oklab 3x2 LQIP integers (zero-JS pure-CSS blurry placeholders).
SITE_LQIPS = {
    'ios-auth-error-dark.webp': -174748,
    'ios-auth-error-light.webp': 524260,
    'ios-billing-activation-dark.webp': -174820,
    'ios-billing-activation-light.webp': 524252,
    'ios-billing-member-dark.webp': -174820,
    'ios-billing-member-light.webp': 524252,
    'ios-billing-read-error-dark.webp': -524260,
    'ios-billing-read-error-light.webp': 524252,
    'ios-captcha-error-dark.webp': -524260,
    'ios-captcha-error-light.webp': 524252,
    'ios-channel-chat-dark.webp': -195557,
    'ios-channel-chat-light.webp': 524251,
    'ios-connector-sheet-dark.webp': -180197,
    'ios-connector-sheet-light.webp': 180187,
    'ios-conversations-dark.webp': -262108,
    'ios-conversations-light.webp': 524252,
    'ios-email-signin-dark.webp': -518885,
    'ios-email-signin-light.webp': 524251,
    'ios-email-verify-dark.webp': -518884,
    'ios-email-verify-error-dark.webp': -174821,
    'ios-email-verify-error-light.webp': 180187,
    'ios-email-verify-light.webp': 524251,
    'ios-google-inflight-dark.webp': -174748,
    'ios-google-inflight-light.webp': 524260,
    'ios-invite-code-dark.webp': -524260,
    'ios-invite-code-light.webp': 524252,
    'ios-onboarding-chat-dark.webp': -196572,
    'ios-onboarding-chat-light.webp': 524260,
    'ios-onboarding-interests-dark.webp': -453340,
    'ios-onboarding-interests-light.webp': 524260,
    'ios-onboarding-setup-error-dark.webp': -453341,
    'ios-onboarding-setup-error-light.webp': 524259,
    'ios-onboarding-workspace-dark.webp': -453341,
    'ios-onboarding-workspace-light.webp': 524259,
    'ios-open-reg-error-dark.webp': -174748,
    'ios-open-reg-error-light.webp': 524260,
    'ios-waitlist-card-dark.webp': 524251,
    'ios-waitlist-card-light.webp': 524251,
    'ios-waitlist-invite-error-dark.webp': -174756,
    'ios-waitlist-invite-error-light.webp': 524252,
    'ios-waitlist-load-error-dark.webp': -524261,
    'ios-waitlist-load-error-light.webp': 524251,
    'ios-waitlist-referral-dark.webp': -179173,
    'ios-waitlist-referral-light.webp': 524251,
    'ios-welcome-dark.webp': -174748,
    'ios-welcome-light.webp': 524260,
}


def make_ios_screen(key: str, title: str):
    variants = {}
    for theme in ('light', 'dark'):
        name = f'ios-{key}-{theme}.webp'
        rel = f'assets/{name}'
        w, h, digest = webp_info(site_dir / rel)
        variant = {
            'src': rel,
            'width': w,
            'height': h,
            'sha256': digest,
            'provenance': {
                'sourceRevision': 'offloop-ios-demo',
                'fixture': True,
                'device': 'iPhone 17 Pro (2x Retina)',
                'runtime': 'iOS 27.0',
                'theme': theme,
                'locale': 'en_US',
                'captureDate': '2026-12-13',
            },
        }
        if name in SITE_LQIPS:
            variant['lqip'] = SITE_LQIPS[name]
        variants[theme] = variant
    return {
        'title': title,
        'platform': 'mobile',
        'historical': False,
        'versionLabel': 'iPhone 17 Pro · iOS 27.0 fixture',
        'variants': variants,
    }


IOS_SPECS = [
    ('welcome', 'Welcome to Offloop'),
    ('google-inflight', 'Google sign-in in progress'),
    ('email-signin', 'Continue with Email'),
    ('email-verify', 'Check your email'),
    ('email-verify-error', 'Email verification error'),
    ('auth-error', 'Sign-in error'),
    ('captcha-error', 'Verification could not load'),
    ('waitlist-card', 'Waitlist card'),
    ('waitlist-referral', 'Invite your people'),
    ('waitlist-load-error', 'Waitlist load failed'),
    ('invite-code', 'Enter invite code'),
    ('waitlist-invite-error', 'Invalid invite code'),
    ('open-reg-error', 'Open registration failed'),
    ('onboarding-interests', 'Pick what you need to offloop'),
    ('onboarding-workspace', 'Setting up your workspace'),
    ('connector-sheet', 'Connector connected'),
    ('onboarding-setup-error', 'Workspace setup failed'),
    ('billing-activation', 'Set up your billing account'),
    ('billing-member', 'Billing setup (member)'),
    ('billing-read-error', 'Unable to check billing'),
    ('onboarding-chat', 'Loopie welcome chat'),
    ('conversations', 'Conversations'),
    ('channel-chat', 'Channel chat'),
]

screens = {key: make_ios_screen(key, title) for key, title in IOS_SPECS}
nodes, edges, branches = [], [], []


def node(**n):
    nodes.append(n)
    return n


def edge(a, b, pts, label=None, at=None, tone=None, into=edges):
    e = {'from': a, 'to': b, 'points': pts}
    if label:
        e['label'] = label
        e['labelAt'] = at
    if tone:
        e['tone'] = tone
    into.append(e)


def hline(a, b, ax, bx, y, label=None, into=edges, dy=-22):
    edge(a, b, [[ax + 12, y], [bx - 12, y]], label,
         [round((ax + bx) / 2), y + dy] if label else None, into=into)


def shift_points(pts, dx, dy=0):
    return [[x + dx, y + dy] for x, y in pts]


def add_ios_edge(a, b, pts, label=None, at=None, tone=None, into=edges):
    edge(
        a, b,
        shift_points(pts, DX_IOS),
        label,
        [at[0] + DX_IOS, at[1]] if at else None,
        tone=tone,
        into=into,
    )


MID = 366
DX_IOS = 350

# Opening framing anchor — concise agent-facing usage guide
node(id='start', kind='text', x=28, y=MID - 68, width=264,
     title='For Coding Agents',
     state='1. npx skills add OffloopHQ/ui-journey-review\n2. Capture real Light/Dark states → assets/\n3. Run layout.py + build.py (zero deps)\n4. Inspect in browser & deliver REVIEW.md')

# =============================================================================
# Native iOS · New User Journey: Landing to Chat (23 screens, 46 captures)
# =============================================================================
IOS_MAIN_NODES = [
    {'id': 'welcome', 'kind': 'screen', 'title': 'Welcome to Offloop', 'state': 'Landing · Google or Email', 'screen': 'welcome', 'x': 60, 'y': 90, 'width': 200},
    {'id': 'auth-method', 'kind': 'decision', 'title': 'Sign-in\nmethod?', 'x': 360, 'y': 328, 'width': 176},
    {'id': 'email-signin', 'kind': 'screen', 'title': 'Continue with Email', 'state': 'Email & password sheet', 'screen': 'email-signin', 'x': 650, 'y': 90, 'width': 200},
    {'id': 'email-verify', 'kind': 'screen', 'title': 'Check your email', 'state': 'New email · polling link', 'screen': 'email-verify', 'x': 980, 'y': 90, 'width': 200},
    {'id': 'admission-gate', 'kind': 'decision', 'title': 'Registration\ninvite required?', 'x': 1320, 'y': 328, 'width': 180},
    {'id': 'waitlist-card', 'kind': 'screen', 'title': 'Waitlist card', 'state': '#1,343 · Fixed light theme', 'screen': 'waitlist-card', 'x': 1650, 'y': 90, 'width': 200},
    {'id': 'invite-code', 'kind': 'screen', 'title': 'Enter invite code', 'state': '6-character invite gate', 'screen': 'invite-code', 'x': 2000, 'y': 90, 'width': 200},
    {'id': 'onboarding-gate', 'kind': 'decision', 'title': 'Onboarding\nrequired?', 'x': 2380, 'y': 328, 'width': 180},
    {'id': 'onboarding-interests', 'kind': 'screen', 'title': 'Pick interests', 'state': 'Step 1 · Selected · Continue active', 'screen': 'onboarding-interests', 'x': 2720, 'y': 90, 'width': 200},
    {'id': 'onboarding-workspace', 'kind': 'screen', 'title': 'Workspace setup', 'state': 'Step 2 · Tools & name', 'screen': 'onboarding-workspace', 'x': 3060, 'y': 90, 'width': 200},
    {'id': 'billing-gate', 'kind': 'decision', 'title': 'Billing entry\nactive?', 'x': 3400, 'y': 328, 'width': 180},
    {'id': 'onboarding-chat', 'kind': 'screen', 'title': 'Loopie welcome chat', 'state': 'Loopie direct chat · Welcome', 'screen': 'onboarding-chat', 'x': 3760, 'y': 90, 'width': 200},
    {'id': 'conversations', 'kind': 'screen', 'title': 'Conversations', 'state': 'Loopie first (D10) · Channels', 'screen': 'conversations', 'x': 2720, 'y': 780, 'width': 200},
    {'id': 'channel-chat', 'kind': 'screen', 'title': 'Channel chat', 'state': 'launch-review · Matched avatars', 'screen': 'channel-chat', 'x': 3060, 'y': 780, 'width': 200},
    {'id': 'billing-activation', 'kind': 'screen', 'title': 'Billing activation', 'state': 'Web setup · 3D card gate', 'screen': 'billing-activation', 'x': 3390, 'y': 780, 'width': 200},
]
for raw_node in IOS_MAIN_NODES:
    node(**{**raw_node, 'x': raw_node['x'] + DX_IOS})

# Closing anchor
node(id='exported', kind='text', x=4460, y=MID - 52, width=230,
     title='One static folder', state='46 verified captures · Zero backend · Share anywhere')

hline('start', 'welcome', 292, 410, MID, 'Install & run')

add_ios_edge('welcome', 'auth-method', [[260, 366], [360, 366]])
add_ios_edge('auth-method', 'email-signin', [[536, 366], [650, 366]], 'Email', [593, 344])
add_ios_edge('email-signin', 'email-verify', [[850, 366], [980, 366]], 'New email', [915, 344])
add_ios_edge('email-verify', 'admission-gate', [[1180, 366], [1320, 366]], 'Verified', [1250, 344])
add_ios_edge('auth-method', 'admission-gate', [[448, 328], [448, 34], [1410, 34], [1410, 328]], 'Continue with Google · OAuth', [929, 34])
add_ios_edge('admission-gate', 'waitlist-card', [[1500, 366], [1650, 366]], 'Waitlisted', [1575, 344])
add_ios_edge('waitlist-card', 'invite-code', [[1850, 366], [2000, 366]], 'Enter invite code', [1925, 344])
add_ios_edge('admission-gate', 'invite-code', [[1410, 404], [1410, 680], [2100, 680], [2100, 592]], 'Not waitlisted', [1560, 660])
add_ios_edge('invite-code', 'onboarding-gate', [[2200, 366], [2380, 366]], 'Valid code', [2285, 344])
add_ios_edge('admission-gate', 'onboarding-gate', [[1410, 404], [1410, 745], [2290, 745], [2290, 366], [2380, 366]], 'Open / Admitted', [1580, 725])
add_ios_edge('waitlist-card', 'onboarding-gate', [[1750, 90], [1750, 34], [2470, 34], [2470, 328]], 'Admitted on poll / return', [2110, 34])
add_ios_edge('onboarding-gate', 'onboarding-interests', [[2560, 366], [2720, 366]], 'New user', [2640, 344])
add_ios_edge('onboarding-interests', 'onboarding-workspace', [[2920, 366], [3060, 366]], 'Continue', [2990, 344])
add_ios_edge('onboarding-workspace', 'billing-gate', [[3260, 366], [3400, 366]], 'Confirm', [3330, 344])
add_ios_edge('billing-gate', 'onboarding-chat', [[3580, 366], [3760, 366]], 'Active', [3670, 344])
add_ios_edge('billing-gate', 'billing-activation', [[3490, 404], [3490, 780]], 'Payment required', [3490, 620])
add_ios_edge('billing-activation', 'onboarding-chat', [[3590, 1056], [3860, 1056], [3860, 592]], "I've completed setup", [3735, 1034])
add_ios_edge('onboarding-gate', 'conversations', [[2470, 404], [2470, 1056], [2720, 1056]], 'Already onboarded', [2595, 1034])
add_ios_edge('conversations', 'channel-chat', [[2920, 1056], [3060, 1056]], 'Auto-open / Tap', [2990, 1034])

hline('onboarding-chat', 'exported', 4310, 4460, MID, 'build.py')

# 3 collapsible spatial branches below the iOS flow
# Branch 1: x = 370 .. 1430 (w = 1060)
branches.append({
    'id': 'auth-branch',
    'from': 'welcome',
    'title': 'Auth in-flight & errors',
    'action': 'Auth states',
    'bounds': {'x': 20 + DX_IOS, 'y': 1340, 'width': 1060, 'height': 630},
    'nodes': [
        {'id': 'google-inflight', 'kind': 'screen', 'title': 'Google in flight', 'state': 'Signing in with Google', 'screen': 'google-inflight', 'x': 60 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'auth-error', 'kind': 'screen', 'title': 'Sign-in error', 'state': 'Callback failure toast', 'screen': 'auth-error', 'x': 310 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'captcha-error', 'kind': 'screen', 'title': 'Verification error', 'state': 'Captcha load failed · Retry', 'screen': 'captcha-error', 'x': 560 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'email-verify-error', 'kind': 'screen', 'title': 'Polling error', 'state': 'Network lost · Check again', 'screen': 'email-verify-error', 'x': 810 + DX_IOS, 'y': 1430, 'width': 200},
    ],
    'edges': [
        {'from': 'welcome', 'to': 'google-inflight', 'points': shift_points([[160, 640], [160, 1430]], DX_IOS), 'label': 'Google tap', 'labelAt': [160 + DX_IOS, 1364]},
        {'from': 'welcome', 'to': 'auth-error', 'points': shift_points([[160, 640], [160, 1384], [410, 1384], [410, 1430]], DX_IOS), 'tone': 'error', 'label': 'Auth failed', 'labelAt': [310 + DX_IOS, 1364]},
        {'from': 'email-signin', 'to': 'captcha-error', 'points': shift_points([[750, 592], [750, 1384], [660, 1384], [660, 1430]], DX_IOS), 'tone': 'error', 'label': 'Captcha failed', 'labelAt': [660 + DX_IOS, 1364]},
        {'from': 'email-verify', 'to': 'email-verify-error', 'points': shift_points([[1080, 592], [1080, 1384], [910, 1384], [910, 1430]], DX_IOS), 'tone': 'error', 'label': 'Poll failed', 'labelAt': [950 + DX_IOS, 1364]},
    ],
})

# Branch 2: x = 1510 .. 2570 (w = 1060, 80px clear of Branch 1)
branches.append({
    'id': 'waitlist-branch',
    'from': 'waitlist-card',
    'title': 'Waitlist referrals & errors',
    'action': 'Waitlist states',
    'bounds': {'x': 1160 + DX_IOS, 'y': 1340, 'width': 1060, 'height': 630},
    'nodes': [
        {'id': 'open-reg-error', 'kind': 'screen', 'title': 'Open reg failed', 'state': 'Returns to Welcome + toast', 'screen': 'open-reg-error', 'x': 1200 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'waitlist-referral', 'kind': 'screen', 'title': 'Invite your people', 'state': 'Move up your waitlist', 'screen': 'waitlist-referral', 'x': 1450 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'waitlist-load-error', 'kind': 'screen', 'title': 'Waitlist load failed', 'state': 'Retry, invite code, sign out', 'screen': 'waitlist-load-error', 'x': 1700 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'waitlist-invite-error', 'kind': 'screen', 'title': 'Invalid invite code', 'state': 'Error toast · Keeps input', 'screen': 'waitlist-invite-error', 'x': 1950 + DX_IOS, 'y': 1430, 'width': 200},
    ],
    'edges': [
        {'from': 'admission-gate', 'to': 'open-reg-error', 'points': shift_points([[1410, 404], [1410, 1384], [1300, 1384], [1300, 1430]], DX_IOS), 'tone': 'error', 'label': 'Auto-admit failed', 'labelAt': [1300 + DX_IOS, 1364]},
        {'from': 'waitlist-card', 'to': 'waitlist-referral', 'points': shift_points([[1750, 640], [1750, 1384], [1550, 1384], [1550, 1430]], DX_IOS), 'label': 'Move up waitlist', 'labelAt': [1550 + DX_IOS, 1364]},
        {'from': 'waitlist-card', 'to': 'waitlist-load-error', 'points': shift_points([[1750, 640], [1750, 1384], [1800, 1384], [1800, 1430]], DX_IOS), 'tone': 'error', 'label': 'Read failed', 'labelAt': [1820 + DX_IOS, 1364]},
        {'from': 'invite-code', 'to': 'waitlist-invite-error', 'points': shift_points([[2100, 592], [2100, 1384], [2050, 1384], [2050, 1430]], DX_IOS), 'tone': 'error', 'label': 'Invalid code', 'labelAt': [2050 + DX_IOS, 1364]},
    ],
})

# Branch 3: x = 2930 .. 3990 (w = 1060, 360px clear of Branch 2)
branches.append({
    'id': 'onboarding-branch',
    'from': 'onboarding-workspace',
    'title': 'Connectors, errors & billing',
    'action': 'Setup states',
    'bounds': {'x': 2580 + DX_IOS, 'y': 1340, 'width': 1060, 'height': 630},
    'nodes': [
        {'id': 'connector-sheet', 'kind': 'screen', 'title': 'Connector connected', 'state': 'Optional Vault OAuth sheet', 'screen': 'connector-sheet', 'x': 2620 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'onboarding-setup-error', 'kind': 'screen', 'title': 'Setup failed', 'state': 'Toast · Preserves draft', 'screen': 'onboarding-setup-error', 'x': 2870 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'billing-member', 'kind': 'screen', 'title': 'Billing (member)', 'state': 'Prompt to ask admin', 'screen': 'billing-member', 'x': 3120 + DX_IOS, 'y': 1430, 'width': 200},
        {'id': 'billing-read-error', 'kind': 'screen', 'title': 'Billing check failed', 'state': 'Unable to verify · Retry', 'screen': 'billing-read-error', 'x': 3370 + DX_IOS, 'y': 1430, 'width': 200},
    ],
    'edges': [
        {'from': 'onboarding-workspace', 'to': 'connector-sheet', 'points': shift_points([[3160, 640], [3160, 710], [3325, 710], [3325, 1384], [2720, 1384], [2720, 1430]], DX_IOS), 'label': 'Connect tool', 'labelAt': [2720 + DX_IOS, 1364]},
        {'from': 'onboarding-workspace', 'to': 'onboarding-setup-error', 'points': shift_points([[3160, 640], [3160, 710], [3325, 710], [3325, 1384], [2970, 1384], [2970, 1430]], DX_IOS), 'tone': 'error', 'label': 'Confirm failed', 'labelAt': [2970 + DX_IOS, 1364]},
        {'from': 'billing-activation', 'to': 'billing-member', 'points': shift_points([[3490, 1295], [3490, 1384], [3220, 1384], [3220, 1430]], DX_IOS), 'label': 'Non-admin member', 'labelAt': [3220 + DX_IOS, 1364]},
        {'from': 'billing-activation', 'to': 'billing-read-error', 'points': shift_points([[3490, 1295], [3490, 1384], [3470, 1384], [3470, 1430]], DX_IOS), 'tone': 'error', 'label': 'Check failed', 'labelAt': [3505 + DX_IOS, 1364]},
    ],
})

# Keep base canvas tightly fitted to the main flow; expanded branches grow the viewport dynamically.
max_x = max(n['x'] + n['width'] for n in nodes)
max_y = max(n['y'] + 520 for n in nodes)

data = {
    'schemaVersion': 2,
    'id': 'ui-journey-review',
    'title': 'UI Journey Review',
    'subtitle': 'Review UI user flows on an interactive pan-and-zoom canvas.',
    'install': 'npx skills add OffloopHQ/ui-journey-review',
    'repo': 'https://github.com/OffloopHQ/ui-journey-review',
    'platform': 'mobile',
    'screens': screens,
    'graph': {'width': max_x + 80, 'height': max_y + 60, 'nodes': nodes, 'edges': edges},
    'branches': branches,
    'nodeAliases': {
        'what': 'start',
        'ios': 'welcome',
        'landing': 'welcome',
        'login': 'welcome',
        'waitlist': 'waitlist-card',
        'invite': 'invite-code',
        'onboarding': 'onboarding-interests',
        'billing': 'billing-activation',
        'chat': 'onboarding-chat',
        'loopie': 'onboarding-chat',
        'use': 'exported',
    },
}

out.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
print(f"Wrote {out}: {len(screens)} unique screens ({len(screens)*2} verified captures), {len(nodes)} main nodes, {len(branches)} branches ({data['graph']['width']}x{data['graph']['height']})")
