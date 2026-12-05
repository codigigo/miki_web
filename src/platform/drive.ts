import { mikiCore, RawPageInput } from '../core/mikiCore';
import { deleteWorkspacePage, listWorkspacePages, saveWorkspacePage } from './storage';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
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

async function findOrCreateFolder(token: string, name: string, parentId?: string): Promise<string> {
  const safeName = name.replace(/'/g, "\\'");
  const parentClause = parentId ? `'${parentId}' in parents` : `'root' in parents`;
  const q = encodeURIComponent(`mimeType='${FOLDER_MIME}' and name='${safeName}' and ${parentClause} and trashed=false`);
  const list = await driveJson<{ files: DriveFile[] }>(`${DRIVE_API}/files?q=${q}&fields=files(id,name)`, token);
  if (list.files.length > 0) return list.files[0].id;
  const created = await driveJson<DriveFile>(`${DRIVE_API}/files`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) }),
  });
  return created.id;
}

async function listFolderTree(token: string, folderId: string, prefix = ''): Promise<Map<string, DriveFile>> {
  const out = new Map<string, DriveFile>();
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const list = await driveJson<{ files: DriveFile[] }>(
    `${DRIVE_API}/files?q=${q}&pageSize=1000&fields=files(id,name,mimeType,modifiedTime)`,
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

/**
 * Android MIKI 앱과 동일한 Google Drive `Miki/<워크스페이스명>/` 폴더로 양방향 동기화.
 */
export async function syncWorkspaceWithDrive(
  token: string,
  wsId: string,
  wsName: string
): Promise<SyncSummary> {
  const mikiRoot = await findOrCreateFolder(token, 'Miki');
  const wsFolder = await findOrCreateFolder(token, wsName, mikiRoot);
  const remoteMap = await listFolderTree(token, wsFolder);
  const localList = await listWorkspacePages(wsId);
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
      await uploadText(token, wsFolder, path, local.raw);
      uploaded++;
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
          await uploadText(token, wsFolder, path, merged, remote.id);
          uploaded++;
        }
      } else if (rTime > local.mtime + 2000) {
        const text = await downloadText(token, remote.id);
        await saveWorkspacePage(wsId, path, text, rTime);
        downloaded++;
      } else if (local.mtime > rTime + 2000) {
        await uploadText(token, wsFolder, path, local.raw, remote.id);
        uploaded++;
      }
    }
  }

  return { uploaded, downloaded, pages: await listWorkspacePages(wsId) };
}

export { deleteWorkspacePage };
