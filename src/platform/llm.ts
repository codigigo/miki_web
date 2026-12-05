import { mikiCore, RawPageInput, WikiPage } from '../core/mikiCore';
import { WebSettings } from './storage';

async function callCloudLlm(settings: WebSettings, system: string, userPrompt: string): Promise<string> {
  const provider = settings.provider;
  const key = (settings.apiKeys[provider] || '').trim();
  if (!key) throw new Error(`${provider} API 키가 설정되지 않았습니다. 설정에서 키를 입력해 주세요.`);

  const models = mikiCore.modelCandidates(provider);
  const model = models[0] || (provider === 'GEMINI' ? 'gemini-2.5-flash' : provider === 'OPENAI' ? 'gpt-4o-mini' : 'grok-3-mini');

  if (provider === 'GEMINI') {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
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
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim() || '';
  }

  const endpoint = provider === 'OPENAI' ? 'https://api.openai.com/v1/chat/completions' : 'https://api.x.ai/v1/chat/completions';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`${provider} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content?.trim() || '';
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
  const system = `너는 개인 지식 위키 사서다. ${settings.wikiLanguage}로 깔끔한 마크다운 위키 페이지 1개를 작성한다. frontmatter(title, type: concept, tags, created: ${today}, updated: ${today}, summary)를 반드시 포함하고 관련 기존 페이지가 있으면 [[경로]] 위키링크로 연결하라. 코드펜스 없이 마크다운만 출력한다.`;
  const user = `[기존 페이지 경로] ${existingTitles || '(없음)'}\n\n[제목 힌트] ${titleHint}\n[새 자료]\n${content.slice(0, 15000)}`;
  const md = await callCloudLlm(settings, system, user);
  const cleanMd = md.replace(/^```(?:markdown|md)?\n?/i, '').replace(/\n?```$/, '').trim() + '\n';
  const parsed = mikiCore.parsePage('개념/tmp.md', cleanMd);
  const title = parsed.frontmatter.title || titleHint || '새 메모';
  const slug = mikiCore.slugify(title);
  const path = mikiCore.sanitizePath(`개념/${slug}.md`) || `개념/page-${Date.now()}.md`;
  return { path, raw: cleanMd, title };
}
