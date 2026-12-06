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

function extractErrorMessage(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; status?: string } };
    if (parsed.error?.message) {
      return parsed.error.status ? `${parsed.error.status}: ${parsed.error.message}` : parsed.error.message;
    }
  } catch {
    // fallback to raw text
  }
  return raw.slice(0, 300);
}

async function callGeminiOnce(
  apiKey: string,
  model: string,
  system: string,
  userPrompt: string,
  youtubeUrl?: string,
  maxOutputTokens = 4096
): Promise<{ ok: boolean; status: number; text: string }> {
  const userParts: Array<Record<string, unknown>> = [];
  if (youtubeUrl) {
    userParts.push({ fileData: { fileUri: youtubeUrl } });
  }
  userParts.push({ text: userPrompt });

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: userParts }],
        generationConfig: { temperature: 0.25, maxOutputTokens },
      }),
    }
  );
  if (!res.ok) {
    return { ok: false, status: res.status, text: extractErrorMessage(await res.text()) };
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

async function callCloudLlm(
  settings: WebSettings,
  system: string,
  userPrompt: string,
  opts?: { youtubeUrl?: string; maxOutputTokens?: number }
): Promise<string> {
  const provider = settings.provider;
  const key = (settings.apiKeys[provider] || '').trim();
  if (!key) throw new Error(`${provider} API 키가 설정되지 않았습니다. 설정에서 키를 입력해 주세요.`);

  const candidates = fallbackModelsFor(provider);
  let lastError = '';

  if (provider === 'GEMINI') {
    for (const model of candidates) {
      const r = await callGeminiOnce(key, model, system, userPrompt, opts?.youtubeUrl, opts?.maxOutputTokens ?? 4096);
      if (r.ok) {
        setCachedModel(provider, model);
        return r.text;
      }
      lastError = `Gemini ${r.status} (${model}): ${r.text}`;
      if (r.status === 401 || r.status === 403 || /api[_ ]key[_ ]invalid|api key not valid/i.test(r.text)) {
        throw new Error(`Gemini API 키가 올바르지 않습니다. 설정에서 키를 다시 확인해 주세요.\n(${r.text})`);
      }
    }
    const discovered = await discoverGeminiModel(key);
    if (discovered && !candidates.includes(discovered)) {
      const r = await callGeminiOnce(key, discovered, system, userPrompt, opts?.youtubeUrl, opts?.maxOutputTokens ?? 4096);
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

export function extractYouTubeUrl(text: string): string | null {
  const m = text.match(
    /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^\s&#]*&)*v=([\w-]{11})|shorts\/([\w-]{11})|live\/([\w-]{11}))|youtu\.be\/([\w-]{11}))/i
  );
  const id = m?.[1] || m?.[2] || m?.[3] || m?.[4];
  return id ? `https://www.youtube.com/watch?v=${id}` : null;
}

export interface IngestedPage {
  path: string;
  raw: string;
  title: string;
}

export async function ingestToWiki(
  settings: WebSettings,
  pages: RawPageInput[],
  titleHint: string,
  content: string
): Promise<{ pages: IngestedPage[]; logSummary: string }> {
  const ytUrl = extractYouTubeUrl(content);
  if (ytUrl && settings.provider !== 'GEMINI') {
    throw new Error('유튜브 영상 분석은 Gemini API 키가 필요합니다. 설정에서 제공자를 Gemini로 선택해 주세요.');
  }

  const existingPaths = pages
    .filter((p) => !p.path.startsWith('raw/') && !['index.md', 'log.md', 'SCHEMA.md', 'purpose.md', 'overview.md'].includes(p.path))
    .slice(0, 60)
    .map((p) => p.path)
    .join(', ');
  const today = new Date().toISOString().slice(0, 10);

  const system = `너는 개인 지식 그래프 위키(MIKI)를 구축하는 사서 에이전트다. 모든 페이지는 ${settings.wikiLanguage}로 작성한다.
- 입력 자료(또는 첨부된 유튜브 영상)의 핵심 내용을 분석해 **원자적 키워드·인물 노드 4~8개**로 분해한다.
- 주요 인물(발표자·출연자·저자·경영진·전문가 등)이 등장하면 반드시 \`인물/<이름>.md\` (\`type: entity\`) 노드를 만들고, 관련 주제·기업·개념 페이지와 \`[[카테고리/슬러그]]\` 및 \`related:\`로 양방향 연결한다.
- 문서 파일명(\`*.pdf\` 등)이나 유튜브 영상 제목 자체는 절대 키워드 노드(\`entity\`/\`concept\`/\`topic\`)로 만들지 말고, 전체 요약 허브 페이지 1개만 \`type: source\`로 작성한다.
- 각 키워드 페이지의 title은 12자 이내 간결한 고유 명사 키워드로 작성한다 ("새 지식", "OO 정리" 같은 일반 제목 금지).`;

  const user = `오늘 날짜: ${today}
[기존 위키 페이지 경로] ${existingPaths || '(없음)'}
${titleHint && titleHint !== '새 지식' ? `[제목 힌트] ${titleHint}\n` : ''}${ytUrl ? `[유튜브 영상 URL] ${ytUrl}\n첨부된 유튜브 영상의 실제 내용을 분석해 주세요.\n` : ''}[입력 자료]
${content.slice(0, 20000)}

반드시 아래 블록 형식으로만 여러 파일을 출력하세요 (코드펜스 금지):
<<<FILE path="카테고리/슬러그.md">>>
---
title: "12자 이내 키워드"
type: entity | concept | topic | howto | source
tags: [태그1, 태그2]
related: [카테고리/다른노드]
created: ${today}
updated: ${today}
summary: "핵심 1줄 요약"
---

# 제목
(핵심 팩트 6~14줄, 본문 및 ## 관련 페이지에 [[카테고리/슬러그]] 위키링크 최소 2개 포함)
<<<END>>>

마지막에 한 줄 요약:
<<<LOG>>>이번에 정리한 핵심 요약 1줄<<<END>>>`;

  const out = await callCloudLlm(settings, system, user, {
    youtubeUrl: ytUrl ?? undefined,
    maxOutputTokens: 8192,
  });

  const fileRe = /<<<FILE\s+path="([^"]+)">>>\s*([\s\S]*?)<<<END>>>/g;
  const written: IngestedPage[] = [];
  let m: RegExpExecArray | null;
  while ((m = fileRe.exec(out)) !== null) {
    const rawPath = m[1].trim();
    const cleanPath = mikiCore.sanitizePath(rawPath.endsWith('.md') ? rawPath : `${rawPath}.md`);
    if (!cleanPath || cleanPath.startsWith('raw/') || ['index.md', 'log.md', 'SCHEMA.md', 'purpose.md'].includes(cleanPath)) continue;
    const rawMd = m[2].replace(/^```(?:markdown|md)?\n?/i, '').replace(/\n?```$/, '').trim() + '\n';
    const parsed = mikiCore.parsePage(cleanPath, rawMd);
    const title = parsed.frontmatter.title || cleanPath.split('/').pop()?.replace(/\.md$/, '') || cleanPath;
    written.push({ path: cleanPath, raw: rawMd, title });
  }

  // Fallback if model returned a single markdown page without <<<FILE>>> delimiters
  if (written.length === 0) {
    const cleanMd = out.replace(/^```(?:markdown|md)?\n?/i, '').replace(/\n?```$/, '').trim() + '\n';
    const parsed = mikiCore.parsePage('개념/tmp.md', cleanMd);
    const title = parsed.frontmatter.title || (titleHint !== '새 지식' ? titleHint : '') || '메모';
    const slug = mikiCore.slugify(title);
    const path = mikiCore.sanitizePath(`개념/${slug}.md`) || `개념/page-${Date.now()}.md`;
    written.push({ path, raw: cleanMd, title });
  }

  const logMatch = out.match(/<<<LOG>>>([\s\S]*?)<<<END>>>/);
  const logSummary = logMatch?.[1]?.trim() || `${written[0]?.title || '새 자료'} 외 ${written.length}개 노드 정리`;
  return { pages: written, logSummary };
}
