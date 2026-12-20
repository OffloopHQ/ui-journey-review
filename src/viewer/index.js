import { mountJourney } from './runtime.js';
import { VIEWER_CSS } from './styles.js';

export { mountJourney, VIEWER_CSS };

let sharedSheet = null;
const registeredFonts = new Set();

function ensureFontFace(fontUrl) {
  if (!fontUrl || typeof document === 'undefined' || registeredFonts.has(fontUrl)) return;
  registeredFonts.add(fontUrl);
  const style = document.createElement('style');
  style.dataset.uiJourneyReviewFont = fontUrl;
  style.textContent = `@font-face{font-family:"Mona Sans";font-style:normal;font-weight:200 900;font-stretch:100%;font-display:swap;src:url(${JSON.stringify(fontUrl)}) format("woff2");}`;
  document.head.append(style);
}

function attachViewerStyles(shadowRoot) {
  if (typeof CSSStyleSheet !== 'undefined' && 'adoptedStyleSheets' in shadowRoot) {
    if (!sharedSheet) {
      sharedSheet = new CSSStyleSheet();
      sharedSheet.replaceSync(VIEWER_CSS);
    }
    shadowRoot.adoptedStyleSheets = [sharedSheet];
    return;
  }
  const style = document.createElement('style');
  style.textContent = VIEWER_CSS;
  shadowRoot.prepend(style);
}

function resolveAssetSrc(src, baseUrl) {
  if (typeof src !== 'string' || !src) return src;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(src)) return src;
  try {
    return new URL(src, baseUrl).href;
  } catch {
    return src;
  }
}

function rebaseJourneyAssets(data, sourceUrl) {
  if (!data || typeof data !== 'object' || !data.screens || typeof data.screens !== 'object') return data;
  const baseHref = typeof document !== 'undefined' ? document.baseURI : undefined;
  let baseUrl;
  try {
    baseUrl = new URL(sourceUrl, baseHref);
  } catch {
    return data;
  }
  const screens = {};
  for (const [key, screen] of Object.entries(data.screens)) {
    if (!screen || typeof screen !== 'object' || !screen.variants || typeof screen.variants !== 'object') {
      screens[key] = screen;
      continue;
    }
    const variants = {};
    for (const [theme, variant] of Object.entries(screen.variants)) {
      variants[theme] = variant && typeof variant === 'object' && typeof variant.src === 'string'
        ? { ...variant, src: resolveAssetSrc(variant.src, baseUrl) }
        : variant;
    }
    screens[key] = { ...screen, variants };
  }
  return { ...data, screens };
}

const BaseElement = typeof HTMLElement !== 'undefined' ? HTMLElement : class {};

/**
 * Framework-agnostic Custom Element `<ui-journey-review>` with full Shadow DOM CSS isolation.
 * Works natively in HTML, React 19+, Vue, Svelte, Astro, and Storybook.
 */
export class UIJourneyReviewElement extends BaseElement {
  static observedAttributes = ['src', 'theme', 'sync-url', 'persist-theme', 'font-url'];

  #data = null;
  #controller = null;
  #container = null;
  #fetchAbort = null;
  #requestedSrc = null;

  constructor() {
    super();
    if (typeof this.attachShadow === 'function') {
      const shadow = this.attachShadow({ mode: 'open' });
      attachViewerStyles(shadow);
      this.#container = document.createElement('div');
      this.#container.className = 'ujr-root is-embedded';
      shadow.append(this.#container);
    }
  }

  get data() {
    return this.#data;
  }

  set data(value) {
    this.#fetchAbort?.abort();
    this.#fetchAbort = null;
    this.#requestedSrc = null;
    this.#data = value;
    if (this.isConnected) this.#mount();
  }

  get controller() {
    return this.#controller;
  }

  connectedCallback() {
    const fontUrl = this.getAttribute('font-url');
    if (fontUrl) ensureFontFace(fontUrl);
    if (this.#data) {
      this.#mount();
    } else if (this.hasAttribute('src')) {
      const src = this.getAttribute('src');
      if (src && this.#requestedSrc !== src) this.#loadSrc(src);
    }
  }

  disconnectedCallback() {
    this.#fetchAbort?.abort();
    this.#fetchAbort = null;
    this.#requestedSrc = null;
    this.#controller?.destroy();
    this.#controller = null;
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue) return;
    if (name === 'font-url' && newValue) {
      ensureFontFace(newValue);
    } else if (name === 'theme' && this.#controller && (newValue === 'light' || newValue === 'dark')) {
      if (this.#controller.getTheme() !== newValue) this.#controller.setTheme(newValue, { animate: false });
    } else if (name === 'src' && this.isConnected && newValue) {
      if (this.#requestedSrc !== newValue) this.#loadSrc(newValue);
    } else if ((name === 'sync-url' || name === 'persist-theme') && this.isConnected && this.#data) {
      this.#mount();
    }
  }

  async #loadSrc(url) {
    this.#fetchAbort?.abort();
    const ac = new AbortController();
    this.#fetchAbort = ac;
    this.#requestedSrc = url;
    try {
      const response = await fetch(url, { signal: ac.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (ac.signal.aborted) return;
      this.#data = rebaseJourneyAssets(json, response.url || url);
      this.#mount();
    } catch (err) {
      if (ac.signal.aborted) return;
      this.#requestedSrc = null;
      this.#controller?.destroy();
      this.#controller = null;
      if (this.#container) {
        const msg = document.createElement('p');
        msg.className = 'journey-failure';
        msg.textContent = 'Journey unavailable';
        this.#container.replaceChildren(msg);
      }
      this.dispatchEvent(new CustomEvent('journey-error', { detail: err, bubbles: true, composed: true }));
    }
  }

  #mount() {
    if (!this.#container || !this.shadowRoot) return;
    this.#controller?.destroy();
    const themeAttr = this.getAttribute('theme');
    this.#controller = mountJourney(this.#container, this.#data, {
      standalone: false,
      shadowRoot: this.shadowRoot,
      themeHost: this,
      overlayHost: this.shadowRoot,
      syncUrl: this.hasAttribute('sync-url'),
      persistTheme: this.hasAttribute('persist-theme'),
      documentTitle: false,
      theme: themeAttr === 'dark' || themeAttr === 'light' ? themeAttr : undefined,
      onThemeChange: theme => {
        if (this.getAttribute('theme') !== theme) this.setAttribute('theme', theme);
        this.dispatchEvent(new CustomEvent('journey-theme-change', { detail: { theme }, bubbles: true, composed: true }));
      },
      onSelectScreen: node => {
        this.dispatchEvent(new CustomEvent('journey-screen-select', { detail: { node }, bubbles: true, composed: true }));
      },
    });
  }

  setTheme(theme, opts) { this.#controller?.setTheme(theme, opts); }
  getTheme() { return this.#controller?.getTheme() ?? 'light'; }
  fit(opts) { this.#controller?.fit(opts); }
  focusNode(id, opts) { this.#controller?.focusNode(id, opts); }
  openDetail(id, opts) { this.#controller?.openDetail(id, opts); }
  closeDetail(opts) { this.#controller?.closeDetail(opts); }
  expandBranch(id) { this.#controller?.expandBranch(id); }
  collapseBranch(id) { this.#controller?.collapseBranch(id); }
}

/**
 * Register `<ui-journey-review>` (or a custom tag name) safely in browser environments.
 */
export function registerJourneyElement(tagName = 'ui-journey-review') {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, UIJourneyReviewElement);
  }
  return UIJourneyReviewElement;
}

registerJourneyElement();
