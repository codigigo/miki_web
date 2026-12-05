/**
 * 소유자 전용 Google OAuth2 인증 게이트.
 * - 허용된 소유자 이메일(ALLOWED_OWNER_EMAIL)이 아니면 토큰을 즉시 폐기하고 접근을 차단합니다.
 * - Google Cloud Console OAuth 동의 화면을 '테스트(Testing)' 모드로 두고 본인만 등록하면
 *   Google 서버 측에서도 타인의 로그인을 원천 차단할 수 있습니다.
 */

export interface AuthSession {
  email: string;
  name: string;
  picture?: string;
  accessToken: string | null; // localhost 로컬 모드에서는 null
  expiresAt: number;
  isLocalPreview?: boolean;
}

export const OWNER_EMAIL = (import.meta.env.VITE_OWNER_EMAIL || 'codigigo@gmail.com').trim().toLowerCase();
const DEFAULT_GOOGLE_CLIENT_ID = '1044209684399-44pu5v84a2cpls4v5bmkq0dvd2r2vub8.apps.googleusercontent.com';
const BUILD_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID).trim();
const CLIENT_ID_KEY = 'miki_google_client_id';
const SESSION_KEY = 'miki_owner_session';

export function getGoogleClientId(): string {
  return BUILD_CLIENT_ID || localStorage.getItem(CLIENT_ID_KEY)?.trim() || '';
}

export function setGoogleClientId(id: string): void {
  localStorage.setItem(CLIENT_ID_KEY, id.trim());
}

export function isLocalhost(): boolean {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1';
}

export function loadSavedSession(): AuthSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as AuthSession;
    if (s.email.toLowerCase() !== OWNER_EMAIL) return null;
    if (Date.now() > s.expiresAt) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function clearSession(session?: AuthSession | null): void {
  sessionStorage.removeItem(SESSION_KEY);
  const g = (window as unknown as { google?: { accounts?: { oauth2?: { revoke: (t: string, cb?: () => void) => void } } } }).google;
  if (session?.accessToken && g?.accounts?.oauth2) {
    try {
      g.accounts.oauth2.revoke(session.accessToken);
    } catch {
      // ignore
    }
  }
}

export function signInWithGoogleOwner(clientId: string): Promise<AuthSession> {
  return new Promise((resolve, reject) => {
    const g = (window as unknown as {
      google?: {
        accounts?: {
          oauth2?: {
            initTokenClient: (cfg: {
              client_id: string;
              scope: string;
              hint?: string;
              callback: (resp: { access_token?: string; expires_in?: number; error?: string }) => void;
            }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
            revoke: (token: string, cb?: () => void) => void;
          };
        };
      };
    }).google;

    if (!g?.accounts?.oauth2) {
      reject(new Error('Google 로그인 스크립트를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.'));
      return;
    }
    if (!clientId) {
      reject(new Error('Google OAuth Client ID가 설정되지 않았습니다.'));
      return;
    }

    const client = g.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
      hint: OWNER_EMAIL,
      callback: async (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error ? `Google 로그인 취소/오류: ${resp.error}` : '액세스 토큰을 받지 못했습니다.'));
          return;
        }
        try {
          const uRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${resp.access_token}` },
          });
          if (!uRes.ok) throw new Error('사용자 정보를 확인하지 못했습니다.');
          const info = (await uRes.json()) as { email?: string; name?: string; picture?: string; email_verified?: boolean };
          const email = (info.email || '').trim().toLowerCase();

          if (!info.email_verified || email !== OWNER_EMAIL) {
            g.accounts?.oauth2?.revoke(resp.access_token);
            reject(new Error(`접근 거부: 허용된 소유자 계정(${OWNER_EMAIL})만 로그인할 수 있습니다.`));
            return;
          }

          const session: AuthSession = {
            email,
            name: info.name || 'MIKI Owner',
            picture: info.picture,
            accessToken: resp.access_token,
            expiresAt: Date.now() + ((resp.expires_in || 3500) - 60) * 1000,
          };
          sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
          resolve(session);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
    });
    client.requestAccessToken({ prompt: 'select_account' });
  });
}

export function createLocalhostSession(): AuthSession {
  const s: AuthSession = {
    email: OWNER_EMAIL,
    name: 'Local Owner',
    accessToken: null,
    expiresAt: Date.now() + 12 * 3600_000,
    isLocalPreview: true,
  };
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
  return s;
}
