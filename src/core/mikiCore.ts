import { MikiCoreJs } from '@codigigo/miki-core';

export interface WikiPage {
  path: string;
  frontmatter: Record<string, string>;
  body: string;
  raw: string;
}

export interface RawPageInput {
  path: string;
  raw: string;
  mtime: number;
}

export interface SearchHit {
  page: WikiPage;
  score: number;
}

export interface GraphNode {
  path: string;
  title: string;
  category: string;
  degree: number;
  summary: string;
  sources: number;
  type: string;
  label: string;
}

export interface GraphEdge {
  a: number;
  b: number;
  kind: 'WIKI_LINK' | 'RELATED';
}

export interface GraphBundle {
  graph: { nodes: GraphNode[]; edges: GraphEdge[] };
  positions: number[];
}

export interface DashboardStats {
  pageCount: number;
  linkCount: number;
  sourceCount: number;
  weekPages: number;
  weekSources: number;
  sparkline: number[];
  breakdown: { label: string; count: number }[];
  recent: { path: string; title: string; time: number; isRaw: boolean; isNew: boolean }[];
}

export interface Insight {
  kind: 'SHARED_SOURCE' | 'SHARED_TAGS' | 'ORPHAN';
  a: WikiPage;
  b: WikiPage | null;
  reason: string;
}

export interface ThemeToken {
  id: string;
  displayName: string;
  englishName: string;
  isLight: boolean;
  background: string;
  surfaceLow: string;
  surface: string;
  surfaceHigh: string;
  border: string;
  text: string;
  textMuted: string;
  primary: string;
  secondary: string;
  emerald: string;
  amber: string;
  gradientStart: string;
  gradientEnd: string;
}

const instance = MikiCoreJs.getInstance();

export const mikiCore = {
  version: (): string => instance.version(),
  sanitizePath: (path: string): string | null => instance.sanitizePath(path) ?? null,
  slugify: (title: string): string => instance.slugify(title),
  mergeLogs: (remote: string, local: string): string => instance.mergeLogs(remote, local),
  parsePage: (path: string, raw: string): WikiPage => JSON.parse(instance.parseWikiPageJson(path, raw)),
  search: (pages: RawPageInput[], query: string, limit = 10): SearchHit[] =>
    JSON.parse(instance.searchWikiJson(JSON.stringify(pages), query, limit)),
  buildGraph: (pages: RawPageInput[]): GraphBundle =>
    JSON.parse(instance.buildGraphWithLayoutJson(JSON.stringify(pages))),
  computeDashboard: (pages: RawPageInput[], nowMs = Date.now()): DashboardStats => {
    const tzOffsetMs = -new Date().getTimezoneOffset() * 60_000;
    return JSON.parse(instance.computeDashboardJson(JSON.stringify(pages), nowMs, tzOffsetMs));
  },
  pickInsight: (pages: RawPageInput[], nowMs = Date.now()): Insight | null => {
    const raw = instance.pickInsightJson(JSON.stringify(pages), nowMs);
    return raw ? JSON.parse(raw) : null;
  },
  modelCandidates: (provider: string): string[] => JSON.parse(instance.modelCandidatesJson(provider)),
  themePresets: (): ThemeToken[] => JSON.parse(instance.themePresetsJson()),
};
