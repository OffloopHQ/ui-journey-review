// Showcase-site-only enhancements (never bundled into offline user journey exports).
// Provides: privacy-first analytics forwarding, Command Palette feed/AI actions, and WebMCP tools.
(() => {
  const cfg = window.__SITE_CONFIG__ || {};
  const siteUrl = String(cfg.siteUrl || location.origin).replace(/\/+$/, '');
  const isProdOrigin = location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname);

  // ---------------------------------------------------------------------------
  // 1. Privacy-first, cookieless analytics dispatcher (pluggable, zero errors)
  // ---------------------------------------------------------------------------
  if (isProdOrigin && cfg.vercelAnalytics === true) {
    if (typeof window.va !== 'function') {
      window.va = function () { (window.vaq = window.vaq || []).push(arguments); };
    }
    for (const src of ['/_vercel/insights/script.js', '/_vercel/speed-insights/script.js']) {
      if (!document.querySelector(`script[src="${src}"]`)) {
        const s = document.createElement('script');
        s.src = src;
        s.defer = true;
        document.head.appendChild(s);
      }
    }
  }

  function track(name, props = {}) {
    try {
      if (typeof window.va === 'function') window.va('event', { name, data: props });
      if (typeof window.rybbit?.event === 'function') window.rybbit.event(name, props);
      if (typeof window.posthog?.capture === 'function') window.posthog.capture(name, props);
      if (typeof window.plausible === 'function') window.plausible(name, { props });
      if (typeof window.umami?.track === 'function') window.umami.track(name, props);
      if (typeof window.gtag === 'function') window.gtag('event', name, props);
    } catch {}
  }

  // Minimal ephemeral toast matching viewer OKLCH tokens for palette copy feedback
  let toastEl = null;
  let toastTimer = 0;
  function showToast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      Object.assign(toastEl.style, {
        position: 'fixed',
        left: '50%',
        bottom: '22px',
        transform: 'translateX(-50%) translateY(8px)',
        zIndex: '45',
        padding: '7px 14px',
        borderRadius: 'var(--radius-md, 16px)',
        background: 'var(--surface, #fff)',
        color: 'var(--ink, #171717)',
        border: '1px solid var(--line, rgba(0,0,0,.12))',
        boxShadow: 'var(--shadow-sm, 0 4px 14px rgba(0,0,0,.06))',
        fontSize: 'var(--text-sm, 12px)',
        fontWeight: '500',
        lineHeight: '1.35',
        opacity: '0',
        pointerEvents: 'none',
        transition: 'opacity 160ms ease, transform 180ms cubic-bezier(0.23, 1, 0.32, 1)',
      });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    clearTimeout(toastTimer);
    requestAnimationFrame(() => {
      toastEl.style.opacity = '1';
      toastEl.style.transform = 'translateX(-50%) translateY(0)';
    });
    toastTimer = setTimeout(() => {
      toastEl.style.opacity = '0';
      toastEl.style.transform = 'translateX(-50%) translateY(8px)';
    }, 1800);
  }

  async function copyText(text, label, eventName) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${label}`);
      track(eventName, { ok: true });
    } catch {
      showToast(`Copy failed — ${text}`);
      track(eventName, { ok: false });
    }
  }

  // Passive delegation for high-signal product funnel events
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('.header-install')) {
      track('copy_install_cmd', { command: cfg.installCmd || '' });
    } else if (target.closest('.header-repo')) {
      track('click_github', { repo: cfg.repo || '' });
    } else if (target.closest('.theme-button')) {
      const btn = target.closest('.theme-button');
      track('toggle_theme', { theme: btn.dataset.themeChoice || document.documentElement.dataset.theme || 'light' });
    } else if (target.closest('.branch-toggle')) {
      const btn = target.closest('.branch-toggle');
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      track('toggle_branch', { label: btn.textContent?.trim() || '', expanded });
    } else if (target.closest('.screen-trigger')) {
      const card = target.closest('[data-node-id]');
      track('open_screen_detail', { node: card?.dataset?.nodeId || '' });
    }
  }, { capture: true, passive: true });

  document.addEventListener('keydown', event => {
    if (((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') || event.key === '/') {
      track('open_palette', { trigger: event.key === '/' ? 'slash' : 'mod_k' });
    }
  }, { passive: true });

  // ---------------------------------------------------------------------------
  // 2. Command Palette (Cmd/Ctrl+K) Feed, Release & Agent Discovery Actions
  // ---------------------------------------------------------------------------
  const viewer = window.__UJR_VIEWER__;
  if (viewer && typeof viewer.addPaletteAction === 'function') {
    const actions = [
      {
        label: 'Copy npm install command (npm i ui-journey-review)',
        meta: 'npm',
        run: () => copyText(cfg.npmCmd || 'npm i ui-journey-review', 'npm install command', 'copy_npm_cmd'),
      },
      {
        label: 'Copy RSS / Atom feed URL (Release alerts)',
        meta: 'Feed',
        run: () => copyText(`${siteUrl}/feed.xml`, 'Atom feed URL', 'copy_feed_xml'),
      },
      {
        label: 'Copy JSON Feed URL (Release alerts)',
        meta: 'Feed',
        run: () => copyText(`${siteUrl}/feed.json`, 'JSON Feed URL', 'copy_feed_json'),
      },
      {
        label: 'Watch GitHub Releases',
        meta: 'Releases',
        run: () => {
          track('open_releases');
          window.open(`${cfg.repo || 'https://github.com/OffloopHQ/ui-journey-review'}/releases`, '_blank', 'noopener,noreferrer');
        },
      },
      {
        label: 'Open /llms.txt (Agent Quickstart)',
        meta: 'AI',
        run: () => {
          track('open_llms_txt');
          window.open('/llms.txt', '_blank', 'noopener,noreferrer');
        },
      },
      {
        label: 'Copy /llms-full.txt URL (Complete Docs)',
        meta: 'AI',
        run: () => copyText(`${siteUrl}/llms-full.txt`, 'llms-full.txt URL', 'copy_llms_full'),
      },
      {
        label: 'Open Agent Skills Discovery (/.well-known)',
        meta: 'RFC',
        run: () => {
          track('open_agent_skills_discovery');
          window.open('/.well-known/agent-skills/index.json', '_blank', 'noopener,noreferrer');
        },
      },
    ];
    if (cfg.subscribeUrl && /^https:\/\//.test(cfg.subscribeUrl)) {
      actions.unshift({
        label: 'Subscribe to release notes by email',
        meta: 'Subscribe',
        run: () => {
          track('open_email_subscribe');
          window.open(cfg.subscribeUrl, '_blank', 'noopener,noreferrer');
        },
      });
    }
    for (const action of actions) viewer.addPaletteAction(action);
  }

  // ---------------------------------------------------------------------------
  // 3. WebMCP (document.modelContext / navigator.modelContext) Tool Registration
  // ---------------------------------------------------------------------------
  const modelContext = document.modelContext || navigator.modelContext;
  const journey = window.JOURNEY;
  if (modelContext && typeof modelContext.registerTool === 'function' && viewer && journey) {
    const tools = [
      {
        name: 'list_journey_nodes',
        description: 'List all main spine screens, decision nodes, collapsible branches, and deep-link aliases in the UI Journey Review canvas.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
        execute: async () => ({
          id: journey.id,
          title: journey.title,
          subtitle: journey.subtitle,
          theme: viewer.getTheme(),
          mainNodes: journey.graph.nodes.map(n => ({ id: n.id, kind: n.kind, title: n.title, state: n.state || '' })),
          branches: (journey.branches || []).map(b => ({
            id: b.id,
            from: b.from,
            title: b.title,
            nodes: b.nodes.map(n => ({ id: n.id, kind: n.kind, title: n.title, state: n.state || '' })),
          })),
          aliases: journey.nodeAliases || {},
        }),
      },
      {
        name: 'focus_journey_node',
        description: 'Pan and zoom the interactive canvas to a specific screen, decision, or alias (e.g. "welcome", "waitlist", "billing", "chat"), optionally opening full-screen detail view.',
        inputSchema: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', description: 'Node ID or alias from list_journey_nodes.' },
            openDetail: { type: 'boolean', description: 'If true and the node is a screen, open its enlarged detail modal.' },
          },
          required: ['nodeId'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async ({ nodeId, openDetail = false }) => {
          const resolved = (journey.nodeAliases && journey.nodeAliases[nodeId]) || nodeId;
          viewer.focusNode(resolved, { animate: true });
          if (openDetail) viewer.openDetail(resolved, { animate: true });
          track('webmcp_focus_node', { node: resolved, openDetail });
          return { focused: resolved, openDetail };
        },
      },
      {
        name: 'toggle_journey_branch',
        description: 'Expand or collapse a secondary user-flow branch on the canvas (auth-branch, waitlist-branch, or onboarding-branch).',
        inputSchema: {
          type: 'object',
          properties: {
            branchId: { type: 'string', enum: (journey.branches || []).map(b => b.id) },
            expanded: { type: 'boolean', description: 'True to expand, false to collapse.' },
          },
          required: ['branchId', 'expanded'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async ({ branchId, expanded }) => {
          if (expanded) viewer.expandBranch(branchId);
          else viewer.collapseBranch(branchId);
          track('webmcp_toggle_branch', { branchId, expanded });
          return { branchId, expanded };
        },
      },
      {
        name: 'set_journey_theme',
        description: 'Switch the live UI Journey Review canvas between verified Light and Dark captures.',
        inputSchema: {
          type: 'object',
          properties: {
            theme: { type: 'string', enum: ['light', 'dark'] },
          },
          required: ['theme'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async ({ theme }) => {
          viewer.setTheme(theme, { animate: false });
          track('webmcp_set_theme', { theme });
          return { theme: viewer.getTheme() };
        },
      },
      {
        name: 'get_install_instructions',
        description: 'Return exact CLI commands and machine-readable endpoints for installing and using ui-journey-review.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
        execute: async () => ({
          version: cfg.version || '',
          agentSkillInstall: 'npx skills add OffloopHQ/ui-journey-review --skill ui-journey-review',
          npmInstall: cfg.npmCmd || 'npm i ui-journey-review',
          repo: cfg.repo || 'https://github.com/OffloopHQ/ui-journey-review',
          endpoints: {
            llmsTxt: `${siteUrl}/llms.txt`,
            llmsFullTxt: `${siteUrl}/llms-full.txt`,
            agentSkillsDiscovery: `${siteUrl}/.well-known/agent-skills/index.json`,
            atomFeed: `${siteUrl}/feed.xml`,
            jsonFeed: `${siteUrl}/feed.json`,
          },
        }),
      },
    ];

    for (const tool of tools) {
      Promise.resolve(modelContext.registerTool(tool)).catch(() => {});
    }
  }
})();
