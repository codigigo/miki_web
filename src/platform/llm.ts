import { mikiCore, RawPageInput, WikiPage } from '../core/mikiCore';
import { WebSettings } from './storage';

const WORKING_MODEL_KEY = 'miki_web_working_models';

function getCachedModel(provider: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem(WORKING_MODEL_KEY) || '{}') as Record<string, string>;
    return map[provider] || null;
  } catch {
    return null;
  }
}

function setCachedModel(provider: string, model: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(WORKING_MODEL_KEY) || '{}') as Record<string, string>;
    map[provider] = model;
    localStorage.setItem(WORKING_MODEL_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function fallbackModelsFor(provider: WebSettings['provider']): string[] {
  const core = mikiCore.modelCandidates(provider);
  const stable =
    provider === 'GEMINI'
      ? ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
      : provider === 'OPENAI'
        ? ['gpt-4.1-mini', 'gpt-4o-mini']
        : ['grok-3-mini', 'grok-3'];
  const cached = getCachedModel(provider);
  const ordered = [...(cached ? [cached] : []), ...stable, ...core];
  return Array.from(new Set(ordered));
}

async function discoverGeminiModel(apiKey: string): Promise<string | null> {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const candidates = (data.models || [])
      .filter(
        (m) =>
          m.name?.startsWith('models/gemini-') &&
          m.supportedGenerationMethods?.includes('generateContent') &&
          !/embed|tts|audio|image|video|aqa|robotics|computer-use|vision/i.test(m.name)
      )
      .map((m) => m.name!.replace(/^models\//, ''));
    const flash = candidates.find((n) => n.includes('flash') && !n.includes('exp'));
    return flash || candidates[0] || null;
  } catch {
    return null;
  }
}

async function callGeminiOnce(apiKey: string, model: string, system: string, userPrompt: string): Promise<{ ok: boolean; status: number; text: string }> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 2048 },
      }),
    }
  );
  if (!res.ok) {
    return { ok: false, status: res.status, text: (await res.text()).slice(0, 300) };
  }
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return {
    ok: true,
    status: res.status,
    text: data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim() || '',
  };
}

async function callOpenAiCompatOnce(
  endpoint: string,
  apiKey: string,
  model: string,
  system: string,
  userPrompt: string
): Promise<{ ok: boolean; status: number; text: string }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    return { ok: false, status: res.status, text: (await res.text()).slice(0, 300) };
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return { ok: true, status: res.status, text: data.choices?.[0]?.message?.content?.trim() || '' };
}

async function callCloudLlm(settings: WebSettings, system: string, userPrompt: string): Promise<string> {
  const provider = settings.provider;
  const key = (settings.apiKeys[provider] || '').trim();
  if (!key) throw new Error(`${provider} API 키가 설정되지 않았습니다. 설정에서 키를 입력해 주세요.`);

  const candidates = fallbackModelsFor(provider);
  let lastError = '';

  if (provider === 'GEMINI') {
    for (const model of candidates) {
      const r = await callGeminiOnce(key, model, system, userPrompt);
      if (r.ok) {
        setCachedModel(provider, model);
        return r.text;
      }
      lastError = `Gemini ${r.status} (${model}): ${r.text}`;
      // 404/400 모델 미지원 오류면 다음 후보로 자동 폴백, 401/403 인증 오류면 즉시 중단
      if (r.status === 401 || r.status === 403) throw new Error(lastError);
    }
    // 내장 후보가 모두 실패하면 Gemini API에서 사용 가능한 모델 목록을 동적으로 조회
    const discovered = await discoverGeminiModel(key);
    if (discovered && !candidates.includes(discovered)) {
      const r = await callGeminiOnce(key, discovered, system, userPrompt);
      if (r.ok) {
        setCachedModel(provider, discovered);
        return r.text;
      }
      lastError = `Gemini ${r.status} (${discovered}): ${r.text}`;
    }
    throw new Error(lastError || 'Gemini 모델 호출에 실패했습니다.');
  }

  const endpoint = provider === 'OPENAI' ? 'https://api.openai.com/v1/chat/completions' : 'https://api.x.ai/v1/chat/completions';
  for (const model of candidates) {
    const r = await callOpenAiCompatOnce(endpoint, key, model, system, userPrompt);
    if (r.ok) {
      setCachedModel(provider, model);
      return r.text;
    }
    lastError = `${provider} ${r.status} (${model}): ${r.text}`;
    if (r.status === 401 || r.status === 403) throw new Error(lastError);
  }
  throw new Error(lastError || `${provider} 모델 호출에 실패했습니다.`);
}

export interface AskResult {
  question: string;
  answer: string;
  sources: WikiPage[];
}

export async function askWiki(settings: WebSettings, pages: RawPageInput[], question: string): Promise<AskResult> {
  const hits = mikiCore.search(pages, question, 6);
  const context = hits
    .map((h, i) => `[${i + 1}] ${h.page.path} — ${h.page.frontmatter.title || h.page.path}\n${h.page.body.slice(0, 3000)}`)
    .join('\n\n---\n\n');
  const system = `너는 개인 지식 위키 MIKI의 지식 전문가다. ${settings.wikiLanguage}로 간결하고 정확하게 답한다. 근거 문장 끝에 [1], [2] 형식으로 출처 번호를 붙인다.`;
  const user = `[위키 페이지]\n${context || '(관련 페이지 없음)'}\n\n[질문]\n${question}`;
  const answer = await callCloudLlm(settings, system, user);
  return { question, answer, sources: hits.map((h) => h.page) };
}

export async function ingestToWiki(
  settings: WebSettings,
  pages: RawPageInput[],
  titleHint: string,
  content: string
): Promise<{ path: string; raw: string; title: string }> {
  const existingTitles = pages
    .filter((p) => !p.path.startsWith('raw/'))
    .slice(0, 40)
    .map((p) => p.path)
    .join(', ');
  const today = new Date().toISOString().slice(0, 10);
  const system = `너는 개인 지식 위키 사서다. ${settings.wikiLanguage}로 깔끔한 마크다운 위키 페이지 1개를 작성한다. frontmatter(title, type: concept, tags, created: ${today}, updated: ${today}, summary, related)를 반드시 포함하고 관련 기존 페이지나 등장하는 주요 인물([[인물/이름]])·주제 키워드가 있으면 [[경로]] 위키링크와 related로 양방향 연결하라. 코드펜스 없이 마크다운만 출력한다.`;
  const user = `[기존 페이지 경로] ${existingTitles || '(없음)'}\n\n[제목 힌트] ${titleHint}\n[새 자료]\n${content.slice(0, 15000)}`;
  const md = await callCloudLlm(settings, system, user);
  const cleanMd = md.replace(/^```(?:markdown|md)?\n?/i, '').replace(/\n?```$/, '').trim() + '\n';
  const parsed = mikiCore.parsePage('개념/tmp.md', cleanMd);
  const title = parsed.frontmatter.title || titleHint || '새 메모';
  const slug = mikiCore.slugify(title);
  const path = mikiCore.sanitizePath(`개념/${slug}.md`) || `개념/page-${Date.now()}.md`;
  return { path, raw: cleanMd, title };
}
