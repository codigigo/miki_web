# MIKI Web — 나만의 LLM Wiki (GitHub Pages)

[`miki_core`](https://github.com/codigigo/miki_core) (Kotlin Multiplatform) 기반의 **소유자 전용** 개인 LLM 위키 웹 앱입니다.
별도의 서버 없이 브라우저(IndexedDB) + **Google Drive (`Miki/<워크스페이스>/`)** 로 Android 앱(`codigigo/miki`)과 동일한 위키를 동기화합니다.

## 보안 (나만 사용 가능)

1. **Google OAuth 소유자 제한 게이트**: 허용된 이메일(`VITE_OWNER_EMAIL`, 기본 `codigigo@gmail.com`)로 Google 로그인하지 않으면 앱 화면에 진입할 수 없습니다.
2. **Google Cloud OAuth 테스트 모드 권장**: Google Cloud Console → OAuth 동의 화면을 **테스트(Testing)** 상태로 두고 테스트 사용자에 본인 이메일만 등록하면, 구글 인증 단계에서부터 다른 계정의 로그인 자체가 차단됩니다.
3. **API 키 로컬 전용**: LLM API 키는 브라우저 로컬 저장소에만 보관되며 GitHub 저장소에 올라가지 않습니다.

## 배포 설정 (GitHub Pages)

1. Google Cloud Console에서 **웹 애플리케이션용 OAuth 2.0 클라이언트 ID** 생성
   - 승인된 자바스크립트 원본: `https://codigigo.github.io`, `http://localhost:5173`
   - Google Drive API 사용 설정
2. GitHub 저장소 `codigigo/miki_web` → Settings → Secrets and variables → Actions에 추가:
   - `VITE_GOOGLE_CLIENT_ID`: 위에서 발급받은 OAuth Client ID
   - `VITE_OWNER_EMAIL`: 허용할 본인 구글 이메일 (기본값 `codigigo@gmail.com`)
3. Settings → Pages → Source를 **GitHub Actions**로 선택하면 `main` 푸시마다 자동 배포됩니다.

## 로컬 실행

```bash
# 1) miki_core JS 라이브러리 빌드 (최초 1회 또는 코어 수정 시)
cd ../miki_core && ./gradlew jsProductionLibraryCompileSync

# 2) miki_web 개발 서버 실행
cd ../miki_web && npm install && npm run dev
```
