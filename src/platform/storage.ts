import { RawPageInput } from '../core/mikiCore';

export interface Workspace {
  id: string;
  name: string;
  icon: string;
}

export interface WebSettings {
  provider: 'GEMINI' | 'OPENAI' | 'GROK';
  apiKeys: Record<string, string>;
  themeId: string;
  wikiLanguage: string;
  updatedAt?: number;
}

const DB_NAME = 'miki_web_db';
const DB_VERSION = 1;
const STORE_PAGES = 'pages';
const SETTINGS_KEY = 'miki_web_settings';
const WORKSPACES_KEY = 'miki_web_workspaces';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PAGES)) {
        db.createObjectStore(STORE_PAGES, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

interface StoredRow {
  key: string; // `${wsId}::${path}`
  wsId: string;
  path: string;
  raw: string;
  mtime: number;
}

export async function listWorkspacePages(wsId: string): Promise<RawPageInput[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PAGES, 'readonly');
    const req = tx.objectStore(STORE_PAGES).getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredRow[])
        .filter((r) => r.wsId === wsId)
        .map((r) => ({ path: r.path, raw: r.raw, mtime: r.mtime }))
        .sort((a, b) => a.path.localeCompare(b.path));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveWorkspacePage(wsId: string, path: string, raw: string, mtime = Date.now()): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PAGES, 'readwrite');
    tx.objectStore(STORE_PAGES).put({ key: `${wsId}::${path}`, wsId, path, raw, mtime } satisfies StoredRow);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteWorkspacePage(wsId: string, path: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PAGES, 'readwrite');
    tx.objectStore(STORE_PAGES).delete(`${wsId}::${path}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearWorkspacePages(wsId: string): Promise<void> {
  const pages = await listWorkspacePages(wsId);
  for (const p of pages) {
    await deleteWorkspacePage(wsId, p.path);
  }
}

const DEMO_SEED_MARKER = 'MIKI는 Android와 Web이 `miki_core` 엔진과 Google Drive를 공유해 지식을 축적합니다.';

/** 로컬에 오직 초기 데모 시드 페이지만 들어있는지 판별 (실제 Drive 데이터 덮어쓰기 방지) */
export function isDemoSeedOnly(pages: RawPageInput[]): boolean {
  if (pages.length === 0) return false;
  if (pages.length > 4) return false;
  const seedPaths = new Set(['purpose.md', 'overview.md', 'log.md', '개념/llm-wiki.md']);
  if (!pages.every((p) => seedPaths.has(p.path))) return false;
  const demo = pages.find((p) => p.path === '개념/llm-wiki.md');
  return Boolean(demo && demo.raw.includes(DEMO_SEED_MARKER));
}

export async function seedIfEmpty(wsId: string): Promise<RawPageInput[]> {
  const existing = await listWorkspacePages(wsId);
  if (existing.length > 0) return existing;
  const now = Date.now();
  const seeds: [string, string][] = [
    [
      'purpose.md',
      `---\ntitle: "위키의 목적"\ntype: purpose\n---\n\n# 위키의 목적\n\n나만의 지식을 쌓고 서로 연결하는 개인 LLM 위키입니다.\n`,
    ],
    [
      'overview.md',
      `---\ntitle: "전체 개요"\ntype: overview\n---\n\n# 전체 개요\n\nGoogle Drive와 동기화하거나 새 자료를 추가하면 [[개념/llm-wiki|LLM Wiki]] 형태로 지식이 축적됩니다.\n`,
    ],
    [
      'log.md',
      `---\ntitle: "작업 기록"\ntype: log\n---\n\n# 작업 기록 (log)\n\n## [${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}] init | MIKI Web 시작\n- 초기 위키 생성\n`,
    ],
    [
      '개념/llm-wiki.md',
      `---\ntitle: "LLM Wiki"\ntype: concept\ntags: [AI, 지식관리]\ncreated: ${new Date(now).toISOString().slice(0, 10)}\nsummary: "수집한 자료를 LLM이 정리·연결하는 개인 위키"\n---\n\n# LLM Wiki\n\nMIKI는 Android와 Web이 \`miki_core\` 엔진과 Google Drive를 공유해 지식을 축적합니다.\n`,
    ],
  ];
  for (const [p, raw] of seeds) {
    await saveWorkspacePage(wsId, p, raw, now);
  }
  return listWorkspacePages(wsId);
}

export function loadWorkspaces(): Workspace[] {
  try {
    const raw = localStorage.getItem(WORKSPACES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Workspace[];
      if (parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return [{ id: 'default', name: '기본 위키', icon: '📚' }];
}

export function saveWorkspaces(list: Workspace[]): void {
  localStorage.setItem(WORKSPACES_KEY, JSON.stringify(list));
}

export function loadSettings(): WebSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { provider: 'GEMINI', apiKeys: {}, themeId: 'MIDNIGHT_OCEAN', wikiLanguage: '한국어', ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return { provider: 'GEMINI', apiKeys: {}, themeId: 'MIDNIGHT_OCEAN', wikiLanguage: '한국어' };
}

export function saveSettings(s: WebSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
