import { mikiCore, RawPageInput } from '../core/mikiCore';
import {
  clearWorkspacePages,
  deleteWorkspacePage,
  isDemoSeedOnly,
  listWorkspacePages,
  loadSettings,
  saveSettings,
  saveWorkspacePage,
  saveWorkspaces,
  WebSettings,
  Workspace,
} from './storage';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
}

interface DriveListResp {
  files: DriveFile[];
  nextPageToken?: string;
}

async function driveJson<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init?.headers || {}) },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google Drive ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json() as Promise<T>;
}

async function findFolder(token: string, name: string, parentId?: string): Promise<string | null> {
  const safeName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const parentClause = parentId ? `'${parentId}' in parents` : `'root' in parents`;
  const q = encodeURIComponent(`mimeType='${FOLDER_MIME}' and name='${safeName}' and ${parentClause} and trashed=false`);
  const list = await driveJson<DriveListResp>(`${DRIVE_API}/files?q=${q}&fields=files(id,name)&spaces=drive&pageSize=10`, token);
  return list.files.length > 0 ? list.files[0].id : null;
}

async function findOrCreateFolder(token: string, name: string, parentId?: string): Promise<string> {
  const existing = await findFolder(token, name, parentId);
  if (existing) return existing;
  const created = await driveJson<DriveFile>(`${DRIVE_API}/files?fields=id,name`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) }),
  });
  return created.id;
}

async function listSubfolders(token: string, parentId: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const q = encodeURIComponent(`'${parentId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`);
    const pt = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const list = await driveJson<DriveListResp>(
      `${DRIVE_API}/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime)&spaces=drive&pageSize=100${pt}`,
      token
    );
    out.push(...list.files);
    pageToken = list.nextPageToken;
  } while (pageToken);
  return out;
}

async function listFolderTree(token: string, folderId: string, prefix = ''): Promise<Map<string, DriveFile>> {
  const out = new Map<string, DriveFile>();
  let pageToken: string | undefined;
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
    const pt = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const list = await driveJson<DriveListResp>(
      `${DRIVE_API}/files?q=${q}&pageSize=1000&spaces=drive&fields=nextPageToken,files(id,name,mimeType,modifiedTime)${pt}`,
      token
    );
    for (const f of list.files) {
      const rel = prefix ? `${prefix}/${f.name}` : f.name;
      if (f.mimeType === FOLDER_MIME) {
        const sub = await listFolderTree(token, f.id, rel);
        sub.forEach((v, k) => out.set(k, v));
      } else if (f.name.endsWith('.md')) {
        out.set(rel, f);
      }
    }
    pageToken = list.nextPageToken;
  } while (pageToken);
  return out;
}

async function downloadText(token: string, fileId: string): Promise<string> {
  const res = await fetch(`${DRIVE_API}/files/${fileId}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Drive download failed (${res.status})`);
  return res.text();
}

async function uploadText(token: string, rootId: string, relPath: string, content: string, existingId?: string): Promise<void> {
  if (existingId) {
    const res = await fetch(`${DRIVE_UPLOAD}/files/${existingId}?uploadType=media`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/markdown; charset=utf-8' },
      body: content,
    });
    if (!res.ok) throw new Error(`Drive update failed (${res.status})`);
    return;
  }
  const parts = relPath.split('/');
  let parentId = rootId;
  for (let i = 0; i < parts.length - 1; i++) {
    parentId = await findOrCreateFolder(token, parts[i], parentId);
  }
  const fileName = parts[parts.length - 1];
  const boundary = 'miki_boundary_' + Date.now();
  const meta = JSON.stringify({ name: fileName, parents: [parentId], mimeType: 'text/markdown' });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
  const res = await fetch(`${DRIVE_UPLOAD}/files?uploadType=multipart`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw new Error(`Drive upload failed (${res.status})`);
}

export interface SyncSummary {
  uploaded: number;
  downloaded: number;
  pages: RawPageInput[];
}

export interface AllWorkspacesSyncSummary {
  workspaces: Workspace[];
  activeWsId: string;
  uploaded: number;
  downloaded: number;
  driveFolderCount: number;
  activePages: RawPageInput[];
  settings: WebSettings;
}

interface CloudSettingsPayload {
  version: number;
  updatedAt: number;
  themePreset: string;
  wikiLanguage: string;
  provider: string;
  apiKeys?: Record<string, string>;
  workspaces?: Array<{ id?: string; name: string; icon?: string }>;
}

const SETTINGS_FILE_NAME = '_miki_settings.json';

function cleanApiKeys(keys?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!keys) return out;
  for (const [k, v] of Object.entries(keys)) {
    const trimmed = (v || '').trim();
    if (trimmed) out[k] = trimmed;
  }
  return out;
}

async function findFileInFolder(token: string, name: string, parentId: string): Promise<DriveFile | null> {
  const safeName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = encodeURIComponent(`name='${safeName}' and '${parentId}' in parents and trashed=false`);
  const list = await driveJson<DriveListResp>(`${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,modifiedTime)&spaces=drive&pageSize=5`, token);
  return list.files.length > 0 ? list.files[0] : null;
}

async function uploadJsonFile(token: string, parentId: string, name: string, payload: unknown, existingId?: string): Promise<void> {
  const bodyStr = JSON.stringify(payload, null, 2);
  if (existingId) {
    const res = await fetch(`${DRIVE_UPLOAD}/files/${existingId}?uploadType=media`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: bodyStr,
    });
    if (!res.ok) throw new Error(`Drive settings update failed (${res.status})`);
    return;
  }
  const boundary = 'miki_json_' + Date.now();
  const meta = JSON.stringify({ name, parents: [parentId], mimeType: 'application/json' });
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${bodyStr}\r\n--${boundary}--`;
  const res = await fetch(`${DRIVE_UPLOAD}/files?uploadType=multipart`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw new Error(`Drive settings upload failed (${res.status})`);
}

async function syncSettingsWithDrive(
  token: string,
  mikiRootId: string,
  workspaces: Workspace[]
): Promise<{ settings: WebSettings; workspaces: Workspace[] }> {
  const local = loadSettings();
  const localUpdatedAt = local.updatedAt || 0;
  const localKeys = cleanApiKeys(local.apiKeys);
  const remoteFile = await findFileInFolder(token, SETTINGS_FILE_NAME, mikiRootId);

  let mergedSettings = local;
  let mergedWorkspaces = workspaces;

  if (remoteFile) {
    try {
      const raw = await downloadText(token, remoteFile.id);
      const remote = JSON.parse(raw) as Partial<CloudSettingsPayload>;
      const remoteUpdatedAt = remote.updatedAt || (remoteFile.modifiedTime ? Date.parse(remoteFile.modifiedTime) : 0);
      const remoteKeys = cleanApiKeys(remote.apiKeys);

      if (remoteUpdatedAt > localUpdatedAt) {
        const validProvider = remote.provider === 'OPENAI' || remote.provider === 'GROK' || remote.provider === 'GEMINI'
          ? remote.provider
          : local.provider;
        mergedSettings = {
          ...local,
          themeId: remote.themePreset || local.themeId,
          wikiLanguage: remote.wikiLanguage || local.wikiLanguage,
          provider: validProvider,
          apiKeys: { ...localKeys, ...remoteKeys },
          updatedAt: remoteUpdatedAt,
        };
        saveSettings(mergedSettings);
      } else {
        // 로컬이 최신이어도 비어 있는 API 키는 원격에서 채워줌
        const combinedKeys = { ...remoteKeys, ...localKeys };
        if (JSON.stringify(combinedKeys) !== JSON.stringify(localKeys)) {
          mergedSettings = { ...local, apiKeys: combinedKeys };
          saveSettings(mergedSettings);
        }
        if (localUpdatedAt > remoteUpdatedAt) {
          await uploadJsonFile(token, mikiRootId, SETTINGS_FILE_NAME, {
            version: 1,
            updatedAt: localUpdatedAt,
            themePreset: mergedSettings.themeId,
            wikiLanguage: mergedSettings.wikiLanguage,
            provider: mergedSettings.provider,
            apiKeys: combinedKeys,
            workspaces: workspaces.map((w) => ({ id: w.id, name: w.name, icon: w.icon })),
          } satisfies CloudSettingsPayload, remoteFile.id);
        }
      }

      // Apply workspace icons from cloud metadata
      if (Array.isArray(remote.workspaces)) {
        const iconByName = new Map(remote.workspaces.map((w) => [w.name.toLowerCase(), w.icon]));
        mergedWorkspaces = workspaces.map((w) => ({
          ...w,
          icon: iconByName.get(w.name.toLowerCase()) || w.icon,
        }));
      }
    } catch {
      // ignore malformed remote settings
    }
  } else if (localUpdatedAt > 0 || Object.keys(localKeys).length > 0) {
    await uploadJsonFile(token, mikiRootId, SETTINGS_FILE_NAME, {
      version: 1,
      updatedAt: localUpdatedAt || Date.now(),
      themePreset: local.themeId,
      wikiLanguage: local.wikiLanguage,
      provider: local.provider,
      apiKeys: localKeys,
      workspaces: workspaces.map((w) => ({ id: w.id, name: w.name, icon: w.icon })),
    } satisfies CloudSettingsPayload);
  }

  return { settings: mergedSettings, workspaces: mergedWorkspaces };
}

const SYNCED_PATHS_PREFIX = 'miki_web_synced_paths::';

function loadSyncedPaths(wsId: string): Set<string> {
  try {
    const raw = localStorage.getItem(SYNCED_PATHS_PREFIX + wsId);
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch {
    // ignore
  }
  return new Set();
}

function saveSyncedPaths(wsId: string, paths: Iterable<string>): void {
  try {
    localStorage.setItem(SYNCED_PATHS_PREFIX + wsId, JSON.stringify(Array.from(paths)));
  } catch {
    // ignore
  }
}

function clearSyncedPaths(wsId: string): void {
  try {
    localStorage.removeItem(SYNCED_PATHS_PREFIX + wsId);
  } catch {
    // ignore
  }
}

async function syncOneFolder(
  token: string,
  wsId: string,
  wsFolderId: string,
  skipUploadIfDemoSeed: boolean
): Promise<SyncSummary> {
  const remoteMap = await listFolderTree(token, wsFolderId);
  let localList = await listWorkspacePages(wsId);

  // 로컬에 데모 시드만 있고 Drive에 실제 파일이 있으면 데모 시드를 비우고 Drive 내용을 그대로 가져옴
  if (skipUploadIfDemoSeed && isDemoSeedOnly(localList) && remoteMap.size > 0) {
    await clearWorkspacePages(wsId);
    localList = [];
  }

  const prevSynced = loadSyncedPaths(wsId);
  const localMap = new Map(localList.map((p) => [p.path, p]));
  let uploaded = 0;
  let downloaded = 0;
  const allPaths = new Set([...remoteMap.keys(), ...localMap.keys()]);

  for (const path of allPaths) {
    const remote = remoteMap.get(path);
    const local = localMap.get(path);
    if (remote && !local) {
      const text = await downloadText(token, remote.id);
      const rTime = remote.modifiedTime ? Date.parse(remote.modifiedTime) : Date.now();
      await saveWorkspacePage(wsId, path, text, rTime);
      downloaded++;
    } else if (local && !remote) {
      if (skipUploadIfDemoSeed && isDemoSeedOnly(localList)) continue;
      if (prevSynced.has(path)) {
        // 모바일/Drive에서 삭제된 파일 → 로컬 캐시에서도 제거 (되살아남 방지)
        await deleteWorkspacePage(wsId, path);
        downloaded++;
      } else {
        await uploadText(token, wsFolderId, path, local.raw);
        uploaded++;
      }
    } else if (remote && local) {
      const rTime = remote.modifiedTime ? Date.parse(remote.modifiedTime) : 0;
      if (path === 'log.md') {
        const remoteText = await downloadText(token, remote.id);
        const merged = mikiCore.mergeLogs(remoteText, local.raw);
        if (merged !== local.raw) {
          await saveWorkspacePage(wsId, path, merged, Date.now());
          downloaded++;
        }
        if (merged !== remoteText) {
          await uploadText(token, wsFolderId, path, merged, remote.id);
          uploaded++;
        }
      } else if (rTime > local.mtime + 2000) {
        const text = await downloadText(token, remote.id);
        await saveWorkspacePage(wsId, path, text, rTime);
        downloaded++;
      } else if (local.mtime > rTime + 2000) {
        await uploadText(token, wsFolderId, path, local.raw, remote.id);
        uploaded++;
      }
    }
  }

  const finalPages = await listWorkspacePages(wsId);
  saveSyncedPaths(wsId, finalPages.map((p) => p.path));
  return { uploaded, downloaded, pages: finalPages };
}

const MIN_REQUIRED_BYTES = 1024 * 1024; // 1MB

async function checkDriveStorageQuota(token: string): Promise<void> {
  try {
    const data = await driveJson<{ storageQuota?: { limit?: string; usage?: string } }>(
      `${DRIVE_API}/about?fields=storageQuota(limit,usage)`,
      token
    );
    const limit = Number(data.storageQuota?.limit || 0);
    const usage = Number(data.storageQuota?.usage || 0);
    if (limit > 0 && limit - usage < MIN_REQUIRED_BYTES) {
      const remainKb = Math.max(0, Math.floor((limit - usage) / 1024));
      throw new Error(`Google Drive 저장 공간이 부족합니다 (남은 용량: ${remainKb}KB). 공간을 확보한 뒤 다시 동기화해 주세요.`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('저장 공간이 부족')) throw e;
  }
}

/**
 * Android MIKI 앱과 동일한 Google Drive `Miki/<워크스페이스명>/` 구조를 자동 탐색하여
 * 모든 워크스페이스를 양방향 동기화합니다.
 */
export async function syncAllWorkspacesWithDrive(
  token: string,
  currentWorkspaces: Workspace[],
  currentActiveWsId: string
): Promise<AllWorkspacesSyncSummary> {
  await checkDriveStorageQuota(token);
  const mikiRoot = await findOrCreateFolder(token, 'Miki');
  const remoteFolders = await listSubfolders(token, mikiRoot);

  // 1. Drive의 Miki/ 하위 폴더들을 로컬 워크스페이스 목록에 병합
  //    - 기존에 Drive와 동기화되었던 워크스페이스(id가 'ws_'로 시작하거나 'default')가
  //      Drive에서 삭제되어 더 이상 존재하지 않으면 로컬에서도 깔끔히 제거 (되살아남 방지!)
  const folderIdByWsId = new Map<string, string>();
  const remoteByName = new Map(remoteFolders.map((rf) => [rf.name.toLowerCase(), rf]));
  const finalWorkspaces: Workspace[] = [];

  for (const w of currentWorkspaces) {
    const matched = remoteByName.get(w.name.toLowerCase());
    if (matched) {
      const expectedId = matched.name === '기본 위키' ? 'default' : `ws_${matched.id}`;
      if (w.id.startsWith('ws_') && w.id !== expectedId) {
        // 모바일/Drive 초기화 후 같은 이름으로 새로 생성된 폴더 → 구 IndexedDB 캐시 정리
        await clearWorkspacePages(w.id);
        clearSyncedPaths(w.id);
        folderIdByWsId.set(expectedId, matched.id);
        finalWorkspaces.push({ ...w, id: expectedId });
      } else {
        folderIdByWsId.set(w.id, matched.id);
        finalWorkspaces.push(w);
      }
    } else if (remoteFolders.length > 0 && (w.id.startsWith('ws_') || w.id === 'default')) {
      // 모바일/Drive에서 삭제된 워크스페이스 → 로컬 캐시도 함께 정리해 Drive에 되살리지 않음
      await clearWorkspacePages(w.id);
      clearSyncedPaths(w.id);
    } else {
      // 웹에서 방금 새로 만든 미동기화 로컬 워크스페이스(ws-<timestamp>)만 유지
      finalWorkspaces.push(w);
    }
  }

  for (const rf of remoteFolders) {
    const already = finalWorkspaces.some((w) => w.name.toLowerCase() === rf.name.toLowerCase());
    if (!already) {
      const newId = rf.name === '기본 위키' ? 'default' : `ws_${rf.id}`;
      finalWorkspaces.push({ id: newId, name: rf.name, icon: '📚' });
      folderIdByWsId.set(newId, rf.id);
    }
  }

  if (finalWorkspaces.length === 0) {
    finalWorkspaces.push({ id: 'default', name: '기본 위키', icon: '📚' });
  }
  saveWorkspaces(finalWorkspaces);

  // 2. 각 워크스페이스 양방향 동기화
  let totalUploaded = 0;
  let totalDownloaded = 0;
  const pageCountByWsId = new Map<string, number>();

  for (const ws of finalWorkspaces) {
    let wsFolderId = folderIdByWsId.get(ws.id);
    if (!wsFolderId) {
      const localPages = await listWorkspacePages(ws.id);
      // 데모 시드만 있는 미생성 로컬 워크스페이스는 Drive에 빈 폴더를 만들지 않음
      if (localPages.length === 0 || isDemoSeedOnly(localPages)) {
        pageCountByWsId.set(ws.id, localPages.length);
        continue;
      }
      wsFolderId = await findOrCreateFolder(token, ws.name, mikiRoot);
    }
    const res = await syncOneFolder(token, ws.id, wsFolderId, true);
    totalUploaded += res.uploaded;
    totalDownloaded += res.downloaded;
    pageCountByWsId.set(ws.id, res.pages.length);
  }

  // 3. 설정 파일(Miki/_miki_settings.json) 양방향 동기화 (테마/언어/프로바이더/워크스페이스 아이콘)
  const syncedMeta = await syncSettingsWithDrive(token, mikiRoot, finalWorkspaces);
  const syncedWorkspaces = syncedMeta.workspaces;
  saveWorkspaces(syncedWorkspaces);

  // 4. 활성 워크스페이스 결정 (현재 활성 워크스페이스가 없거나 비어있으면 페이지가 있는 첫 워크스페이스로 전환)
  let nextActiveId = syncedWorkspaces.some((w) => w.id === currentActiveWsId)
    ? currentActiveWsId
    : syncedWorkspaces[0].id;
  if ((pageCountByWsId.get(nextActiveId) || 0) === 0) {
    const nonEmpty = syncedWorkspaces.find((w) => (pageCountByWsId.get(w.id) || 0) > 0);
    if (nonEmpty) nextActiveId = nonEmpty.id;
  }

  const activePages = await listWorkspacePages(nextActiveId);
  return {
    workspaces: syncedWorkspaces,
    activeWsId: nextActiveId,
    uploaded: totalUploaded,
    downloaded: totalDownloaded,
    driveFolderCount: remoteFolders.length,
    activePages,
    settings: syncedMeta.settings,
  };
}

export async function syncWorkspaceWithDrive(
  token: string,
  wsId: string,
  wsName: string
): Promise<SyncSummary> {
  const mikiRoot = await findOrCreateFolder(token, 'Miki');
  const wsFolder = await findOrCreateFolder(token, wsName, mikiRoot);
  return syncOneFolder(token, wsId, wsFolder, false);
}

/** Google Drive 파일/폴더를 휴지통으로 이동 */
async function trashDriveItem(token: string, fileId: string): Promise<void> {
  const res = await fetch(`${DRIVE_API}/files/${fileId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok) throw new Error(`Drive trash failed (${res.status})`);
}

/** 워크스페이스 삭제 시 Google Drive의 Miki/<워크스페이스명> 폴더도 휴지통으로 이동 */
export async function trashWorkspaceOnDrive(token: string, wsName: string): Promise<void> {
  const mikiRoot = await findFolder(token, 'Miki');
  if (!mikiRoot) return;
  const wsFolder = await findFolder(token, wsName, mikiRoot);
  if (wsFolder) {
    await trashDriveItem(token, wsFolder);
  }
}

/** 워크스페이스 이름 변경 시 Google Drive의 기존 폴더 이름을 제자리에서 변경 */
export async function renameWorkspaceOnDrive(token: string, oldName: string, newName: string): Promise<void> {
  if (oldName.trim() === newName.trim()) return;
  const mikiRoot = await findFolder(token, 'Miki');
  if (!mikiRoot) return;
  const wsFolder = await findFolder(token, oldName, mikiRoot);
  if (!wsFolder) return;
  const res = await fetch(`${DRIVE_API}/files/${wsFolder}?fields=id,name`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: newName.trim() }),
  });
  if (!res.ok) throw new Error(`Drive rename failed (${res.status})`);
}

/** 위키 페이지 삭제 시 Google Drive의 해당 .md 파일도 휴지통으로 이동 (되살아남 방지) */
export async function trashPageOnDrive(token: string, wsName: string, relPath: string): Promise<void> {
  const mikiRoot = await findFolder(token, 'Miki');
  if (!mikiRoot) return;
  const wsFolder = await findFolder(token, wsName, mikiRoot);
  if (!wsFolder) return;
  const parts = relPath.split('/');
  let parentId = wsFolder;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = await findFolder(token, parts[i], parentId);
    if (!next) return;
    parentId = next;
  }
  const file = await findFileInFolder(token, parts[parts.length - 1], parentId);
  if (file) {
    await trashDriveItem(token, file.id);
  }
}

/** PDF·문서 원본 파일을 Google Drive Miki/<워크스페이스명>/attachments/ 에 백업 */
export async function uploadAttachmentToDrive(token: string, wsName: string, file: File): Promise<string> {
  const mikiRoot = await findOrCreateFolder(token, 'Miki');
  const wsFolder = await findOrCreateFolder(token, wsName, mikiRoot);
  const attachFolder = await findOrCreateFolder(token, 'attachments', wsFolder);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  const safeName = `${stamp}-${file.name.replace(/[/\\:*?"<>|]+/g, '_')}`;
  const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');

  const meta = JSON.stringify({ name: safeName, parents: [attachFolder], mimeType: mime });
  const form = new FormData();
  form.append('metadata', new Blob([meta], { type: 'application/json' }));
  form.append('file', file);

  const res = await fetch(`${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Drive attachment upload failed (${res.status})`);
  return `attachments/${safeName}`;
}

/** Google Drive의 Miki 루트 폴더 전체를 휴지통으로 이동 (전체 초기화) */
export async function resetDriveMikiFolder(token: string): Promise<void> {
  const safeName = 'Miki';
  const q = encodeURIComponent(`mimeType='${FOLDER_MIME}' and name='${safeName}' and 'root' in parents and trashed=false`);
  const list = await driveJson<DriveListResp>(`${DRIVE_API}/files?q=${q}&fields=files(id,name)&spaces=drive&pageSize=20`, token);
  for (const f of list.files) {
    await trashDriveItem(token, f.id);
  }
}

export { clearWorkspacePages, deleteWorkspacePage };
