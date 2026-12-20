import type { JourneyDocument, JourneyNode, JourneyTheme } from '../index.js';

export interface JourneyPaletteAction {
  label: string;
  meta?: string;
  run: () => void;
}

export interface MountJourneyOptions {
  /** Mount as full-page standalone viewer (default: false). */
  standalone?: boolean;
  /** Sync `?detail=` / `?node=` with browser history (default: true in standalone, false when embedded). */
  syncUrl?: boolean;
  /** Persist selected theme to localStorage (default: true in standalone, false when embedded). */
  persistTheme?: boolean;
  /** Update `document.title` to match `data.title` (default: true in standalone, false when embedded). */
  documentTitle?: boolean;
  /** Initial theme override. */
  theme?: JourneyTheme;
  /** Optional ShadowRoot when mounting inside a Web Component. */
  shadowRoot?: ShadowRoot | null;
  /** Element receiving `data-theme="light|dark"` (defaults to container or Shadow host). */
  themeHost?: HTMLElement;
  /** Element receiving modal overlays (`<dialog>`, command palette, FLIP ghost). */
  overlayHost?: ParentNode;
  /** Callback fired whenever the active theme changes. */
  onThemeChange?: (theme: JourneyTheme) => void;
  /** Callback fired whenever a screen is opened or stepped to in the detail viewer. */
  onSelectScreen?: (node: JourneyNode) => void;
  /** Optional custom actions appended to the quick-jump command palette (`Cmd/Ctrl+K`). */
  actions?: JourneyPaletteAction[];
}

export interface JourneyController {
  destroy(): void;
  setTheme(theme: JourneyTheme, options?: { animate?: boolean }): void;
  getTheme(): JourneyTheme;
  fit(options?: { animate?: boolean }): void;
  focusNode(id: string, options?: { animate?: boolean }): void;
  openDetail(id: string, options?: { animate?: boolean }): void;
  closeDetail(options?: { restore?: boolean; animate?: boolean }): void;
  expandBranch(id: string): void;
  collapseBranch(id: string): void;
  openPalette(): void;
  addPaletteAction(action: JourneyPaletteAction): void;
}

export const VIEWER_CSS: string;

export function mountJourney(
  container: HTMLElement,
  data: JourneyDocument,
  options?: MountJourneyOptions,
): JourneyController;

export interface UIJourneyReviewEventMap {
  'journey-screen-select': CustomEvent<{ node: JourneyNode }>;
  'journey-theme-change': CustomEvent<{ theme: JourneyTheme }>;
  'journey-error': CustomEvent<unknown>;
}

export class UIJourneyReviewElement extends HTMLElement {
  data: JourneyDocument | null;
  readonly controller: JourneyController | null;
  setTheme(theme: JourneyTheme, options?: { animate?: boolean }): void;
  getTheme(): JourneyTheme;
  fit(options?: { animate?: boolean }): void;
  focusNode(id: string, options?: { animate?: boolean }): void;
  openDetail(id: string, options?: { animate?: boolean }): void;
  closeDetail(options?: { restore?: boolean; animate?: boolean }): void;
  expandBranch(id: string): void;
  collapseBranch(id: string): void;
  addEventListener<K extends keyof UIJourneyReviewEventMap>(
    type: K,
    listener: (this: UIJourneyReviewElement, ev: UIJourneyReviewEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: UIJourneyReviewElement, ev: HTMLElementEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener<K extends keyof UIJourneyReviewEventMap>(
    type: K,
    listener: (this: UIJourneyReviewElement, ev: UIJourneyReviewEventMap[K]) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: UIJourneyReviewElement, ev: HTMLElementEventMap[K]) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

export function registerJourneyElement(tagName?: string): typeof UIJourneyReviewElement;

declare global {
  interface HTMLElementTagNameMap {
    'ui-journey-review': UIJourneyReviewElement;
  }
}
