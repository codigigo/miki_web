import React, { useState } from 'react';
import { Lock, LogIn, ShieldCheck } from 'lucide-react';
import {
  AuthSession,
  createLocalhostSession,
  getGoogleClientId,
  isLocalhost,
  OWNER_EMAIL,
  setGoogleClientId,
  signInWithGoogleOwner,
} from '../platform/auth';

interface Props {
  onAuthenticated: (session: AuthSession) => void;
}

export const LoginGate: React.FC<Props> = ({ onAuthenticated }) => {
  const [clientId, setClientIdState] = useState(getGoogleClientId());
  const [showSetup, setShowSetup] = useState(!getGoogleClientId());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleLogin = async () => {
    setError(null);
    const id = clientId.trim();
    if (!id) {
      setShowSetup(true);
      setError('먼저 Google OAuth Client ID를 입력해 주세요.');
      return;
    }
    setGoogleClientId(id);
    setLoading(true);
    try {
      const session = await signInWithGoogleOwner(id);
      onAuthenticated(session);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="gate-wrap">
      <div className="gate-card">
        <img src="icon.png" alt="MIKI" className="gate-icon" />
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800 }}>MIKI Personal Wiki</h1>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 6 }}>
            소유자 전용 프라이빗 웹 앱입니다.
          </p>
        </div>

        <div className="pill" style={{ gap: 6 }}>
          <ShieldCheck size={14} /> 허용된 계정: {OWNER_EMAIL}
        </div>

        {error && <div className="error-box">{error}</div>}

        <button className="btn-primary" style={{ width: '100%', justifyContent: 'center', padding: '11px 16px' }} onClick={handleGoogleLogin} disabled={loading}>
          <LogIn size={16} />
          {loading ? 'Google 인증 확인 중…' : 'Google 계정으로 로그인'}
        </button>

        {showSetup ? (
          <div style={{ width: '100%', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
            <label style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 600 }}>
              Google OAuth Client ID (최초 1회 또는 GitHub Secret 설정)
            </label>
            <input
              className="input"
              value={clientId}
              onChange={(e) => setClientIdState(e.target.value)}
              placeholder="1234567890-xxxx.apps.googleusercontent.com"
            />
          </div>
        ) : (
          <button className="btn-ghost" style={{ fontSize: 11.5 }} onClick={() => setShowSetup(true)}>
            OAuth Client ID 변경
          </button>
        )}

        {isLocalhost() && (
          <button
            className="btn-ghost"
            style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
            onClick={() => onAuthenticated(createLocalhostSession())}
          >
            <Lock size={14} /> 로컬 개발 미리보기 (localhost 전용)
          </button>
        )}

        <p style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          타 계정은 로그인 즉시 토큰이 폐기되며 접근이 차단됩니다.<br />
          데이터는 본인 Google Drive와 브라우저에만 저장됩니다.
        </p>
      </div>
    </div>
  );
};
