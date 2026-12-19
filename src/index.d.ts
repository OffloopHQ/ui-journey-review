export type JourneyPlatform = 'desktop-web' | 'mobile';
export type JourneyTheme = 'light' | 'dark';
export type JourneyNodeKind = 'screen' | 'decision' | 'text';
export type JourneyEdgeTone = 'neutral' | 'error';
export type Point = [number, number];

export interface CaptureProvenance {
  sourceRevision: string;
  device: string;
  runtime: string;
  locale: string;
  captureDate: string;
  fixture: boolean;
  theme: JourneyTheme;
  capture?: string;
}

export interface ScreenVariant {
  src: string;
  width: number;
  height: number;
  sha256: string;
  lqip?: number;
  provenance: CaptureProvenance;
}

export interface ScreenDefinition {
  title: string;
  platform?: JourneyPlatform;
  historical?: boolean;
  versionLabel?: string;
  variants: {
    light: ScreenVariant;
    dark: ScreenVariant;
  };
}

export interface JourneyNode {
  id: string;
  kind: JourneyNodeKind;
  title: string;
  state?: string;
  screen?: string;
  platform?: JourneyPlatform;
  /** Lane index (top to bottom) on main-graph nodes: set on every main node or on none. */
  lane?: number;
  x: number;
  y: number;
  width?: number;
}

export interface JourneyEdge {
  from: string;
  to: string;
  points: Point[];
  tone?: JourneyEdgeTone;
  label?: string;
  labelAt?: Point;
}

export interface JourneyBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface JourneyBranch {
  id: string;
  from: string;
  title: string;
  action: string;
  hotspot?: [number, number, number, number];
  bounds: JourneyBounds;
  nodes: JourneyNode[];
  edges: JourneyEdge[];
}

export interface JourneyDocument {
  $schema?: string;
  schemaVersion: 2;
  id: string;
  title: string;
  subtitle?: string;
  platform?: JourneyPlatform;
  install?: string;
  repo?: string;
  screens: Record<string, ScreenDefinition>;
  graph: {
    width: number;
    height: number;
    nodes: JourneyNode[];
    edges: JourneyEdge[];
  };
  branches?: JourneyBranch[];
  nodeAliases?: Record<string, string>;
}

export interface ValidateJourneyOptions {
  baseDir?: string;
  checkFiles?: boolean;
}

export interface BuildJourneyOptions {
  input: string | JourneyDocument;
  output: string;
  baseDir?: string;
}

export interface BuildJourneyResult {
  id: string;
  outputDir: string;
  indexPath: string;
  screenshots: number;
  manifest: {
    journey: string;
    inputSHA256: string;
    frameworkSHA256: Record<string, string>;
    screenshots: number;
  };
}

export interface ImageDimensions {
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'webp';
}

export interface ImageInspection extends ImageDimensions {
  bytes: number;
  sha256: string;
}

export interface LayoutVariantInput {
  src: string;
  width?: number;
  height?: number;
  sha256?: string;
  provenance?: Partial<CaptureProvenance>;
}

export interface LayoutScreenInput {
  title: string;
  platform?: JourneyPlatform;
  historical?: boolean;
  versionLabel?: string;
  variants: {
    light: LayoutVariantInput;
    dark: LayoutVariantInput;
  };
}

export interface LayoutNodeInput {
  id: string;
  kind: JourneyNodeKind;
  title: string;
  state?: string;
  screen?: string;
  platform?: JourneyPlatform;
  width?: number;
  x?: number;
  y?: number;
  nextLabel?: string;
}

export interface LayoutEdgeInput {
  from: string;
  to: string;
  points?: Point[];
  tone?: JourneyEdgeTone;
  label?: string;
  labelAt?: Point;
}

export interface LayoutBranchInput {
  id: string;
  from: string;
  title: string;
  action: string;
  hotspot?: [number, number, number, number];
  cols?: number;
  bounds?: JourneyBounds;
  nodes: LayoutNodeInput[];
  edges?: LayoutEdgeInput[];
}

export interface LayoutLaneInput {
  id?: string;
  title?: string;
  state?: string;
  headerId?: string;
  headerWidth?: number;
  platform?: JourneyPlatform;
  nodes: LayoutNodeInput[];
  edges?: LayoutEdgeInput[];
  branches?: LayoutBranchInput[];
}

export interface LayoutJourneySpec {
  id: string;
  title: string;
  subtitle?: string;
  platform?: JourneyPlatform;
  install?: string;
  repo?: string;
  defaultProvenance?: Partial<Omit<CaptureProvenance, 'theme'>>;
  screens: Record<string, LayoutScreenInput>;
  lanes?: LayoutLaneInput[];
  nodes?: LayoutNodeInput[];
  edges?: LayoutEdgeInput[];
  graph?: {
    width?: number;
    height?: number;
    nodes: LayoutNodeInput[];
    edges?: LayoutEdgeInput[];
  };
  branches?: LayoutBranchInput[];
  nodeAliases?: Record<string, string>;
}

export interface LayoutJourneyOptions {
  baseDir?: string;
  defaultProvenance?: Partial<Omit<CaptureProvenance, 'theme'>>;
  spineGap?: number;
  laneGap?: number;
  maxBranchCols?: number;
}

export function defineJourney<T extends JourneyDocument | LayoutJourneySpec>(spec: T): T;
export function validateJourney(data: JourneyDocument | Record<string, unknown>, options?: ValidateJourneyOptions): Promise<Map<string, string>>;
export function buildJourney(options: BuildJourneyOptions): Promise<BuildJourneyResult>;
export function layoutJourney(spec: LayoutJourneySpec, options?: LayoutJourneyOptions): Promise<JourneyDocument>;
export function readImageDimensions(buf: Uint8Array): ImageDimensions;
export function sha256Buffer(buf: Uint8Array): string;
export function inspectImage(filePath: string | URL): Promise<ImageInspection>;
export function minifyCss(source: string): string;
export function minifyJs(source: string): string;
