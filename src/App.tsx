import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Cloud,
  Edit3,
  FileText,
  Home,
  LogOut,
  Network,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { mikiCore, RawPageInput, WikiPage } from './core/mikiCore';
import { AuthSession, clearSession, loadSavedSession } from './platform/auth';
import { clearWorkspacePages, deleteWorkspacePage, listWorkspacePages, loadSettings, loadWorkspaces, saveSettings, saveWorkspacePage, saveWorkspaces, seedIfEmpty, WebSettings, Workspace } from './platform/storage';
import { renameWorkspaceOnDrive, resetDriveMikiFolder, syncAllWorkspacesWithDrive, trashPageOnDrive, trashWorkspaceOnDrive, uploadAttachmentToDrive } from './platform/drive';
import { exportWorkspacePdfReport } from './platform/pdfReport';

const PRESET_ICONS = [
  '📚', '🤖', '📈', '💰', '💻', '🛠', '💡',
  '🎯', '📝', '🔬', '🧠', '🌐', '🚀', '⚡',
  '📊', '🏢', '🎨', '🎬', '🎵', '✈️', '🏋️',
  '🍳', '🌱', '🏠', '⚖️', '📰', '🔐', '⭐',
];
import { AskResult, askWiki, ingestToWiki } from './platform/llm';
import { LoginGate } from './components/LoginGate';
import { GraphCanvas } from './components/GraphCanvas';

type ViewMode = 'home' | 'editor' | 'graph' | 'settings';

export const App: React.FC = () => {
  const [session, setSession] = useState<AuthSession | null>(() => loadSavedSession());
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => loadWorkspaces());
  const [activeWsId, setActiveWsId] = useState<string>(() => loadWorkspaces()[0]?.id || 'default');
  const [pages, setPages] = useState<RawPageInput[]>([]);
  const [settings, setSettings] = useState<WebSettings>(() => loadSettings());

  const [view, setView] = useState<ViewMode>('home');
  const [activePath, setActivePath] = useState<string>('개념/llm-wiki.md');
  const [editorText, setEditorText] = useState<string>('');

  const [syncing, setSyncing] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [syncStatus, setSyncStatus] = useState<string>('로컬 저장됨');
  const [autoSyncedToken, setAutoSyncedToken] = useState<string | null>(null);
  const autoSyncTimerRef = useRef<number | null>(null);
  const handleSyncRef = useRef<() => Promise<void>>(async () => {});
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [ingestOpen, setIngestOpen] = useState(false);
  const [ingestTitle, setIngestTitle] = useState('');
  const [ingestBody, setIngestBody] = useState('');
  const [ingestFile, setIngestFile] = useState<File | null>(null);
  const [ingesting, setIngesting] = useState(false);
  const [aiToast, setAiToast] = useState<{ title: string; detail: string; done?: boolean } | null>(null);

  const [wsEditOpen, setWsEditOpen] = useState(false);
  const [wsEditName, setWsEditName] = useState('');
  const [wsEditIcon, setWsEditIcon] = useState('📚');

  const [chatItems, setChatItems] = useState<AskResult[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [asking, setAsking] = useState(false);

  const themes = useMemo(() => mikiCore.themePresets(), []);
  const activeWs = workspaces.find((w) => w.id === activeWsId) || workspaces[0];

  // Apply selected theme tokens from miki_core
  useEffect(() => {
    const t = themes.find((x) => x.id === settings.themeId) || themes[0];
    if (!t) return;
    const r = document.documentElement.style;
    r.setProperty('--bg', t.background);
    r.setProperty('--surface-low', t.surfaceLow);
    r.setProperty('--surface', t.surface);
    r.setProperty('--surface-high', t.surfaceHigh);
    r.setProperty('--border', t.border);
    r.setProperty('--text', t.text);
    r.setProperty('--text-muted', t.textMuted);
    r.setProperty('--primary', t.primary);
    r.setProperty('--secondary', t.secondary);
    r.setProperty('--emerald', t.emerald);
    r.setProperty('--amber', t.amber);
    r.setProperty('--grad', `linear-gradient(135deg, ${t.gradientStart}, ${t.gradientEnd})`);
  }, [settings.themeId, themes]);

  // Load workspace pages from IndexedDB (and auto-sync from Google Drive on login)
  useEffect(() => {
    if (!session) return;
    if (session.accessToken && autoSyncedToken !== session.accessToken) {
      setAutoSyncedToken(session.accessToken);
      setSyncing(true);
      setSyncStatus('Drive 불러오는 중…');
      syncAllWorkspacesWithDrive(session.accessToken, workspaces, activeWsId)
        .then(async (res) => {
          setWorkspaces(res.workspaces);
          setActiveWsId(res.activeWsId);
          setSettings(res.settings);
          let list = res.activePages;
          if (list.length === 0 && res.driveFolderCount === 0) {
            list = await seedIfEmpty(res.activeWsId);
          }
          setPages(list);
          const first = list.find((p) => p.path === activePath) || list.find((p) => !p.path.startsWith('raw/')) || list[0];
          if (first) {
            setActivePath(first.path);
            setEditorText(first.raw);
          }
          setSyncStatus(
            res.driveFolderCount === 0
              ? 'Drive에 Miki 폴더 없음 (모바일에서 먼저 동기화)'
              : `동기화 완료 · ${res.workspaces.length}개 (↑${res.uploaded} ↓${res.downloaded})`
          );
        })
        .catch(async (e) => {
          const msg = e instanceof Error ? e.message : '동기화 오류';
          if (msg.includes('401')) {
            clearSession(session);
            setSession(null);
            return;
          }
          setSyncStatus(msg);
          const list = await seedIfEmpty(activeWsId);
          setPages(list);
        })
        .finally(() => setSyncing(false));
      return;
    }

    (session.isLocalPreview ? seedIfEmpty(activeWsId) : listWorkspacePages(activeWsId)).then((list) => {
      setPages(list);
      const first = list.find((p) => p.path === activePath) || list.find((p) => !p.path.startsWith('raw/')) || list[0];
      if (first) {
        setActivePath(first.path);
        setEditorText(first.raw);
      }
    });
  }, [session, activeWsId]);

  // Cleanup pending 10s auto-sync timer on unmount or logout
  useEffect(() => {
    return () => {
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = null;
      }
    };
  }, [session]);

  const scheduleAutoSync = (delayMs = 10_000) => {
    if (!session?.accessToken) return;
    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current);
    }
    setSyncStatus('10초 후 자동 동기화 예정…');
    autoSyncTimerRef.current = window.setTimeout(() => {
      autoSyncTimerRef.current = null;
      void handleSyncRef.current();
    }, delayMs);
  };

  // Cmd+K shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setCmdOpen(false);
        setIngestOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const parsedPages = useMemo<WikiPage[]>(() => pages.map((p) => mikiCore.parsePage(p.path, p.raw)), [pages]);
  const dashboard = useMemo(() => mikiCore.computeDashboard(pages), [pages]);
  const insight = useMemo(() => mikiCore.pickInsight(pages), [pages]);
  const graphBundle = useMemo(() => mikiCore.buildGraph(pages), [pages]);
  const cmdHits = useMemo(() => (cmdQuery.trim() ? mikiCore.search(pages, cmdQuery, 8) : []), [pages, cmdQuery]);

  if (!session) {
    return <LoginGate onAuthenticated={setSession} />;
  }

  const openPage = (path: string) => {
    const found = pages.find((p) => p.path === path);
    if (!found) return;
    setActivePath(found.path);
    setEditorText(found.raw);
    setView('editor');
  };

  const resolveAndOpen = (link: string) => {
    const key = link.split('|')[0].split('#')[0].trim().replace(/\.md$/, '').toLowerCase();
    const match = parsedPages.find(
      (p) =>
        p.path.replace(/\.md$/, '').toLowerCase() === key ||
        p.path.split('/').pop()?.replace(/\.md$/, '').toLowerCase() === key ||
        (p.frontmatter.title || '').toLowerCase() === key
    );
    if (match) openPage(match.path);
  };

  const handleEditorChange = async (next: string) => {
    setEditorText(next);
    const now = Date.now();
    await saveWorkspacePage(activeWsId, activePath, next, now);
    setPages((prev) => prev.map((p) => (p.path === activePath ? { ...p, raw: next, mtime: now } : p)));
    scheduleAutoSync(10_000);
  };

  const handleDeleteNode = async (targetPath: string) => {
    const targetPage = parsedPages.find((p) => p.path === targetPath);
    const title = targetPage?.frontmatter.title || targetPath.split('/').pop()?.replace(/\.md$/, '') || targetPath;
    if (!confirm(`「${title}」 노드를 삭제하고 연결된 위키 링크와 그래프를 다시 구성할까요?`)) return;

    await deleteWorkspacePage(activeWsId, targetPath);
    if (session.accessToken) {
      await trashPageOnDrive(session.accessToken, activeWs.name, targetPath).catch(() => {});
    }

    // 다른 페이지의 깨진 [[링크]] 및 related: 참조 정리
    const noExt = targetPath.replace(/\.md$/, '');
    const slug = noExt.split('/').pop() || noExt;
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const bulletRe = new RegExp(`^[ \\t]*[-*][ \\t]*\\[\\[(?:${esc(noExt)}|${esc(targetPath)})(?:\\|[^\\]]+)?\\]\\][ \\t]*\\r?\\n?`, 'gm');
    const inlineRe = new RegExp(`\\[\\[(?:${esc(noExt)}|${esc(targetPath)})(?:\\|([^\\]]+))?\\]\\]`, 'g');
    const relatedRe = /^related:\s*\[([^\]]*)\]/m;

    let cleanedCount = 0;
    const now = Date.now();
    for (const p of pages) {
      if (p.path === targetPath || p.path.startsWith('raw/') || ['index.md', 'log.md', 'SCHEMA.md', 'purpose.md'].includes(p.path)) continue;
      let next = p.raw.replace(bulletRe, '').replace(inlineRe, (_, label) => label || slug);
      next = next.replace(relatedRe, (_, list: string) => {
        const kept = list
          .split(',')
          .map((x) => x.trim())
          .filter((x) => x && x.replace(/^["']|["']$/g, '').replace(/\.md$/, '').toLowerCase() !== noExt.toLowerCase());
        return `related: [${kept.join(', ')}]`;
      });
      if (next !== p.raw) {
        await saveWorkspacePage(activeWsId, p.path, next, now);
        cleanedCount++;
      }
    }

    const refreshed = await listWorkspacePages(activeWsId);
    setPages(refreshed);
    if (activePath === targetPath && refreshed[0]) {
      setActivePath(refreshed[0].path);
      setEditorText(refreshed[0].raw);
    }
    setAiToast({
      title: '그래프 재구성 완료',
      detail: cleanedCount > 0 ? `「${title}」 삭제 · 연결 페이지 ${cleanedCount}개 정리` : `「${title}」 노드 삭제됨`,
      done: true,
    });
    window.setTimeout(() => setAiToast(null), 4000);
    scheduleAutoSync(10_000);
  };

  const handleDeleteActive = async () => {
    if (!confirm(`"${activePath}" 페이지를 삭제할까요?`)) return;
    await deleteWorkspacePage(activeWsId, activePath);
    if (session.accessToken) {
      await trashPageOnDrive(session.accessToken, activeWs.name, activePath).catch(() => {});
    }
    const next = await listWorkspacePages(activeWsId);
    setPages(next);
    setView('home');
    scheduleAutoSync(10_000);
  };

  const handleRenameWorkspace = async () => {
    const newName = wsEditName.trim();
    if (!newName) return;
    const oldName = activeWs.name;
    const nextList = workspaces.map((w) => (w.id === activeWs.id ? { ...w, name: newName, icon: wsEditIcon } : w));
    setWorkspaces(nextList);
    saveWorkspaces(nextList);
    setWsEditOpen(false);
    if (session.accessToken && oldName !== newName) {
      setSyncStatus('Drive 폴더 이름 변경 중…');
      await renameWorkspaceOnDrive(session.accessToken, oldName, newName).catch(() => {});
    }
    updateSettings({});
  };

  const handleResetAllData = async () => {
    if (!confirm('모든 워크스페이스·위키 문서와 Google Drive의 "Miki" 폴더를 휴지통으로 이동해 깨끗하게 초기화할까요?\n\n(Gemini API 키·테마·Google 로그인은 유지됩니다.)')) {
      return;
    }
    setSyncing(true);
    setSyncStatus('전체 데이터 초기화 중…');
    try {
      if (session.accessToken) {
        await resetDriveMikiFolder(session.accessToken);
      }
      for (const w of workspaces) {
        await clearWorkspacePages(w.id);
      }
      const freshWs: Workspace[] = [{ id: 'default', name: '기본 위키', icon: '📚' }];
      setWorkspaces(freshWs);
      saveWorkspaces(freshWs);
      setActiveWsId('default');
      setChatItems([]);
      const freshPages = await seedIfEmpty('default');
      setPages(freshPages);
      if (freshPages[0]) {
        setActivePath(freshPages[0].path);
        setEditorText(freshPages[0].raw);
      }
      if (session.accessToken) {
        await syncAllWorkspacesWithDrive(session.accessToken, freshWs, 'default');
      }
      setSyncStatus('초기화 완료');
      setView('home');
      setAiToast({ title: '전체 데이터 초기화 완료', detail: '로컬과 Google Drive가 깨끗하게 초기화되었습니다.', done: true });
      window.setTimeout(() => setAiToast(null), 4000);
    } catch (e) {
      setSyncStatus(e instanceof Error ? e.message : '초기화 오류');
    } finally {
      setSyncing(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (workspaces.length <= 1) {
      alert('마지막 남은 워크스페이스는 삭제할 수 없습니다.');
      return;
    }
    if (!confirm(`"${activeWs.name}" 워크스페이스와 Google Drive 폴더를 삭제할까요?`)) return;
    const target = activeWs;
    const remaining = workspaces.filter((w) => w.id !== target.id);
    await clearWorkspacePages(target.id);
    setWorkspaces(remaining);
    saveWorkspaces(remaining);
    setActiveWsId(remaining[0].id);
    setView('home');
    if (session.accessToken) {
      setSyncStatus('Drive 워크스페이스 삭제 중…');
      try {
        await trashWorkspaceOnDrive(session.accessToken, target.name);
        setSyncStatus(`"${target.name}" 삭제 완료`);
      } catch (e) {
        setSyncStatus(e instanceof Error ? e.message : 'Drive 삭제 오류');
      }
    }
    scheduleAutoSync(10_000);
  };

  const handleSync = async () => {
    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current);
      autoSyncTimerRef.current = null;
    }
    if (!session.accessToken) {
      setSyncStatus('로컬 모드 (Google 로그인 시 Drive 동기화)');
      return;
    }
    setSyncing(true);
    setSyncStatus('Drive 동기화 중…');
    try {
      const res = await syncAllWorkspacesWithDrive(session.accessToken, workspaces, activeWsId);
      setWorkspaces(res.workspaces);
      setActiveWsId(res.activeWsId);
      setSettings(res.settings);
      setPages(res.activePages);
      const first = res.activePages.find((p) => p.path === activePath) || res.activePages.find((p) => !p.path.startsWith('raw/')) || res.activePages[0];
      if (first) {
        setActivePath(first.path);
        setEditorText(first.raw);
      }
      setSyncStatus(
        res.driveFolderCount === 0
          ? 'Drive에 Miki 폴더 없음'
          : `동기화 완료 · ${res.workspaces.length}개 (↑${res.uploaded} ↓${res.downloaded})`
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : '동기화 오류';
      setSyncStatus(msg);
      if (msg.includes('저장 공간이 부족')) alert(msg);
    } finally {
      setSyncing(false);
    }
  };
  handleSyncRef.current = handleSync;

  const handleAsk = async (qOverride?: string) => {
    const q = (qOverride ?? chatInput).trim();
    if (!q || asking) return;
    setAsking(true);
    if (!qOverride) setChatInput('');
    try {
      const res = await askWiki(settings, pages, q);
      setChatItems((prev) => [...prev, res]);
    } catch (e) {
      setChatItems((prev) => [...prev, { question: q, answer: `오류: ${e instanceof Error ? e.message : String(e)}`, sources: [] }]);
    } finally {
      setAsking(false);
    }
  };

  const handleIngest = async () => {
    if ((!ingestBody.trim() && !ingestFile) || ingesting) return;
    setIngesting(true);
    const titleHint = ingestTitle.trim() || ingestFile?.name.replace(/\.[^.]+$/, '') || '새 지식';
    setAiToast({ title: 'MIKI AI · 위키 정리 중…', detail: titleHint });
    try {
      let bodyText = ingestBody.trim();
      let attachmentNote = '';
      if (ingestFile) {
        if (session.accessToken) {
          setAiToast({ title: 'MIKI AI · 원본 문서 Drive 백업 중…', detail: ingestFile.name });
          const attachPath = await uploadAttachmentToDrive(session.accessToken, activeWs.name, ingestFile);
          attachmentNote = `\n\n> 원본 첨부: \`${attachPath}\`\n`;
        }
        if (!bodyText && /\.(txt|md|csv|json|yml|yaml|html)$/i.test(ingestFile.name)) {
          bodyText = await ingestFile.text();
        } else if (!bodyText) {
          bodyText = `원본 파일: ${ingestFile.name} (${Math.round(ingestFile.size / 1024)}KB)${attachmentNote}`;
        }
      }
      const hasKey = Boolean((settings.apiKeys[settings.provider] || '').trim());
      if (hasKey) {
        setAiToast({ title: 'MIKI AI · 영상·자료 분석 및 그래프 노드 생성 중…', detail: titleHint });
        const res = await ingestToWiki(settings, pages, titleHint, bodyText + attachmentNote);
        const now = Date.now();
        for (const item of res.pages) {
          await saveWorkspacePage(activeWsId, item.path, item.raw, now);
        }
        // log.md 업데이트
        const curLog = pages.find((p) => p.path === 'log.md')?.raw || '# 작업 기록 (log)\n';
        const stamp = new Date(now).toISOString().slice(0, 16).replace('T', ' ');
        const logEntry = `\n## [${stamp}] ingest | ${res.logSummary}\n${res.pages.map((p) => `- [[${p.path.replace(/\.md$/, '')}|${p.title}]]`).join('\n')}\n`;
        await saveWorkspacePage(activeWsId, 'log.md', curLog.trimEnd() + '\n' + logEntry, now);

        const nextPages = await listWorkspacePages(activeWsId);
        setPages(nextPages);
        const firstNonSource = res.pages.find((p) => !/type:\s*source/i.test(p.raw)) || res.pages[0];
        if (firstNonSource) {
          setActivePath(firstNonSource.path);
          setEditorText(firstNonSource.raw);
        }
        setIngestTitle('');
        setIngestBody('');
        setIngestFile(null);
        setIngestOpen(false);
        setView('graph');
        setAiToast({ title: `위키에 반영됨 · ${res.pages.length}개 노드 생성`, detail: res.logSummary, done: true });
        window.setTimeout(() => setAiToast(null), 4500);
        scheduleAutoSync(10_000);
        return;
      } else {
        const title = titleHint || bodyText.split('\n')[0].slice(0, 40);
        const slug = mikiCore.slugify(title);
        const path = `개념/${slug}.md`;
        const today = new Date().toISOString().slice(0, 10);
        const raw = `---\ntitle: "${title.replace(/"/g, '\\"')}"\ntype: concept\ntags: [메모]\ncreated: ${today}\nupdated: ${today}\n---\n\n# ${title}\n\n${bodyText}${attachmentNote}\n`;
        await saveWorkspacePage(activeWsId, path, raw);
        setPages(await listWorkspacePages(activeWsId));
        setActivePath(path);
        setEditorText(raw);
      }
      setIngestTitle('');
      setIngestBody('');
      setIngestFile(null);
      setIngestOpen(false);
      setView('editor');
      setAiToast({ title: '위키에 반영됨', detail: titleHint, done: true });
      window.setTimeout(() => setAiToast(null), 4000);
      scheduleAutoSync(10_000);
    } catch (e) {
      setAiToast(null);
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setIngesting(false);
    }
  };

  const updateSettings = (patch: Partial<WebSettings>) => {
    const next: WebSettings = { ...settings, ...patch, updatedAt: Date.now() };
    setSettings(next);
    saveSettings(next);
    scheduleAutoSync(10_000);
  };

  const contentPages = parsedPages.filter((p) => !p.path.startsWith('raw/') && !['index.md', 'log.md', 'SCHEMA.md', 'purpose.md', 'overview.md'].includes(p.path));
  const systemPages = parsedPages.filter((p) => ['purpose.md', 'overview.md', 'log.md'].includes(p.path));

  const renderPreviewHtml = (md: string) => {
    const body = md.replace(/^---[\s\S]*?---\n*/, '');
    return body.split('\n').map((line, i) => {
      if (line.startsWith('# ')) return <h1 key={i} style={{ fontSize: 21, margin: '8px 0 10px' }}>{line.slice(2)}</h1>;
      if (line.startsWith('## ')) return <h2 key={i} style={{ fontSize: 16, color: 'var(--primary)', margin: '14px 0 6px' }}>{line.slice(3)}</h2>;
      if (line.startsWith('- ')) return <div key={i} style={{ marginLeft: 12, lineHeight: 1.7 }}>• {renderInline(line.slice(2))}</div>;
      if (!line.trim()) return <div key={i} style={{ height: 8 }} />;
      return <p key={i} style={{ lineHeight: 1.75, fontSize: 14 }}>{renderInline(line)}</p>;
    });
  };

  const renderInline = (text: string): React.ReactNode[] => {
    const parts = text.split(/(\[\[[^\]]+\]\])/g);
    return parts.map((part, idx) => {
      const m = part.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
      if (m) {
        return (
          <button key={idx} className="wikilink" onClick={() => resolveAndOpen(m[1])}>
            {m[2] || m[1].split('/').pop()}
          </button>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  return (
    <div className="app-root">
      <header className="topbar">
        <div className="brand">
          <img src="icon.png" alt="MIKI" className="brand-icon" />
          <span>MIKI</span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Web · core {mikiCore.version()}</span>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <select
            className="pill-btn"
            value={activeWsId}
            onChange={(e) => {
              if (e.target.value === '__new__') {
                const name = prompt('새 워크스페이스 이름:');
                if (name?.trim()) {
                  const ws: Workspace = { id: 'ws-' + Date.now(), name: name.trim(), icon: '📚' };
                  const next = [...workspaces, ws];
                  setWorkspaces(next);
                  saveWorkspaces(next);
                  setActiveWsId(ws.id);
                  scheduleAutoSync(10_000);
                }
              } else {
                setActiveWsId(e.target.value);
              }
            }}
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>{w.icon} {w.name}</option>
            ))}
            <option value="__new__">＋ 새 워크스페이스…</option>
          </select>
          <button
            className="btn-ghost"
            style={{ padding: '6px 8px' }}
            title="워크스페이스 이름·아이콘 편집"
            onClick={() => {
              setWsEditName(activeWs.name);
              setWsEditIcon(activeWs.icon);
              setWsEditOpen(true);
            }}
          >
            <Edit3 size={13} />
          </button>
          {workspaces.length > 1 && (
            <button
              className="btn-ghost"
              style={{ padding: '6px 8px', color: '#fb7185' }}
              title="현재 워크스페이스 삭제"
              onClick={handleDeleteWorkspace}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>

        <div className="cmd-bar" onClick={() => setCmdOpen(true)}>
          <Search size={14} />
          <span>위키 검색, 페이지 이동…</span>
          <span className="kbd">⌘ K</span>
        </div>

        <button
          className="pill-btn"
          disabled={exportingPdf}
          title="워크스페이스 인포그래픽 PDF 리포트 생성"
          onClick={async () => {
            if (exportingPdf) return;
            setExportingPdf(true);
            setAiToast({ title: 'PDF 리포트 생성 중…', detail: `${activeWs.name} 인포그래픽 분석 중` });
            try {
              await exportWorkspacePdfReport(activeWs, dashboard, graphBundle, pages, parsedPages, settings);
              setAiToast({ title: 'PDF 리포트 준비 완료', detail: '인쇄 창에서 "PDF로 저장"을 선택하세요', done: true });
              window.setTimeout(() => setAiToast(null), 4000);
            } catch (e) {
              setAiToast(null);
              alert(e instanceof Error ? e.message : String(e));
            } finally {
              setExportingPdf(false);
            }
          }}
        >
          <FileText size={14} style={{ color: 'var(--primary)' }} />
          <span>{exportingPdf ? 'PDF 생성 중…' : 'PDF'}</span>
        </button>

        <button className="pill-btn" onClick={handleSync} disabled={syncing} title="Google Drive 동기화">
          {syncing ? <RefreshCw size={14} /> : <Cloud size={14} style={{ color: 'var(--emerald)' }} />}
          <span>{syncStatus}</span>
        </button>

        <select className="pill-btn" value={settings.themeId} onChange={(e) => updateSettings({ themeId: e.target.value })}>
          {themes.map((t) => (
            <option key={t.id} value={t.id}>{t.displayName}</option>
          ))}
        </select>

        <button className="btn-primary" onClick={() => setIngestOpen(true)}>
          <Plus size={15} /> 자료 추가
        </button>

        <button
          className="btn-ghost"
          title={`${session.email} 로그아웃`}
          onClick={() => {
            clearSession(session);
            setSession(null);
          }}
        >
          <LogOut size={14} />
        </button>
      </header>

      <div className="shell">
        {/* Left Sidebar */}
        <aside className="left-pane">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <button className={`nav-item ${view === 'home' ? 'active' : ''}`} onClick={() => setView('home')}><Home size={16} /> 홈 대시보드</button>
            <button className={`nav-item ${view === 'editor' ? 'active' : ''}`} onClick={() => setView('editor')}><BookOpen size={16} /> 위키 에디터</button>
            <button className={`nav-item ${view === 'graph' ? 'active' : ''}`} onClick={() => setView('graph')}><Network size={16} /> 3D 지식 그래프</button>
            <button className={`nav-item ${view === 'settings' ? 'active' : ''}`} onClick={() => setView('settings')}><Settings size={16} /> 설정</button>
          </div>

          <div className="sec-label">지식 페이지 ({contentPages.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {contentPages.map((p) => (
              <button
                key={p.path}
                className={`tree-item ${view === 'editor' && activePath === p.path ? 'selected' : ''}`}
                onClick={() => openPage(p.path)}
              >
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--primary)', flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {p.frontmatter.title || p.path.split('/').pop()}
                </span>
              </button>
            ))}
          </div>

          <div className="sec-label" style={{ marginTop: 'auto' }}>위키 관리</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {systemPages.map((p) => (
              <button key={p.path} className="tree-item" onClick={() => openPage(p.path)}>
                {p.path}
              </button>
            ))}
          </div>
        </aside>

        {/* Center Stage */}
        <main className={`center-pane ${view === 'graph' ? 'full-bleed' : ''}`}>
          {view === 'home' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h1 style={{ fontSize: 22, fontWeight: 800 }}>{activeWs.icon} {activeWs.name}</h1>
                  <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
                    소유자: {session.email} · Android MIKI와 Google Drive로 동기화됩니다.
                  </p>
                </div>
                <span className="pill">miki_core v{mikiCore.version()}</span>
              </div>

              <div className="grid-3">
                <div className="card">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>지식 페이지</div>
                  <div className="stat-val">{dashboard.pageCount} <span style={{ fontSize: 12, color: 'var(--emerald)' }}>+{dashboard.weekPages} 이번 주</span></div>
                </div>
                <div className="card">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>지식 연결</div>
                  <div className="stat-val">{dashboard.linkCount}</div>
                </div>
                <div className="card">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>원본 소스</div>
                  <div className="stat-val">{dashboard.sourceCount}</div>
                </div>
              </div>

              <div className="card">
                <strong style={{ fontSize: 15, display: 'block', marginBottom: 10 }}>최근 갱신된 지식</strong>
                {dashboard.recent.map((r) => (
                  <div key={r.path} className="list-row" onClick={() => openPage(r.path)}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--primary)' }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{r.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{r.path}</div>
                    </div>
                    {r.isNew && <span className="pill">NEW</span>}
                  </div>
                ))}
              </div>

              {insight && (
                <div className="card" style={{ borderColor: 'rgba(245, 158, 11, 0.4)' }}>
                  <div style={{ color: 'var(--amber)', fontWeight: 700, fontSize: 14, marginBottom: 6 }}>💡 오늘의 AI 지식 발견</div>
                  <p style={{ fontSize: 13.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>
                    <strong style={{ color: 'var(--text)' }}>「{insight.a.frontmatter.title || insight.a.path}」</strong>
                    {insight.b ? `과 「${insight.b.frontmatter.title || insight.b.path}」` : ''} · {insight.reason}
                  </p>
                  <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
                    <button className="btn-primary" onClick={() => handleAsk(`「${insight.a.frontmatter.title || insight.a.path}」 관련 인사이트를 정리해줘`)}>
                      <Sparkles size={14} /> 인사이트 만들기
                    </button>
                    <button className="btn-ghost" onClick={() => openPage(insight.a.path)}>원문 열기</button>
                  </div>
                </div>
              )}
            </>
          )}

          {view === 'editor' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
                <span className="pill">{activePath}</span>
                <div style={{ flex: 1 }} />
                <button className="btn-ghost" onClick={handleDeleteActive}><Trash2 size={14} /> 삭제</button>
              </div>
              <div className="split-pane">
                <div className="editor-box">
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>MARKDOWN (자동 저장)</div>
                  <textarea className="md-raw" value={editorText} onChange={(e) => handleEditorChange(e.target.value)} />
                </div>
                <div className="editor-box">
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)' }}>PREVIEW</div>
                  <div>{renderPreviewHtml(editorText)}</div>
                </div>
              </div>
            </>
          )}

          {view === 'graph' && <GraphCanvas bundle={graphBundle} onOpenPage={openPage} onDeleteNode={handleDeleteNode} />}

          {view === 'settings' && (
            <div style={{ maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <h2 style={{ fontSize: 20, fontWeight: 800 }}>설정</h2>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <strong style={{ fontSize: 14 }}>LLM 제공자 & API 키 (Google Drive 동기화)</strong>
                <select
                  className="input"
                  value={settings.provider}
                  onChange={(e) => updateSettings({ provider: e.target.value as WebSettings['provider'] })}
                >
                  <option value="GEMINI">Gemini (Google)</option>
                  <option value="OPENAI">OpenAI</option>
                  <option value="GROK">Grok (xAI)</option>
                </select>
                <input
                  type="password"
                  className="input"
                  placeholder={`${settings.provider} API 키 입력`}
                  value={settings.apiKeys[settings.provider] || ''}
                  onChange={(e) => updateSettings({ apiKeys: { ...settings.apiKeys, [settings.provider]: e.target.value } })}
                />
                <label style={{ fontSize: 12.5, color: 'var(--text-muted)', fontWeight: 600 }}>위키 작성 언어</label>
                <select
                  className="input"
                  value={settings.wikiLanguage}
                  onChange={(e) => updateSettings({ wikiLanguage: e.target.value })}
                >
                  <option value="한국어">한국어</option>
                  <option value="English">English</option>
                  <option value="日本語">日本語</option>
                </select>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  기본 모델 후보 (miki_core): {mikiCore.modelCandidates(settings.provider).slice(0, 3).join(' → ')}
                </span>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, borderColor: 'rgba(251,113,133,0.4)' }}>
                <strong style={{ fontSize: 14, color: '#fb7185' }}>전체 데이터 초기화</strong>
                <p style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5, margin: 0 }}>
                  브라우저의 모든 워크스페이스·위키 문서와 Google Drive의 <code>Miki</code> 폴더를 휴지통으로 이동해 깨끗하게 초기화합니다. (API 키·테마·Google 로그인은 유지)
                </p>
                <button
                  className="btn-ghost"
                  disabled={syncing}
                  style={{ color: '#fb7185', borderColor: 'rgba(251,113,133,0.45)', width: 'fit-content' }}
                  onClick={handleResetAllData}
                >
                  <Trash2 size={14} /> 로컬 + Google Drive 전체 초기화
                </button>
              </div>
            </div>
          )}
        </main>

        {/* Right AI Copilot */}
        <aside className="right-pane">
          <div className="right-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Sparkles size={15} style={{ color: 'var(--primary)' }} /> MIKI AI 코파일럿</span>
            <span style={{ fontSize: 11, color: 'var(--emerald)' }}>{settings.provider}</span>
          </div>
          <div className="chat-feed">
            {chatItems.length === 0 && (
              <div style={{ fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.6 }}>
                내 위키를 근거로 질문해 보세요.<br />설정에서 Gemini/OpenAI/Grok 키를 입력하면 바로 동작합니다.
              </div>
            )}
            {chatItems.map((c, i) => (
              <React.Fragment key={i}>
                <div className="msg-user">{c.question}</div>
                <div className="msg-ai">
                  {c.answer}
                  {c.sources.length > 0 && (
                    <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {c.sources.map((s, si) => (
                        <button key={s.path} className="wikilink" onClick={() => openPage(s.path)}>
                          [{si + 1}] {s.frontmatter.title || s.path}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </React.Fragment>
            ))}
            {asking && (
              <div className="msg-ai" style={{ color: 'var(--text-muted)' }}>
                ✨ AI가 위키를 분석하고 있습니다…
              </div>
            )}
          </div>
          <div className="chat-input-wrap">
            <input
              className="input"
              style={{ borderRadius: 999 }}
              placeholder="위키에 질문하기…"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAsk()}
            />
            <button className="btn-primary" onClick={() => handleAsk()} disabled={asking}>
              <Send size={14} />
            </button>
          </div>
        </aside>
      </div>

      {/* Cmd+K Modal */}
      {cmdOpen && (
        <div className="modal-bg" onClick={() => setCmdOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <input
              className="input"
              autoFocus
              placeholder="위키 검색 (BM25 + 한글 바이그램)…"
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
            />
            <div style={{ maxHeight: 280, overflowY: 'auto' }}>
              {(cmdQuery.trim() ? cmdHits.map((h) => h.page) : contentPages.slice(0, 6)).map((p) => (
                <div
                  key={p.path}
                  className="list-row"
                  onClick={() => {
                    setCmdOpen(false);
                    setCmdQuery('');
                    openPage(p.path);
                  }}
                >
                  <span>📄 {p.frontmatter.title || p.path}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-muted)' }}>{p.path}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Floating AI Ingest Heads-Up Popup */}
      {aiToast && (
        <div
          style={{
            position: 'fixed',
            top: 66,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 80,
            background: 'var(--surface-high)',
            border: `1px solid ${aiToast.done ? 'var(--emerald)' : 'var(--primary)'}`,
            borderRadius: 14,
            padding: '10px 16px',
            boxShadow: '0 10px 30px rgba(0,0,0,0.4)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            minWidth: 280,
          }}
        >
          <Sparkles size={16} style={{ color: aiToast.done ? 'var(--emerald)' : 'var(--primary)' }} />
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: aiToast.done ? 'var(--emerald)' : 'var(--primary)' }}>
              {aiToast.title}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{aiToast.detail}</div>
          </div>
        </div>
      )}

      {/* Workspace Edit Modal */}
      {wsEditOpen && (
        <div className="modal-bg" onClick={() => setWsEditOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 800 }}>워크스페이스 편집</h3>
            <input
              className="input"
              placeholder="워크스페이스 이름"
              value={wsEditName}
              onChange={(e) => setWsEditName(e.target.value)}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {PRESET_ICONS.map((ic) => (
                <button
                  key={ic}
                  className={wsEditIcon === ic ? 'btn-primary' : 'btn-ghost'}
                  style={{ padding: '6px 9px', fontSize: 16 }}
                  onClick={() => setWsEditIcon(ic)}
                >
                  {ic}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn-ghost" onClick={() => setWsEditOpen(false)}>취소</button>
              <button className="btn-primary" onClick={handleRenameWorkspace} disabled={!wsEditName.trim()}>저장</button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Ingest Modal */}
      {ingestOpen && (
        <div className="modal-bg" onClick={() => setIngestOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 800 }}>새 지식 추가 (메모 · 문서 백업 · AI 정리)</h3>
            <input className="input" placeholder="제목 (선택 — 비우면 AI/자동 추출)" value={ingestTitle} onChange={(e) => setIngestTitle(e.target.value)} />
            <label className="btn-ghost" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', width: 'fit-content' }}>
              <Paperclip size={14} />
              <span>{ingestFile ? `첨부됨: ${ingestFile.name}` : 'PDF · 문서 파일 첨부 (Drive attachments/ 원본 백업)'}</span>
              <input
                type="file"
                accept=".pdf,.docx,.pptx,.xlsx,.txt,.md,.csv,.json"
                style={{ display: 'none' }}
                onChange={(e) => setIngestFile(e.target.files?.[0] || null)}
              />
            </label>
            <textarea
              className="input"
              rows={6}
              placeholder="메모나 기사 본문을 붙여넣으세요…"
              value={ingestBody}
              onChange={(e) => setIngestBody(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn-ghost" onClick={() => setIngestOpen(false)}>취소</button>
              <button className="btn-primary" onClick={handleIngest} disabled={ingesting}>
                <Sparkles size={14} /> {ingesting ? '정리 중…' : '저장하기'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
