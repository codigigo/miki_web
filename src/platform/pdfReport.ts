import { DashboardStats, GraphBundle, RawPageInput, WikiPage } from '../core/mikiCore';
import { WebSettings, Workspace } from './storage';
import { askWiki } from './llm';

const PALETTE = ['#0284C7', '#059669', '#D97706', '#E11D48', '#4F46E5', '#0D9488', '#EA580C', '#7C3AED'];

interface Synthesis {
  executiveSummary: string;
  strengths: string[];
  weaknesses: string[];
  recommendations: string[];
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function parseLogHistory(pages: RawPageInput[]): Array<{ time: string; desc: string }> {
  const log = pages.find((p) => p.path === 'log.md')?.raw || '';
  const out: Array<{ time: string; desc: string }> = [];
  const re = /^##\s+\[([^\]]+)\]\s*(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(log)) !== null) {
    out.push({ time: m[1].trim(), desc: m[2].trim() });
  }
  return out.reverse().slice(0, 14);
}

function buildFallback(ws: Workspace, stats: DashboardStats, bundle: GraphBundle, pages: RawPageInput[]): Synthesis {
  const topCat = stats.breakdown[0];
  const nodes = bundle.graph.nodes;
  const topHub = [...nodes].sort((a, b) => b.degree - a.degree)[0];
  const orphans = nodes.filter((n) => n.degree === 0);
  const overview = (pages.find((p) => p.path === 'overview.md')?.raw || '')
    .replace(/^---[\s\S]*?---\s*/, '')
    .replace(/[#*`>\[\]]/g, '')
    .trim()
    .slice(0, 240);

  return {
    executiveSummary:
      overview ||
      `「${ws.name}」 워크스페이스에는 총 ${stats.pageCount}개의 지식 페이지와 ${stats.linkCount}개의 지식 연결이 축적되어 있습니다.`,
    strengths: [
      topCat ? `「${topCat.label}」 분야에 ${topCat.count}개 문서가 집중되어 핵심 지식 베이스를 형성하고 있습니다.` : '개인 지식 위키 구조가 준비되어 있습니다.',
      topHub && topHub.degree > 0 ? `「${topHub.title}」 노드가 ${topHub.degree}개 페이지와 연결되어 핵심 허브 역할을 합니다.` : '지식 그래프 시각화가 활성화되어 있습니다.',
      `총 ${stats.linkCount}개의 지식 연결과 ${stats.sourceCount}개의 원본 출처가 체계적으로 관리됩니다.`,
    ],
    weaknesses: [
      orphans.length > 0 ? `연결되지 않은 고립 노드가 ${orphans.length}개(${orphans.slice(0, 3).map((n) => n.title).join(', ')}) 있습니다.` : '고립 노드가 적어 그래프 연결성이 양호합니다.',
      stats.breakdown.length <= 2 ? `카테고리가 ${stats.breakdown.length}개로 집중되어 있어 다양한 관점 확장이 필요합니다.` : '주기적인 최신 자료 보강으로 최신성을 유지하세요.',
      stats.sourceCount < 3 ? '원본 출처(PDF·유튜브·웹)를 더 추가하면 근거 신뢰도가 높아집니다.' : '인물·주제 간 교차 링크를 확장하면 인사이트 밀도가 높아집니다.',
    ],
    recommendations: [
      orphans.length > 0 ? `고립 노드(${orphans[0].title})에 관련 키워드 링크를 추가하세요.` : '핵심 허브 주제의 최신 리포트를 추가해 시계열 변화를 추적하세요.',
      '주요 인물과 핵심 키워드 간의 양방향 위키링크를 강화하세요.',
      'MIKI AI에서 도출된 인사이트를 위키 페이지로 저장해 2차 지식으로 축적하세요.',
    ],
  };
}

async function synthesize(
  settings: WebSettings,
  ws: Workspace,
  stats: DashboardStats,
  bundle: GraphBundle,
  pages: RawPageInput[]
): Promise<Synthesis> {
  const fallback = buildFallback(ws, stats, bundle, pages);
  const hasKey = Boolean((settings.apiKeys[settings.provider] || '').trim());
  if (!hasKey || pages.length === 0) return fallback;
  try {
    const prompt = `워크스페이스 "${ws.name}" (페이지 ${stats.pageCount}개, 연결 ${stats.linkCount}개, 원본 ${stats.sourceCount}개, 카테고리: ${stats.breakdown.map((b) => `${b.label}(${b.count})`).join(', ')})를 분석해 반드시 아래 순수 JSON 객체만 출력해줘(코드펜스 금지):\n{"executiveSummary":"3~4문장 종합 요약","strengths":["장점1","장점2","장점3"],"weaknesses":["단점/보완점1","단점/보완점2","단점/보완점3"],"recommendations":["추천1","추천2","추천3"]}`;
    const res = await askWiki(settings, pages, prompt);
    const start = res.answer.indexOf('{');
    const end = res.answer.lastIndexOf('}');
    if (start < 0 || end <= start) return fallback;
    const o = JSON.parse(res.answer.slice(start, end + 1)) as Partial<Synthesis>;
    return {
      executiveSummary: o.executiveSummary?.trim() || fallback.executiveSummary,
      strengths: Array.isArray(o.strengths) && o.strengths.length ? o.strengths.slice(0, 4) : fallback.strengths,
      weaknesses: Array.isArray(o.weaknesses) && o.weaknesses.length ? o.weaknesses.slice(0, 4) : fallback.weaknesses,
      recommendations: Array.isArray(o.recommendations) && o.recommendations.length ? o.recommendations.slice(0, 3) : fallback.recommendations,
    };
  } catch {
    return fallback;
  }
}

function buildGraphSvg(bundle: GraphBundle): string {
  const allNodes = bundle.graph.nodes;
  const hasKw = allNodes.some((n) => n.type.toLowerCase() !== 'source');
  const keepIdx = allNodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => !hasKw || n.type.toLowerCase() !== 'source');
  const keepSet = new Set(keepIdx.map((x) => x.i));
  const cats = Array.from(new Set(keepIdx.map((x) => x.n.category)));
  const colorOf = (c: string) => PALETTE[Math.max(0, cats.indexOf(c)) % PALETTE.length];

  const W = 720;
  const H = 360;
  const cx = W / 2;
  const cy = H / 2 - 8;
  const rx = W * 0.40;
  const ry = H * 0.37;
  const maxDeg = Math.max(1, ...keepIdx.map((x) => x.n.degree));

  const edgeLines = bundle.graph.edges
    .filter((e) => keepSet.has(e.a) && keepSet.has(e.b))
    .map((e) => {
      const ax = cx + (bundle.positions[2 * e.a] || 0) * rx;
      const ay = cy + (bundle.positions[2 * e.a + 1] || 0) * ry;
      const bx = cx + (bundle.positions[2 * e.b] || 0) * rx;
      const by = cy + (bundle.positions[2 * e.b + 1] || 0) * ry;
      return `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="rgba(148,163,184,0.42)" stroke-width="1.1"/>`;
    })
    .join('');

  const nodeCircles = keepIdx
    .map(({ n, i }) => {
      const nx = cx + (bundle.positions[2 * i] || 0) * rx;
      const ny = cy + (bundle.positions[2 * i + 1] || 0) * ry;
      const r = 6 + 9 * Math.sqrt(n.degree / maxDeg);
      const col = colorOf(n.category);
      const lbl = keepIdx.length <= 36 || n.degree >= 2
        ? `<text x="${nx.toFixed(1)}" y="${(ny + r + 12).toFixed(1)}" text-anchor="middle" fill="#E2E8F0" font-size="10" font-weight="600">${escHtml((n.label || n.title).slice(0, 12))}</text>`
        : '';
      return `<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="${(r * 1.75).toFixed(1)}" fill="${col}" fill-opacity="0.22"/><circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="${r.toFixed(1)}" fill="${col}" stroke="rgba(255,255,255,0.55)" stroke-width="1"/>${lbl}`;
    })
    .join('');

  const legend = cats
    .slice(0, 7)
    .map((c, idx) => `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px;font-size:11px;color:#CBD5E1"><span style="width:8px;height:8px;border-radius:50%;background:${PALETTE[idx % PALETTE.length]};display:inline-block"></span>${escHtml(c)}</span>`)
    .join('');

  return `<div style="background:#0B1220;border-radius:12px;padding:12px;border:1px solid #1E293B">
    <svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${edgeLines}${nodeCircles}</svg>
    <div style="margin-top:6px;padding-left:6px">${legend}</div>
  </div>`;
}

export async function exportWorkspacePdfReport(
  ws: Workspace,
  stats: DashboardStats,
  bundle: GraphBundle,
  pages: RawPageInput[],
  parsedPages: WikiPage[],
  settings: WebSettings
): Promise<void> {
  const syn = await synthesize(settings, ws, stats, bundle, pages);
  const history = parseLogHistory(pages);
  const nowStr = new Date().toLocaleString('ko-KR');

  const totalCat = Math.max(1, stats.breakdown.reduce((a, b) => a + b.count, 0));
  const maxCat = Math.max(1, ...stats.breakdown.map((b) => b.count));
  const catBars = stats.breakdown
    .slice(0, 6)
    .map((b, i) => {
      const pct = Math.round((b.count / totalCat) * 100);
      const w = Math.max(6, Math.round((b.count / maxCat) * 100));
      const col = PALETTE[i % PALETTE.length];
      return `<div style="margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
          <strong>${escHtml(b.label)}</strong><span style="color:#64748B">${b.count}개 (${pct}%)</span>
        </div>
        <div style="height:8px;background:#E2E8F0;border-radius:6px;overflow:hidden">
          <div style="width:${w}%;height:100%;background:${col};border-radius:6px"></div>
        </div>
      </div>`;
    })
    .join('');

  const spark = stats.sparkline.length ? stats.sparkline : new Array(14).fill(0);
  const maxSp = Math.max(1, ...spark);
  const sparkBars = spark
    .map((v) => {
      const h = v === 0 ? 4 : Math.max(10, Math.round((v / maxSp) * 100));
      return `<div style="flex:1;display:flex;align-items:flex-end;height:120px">
        <div style="width:100%;height:${h}%;background:${v > 0 ? '#0284C7' : '#CBD5E1'};border-radius:4px 4px 0 0"></div>
      </div>`;
    })
    .join('');

  const pageMap = new Map(parsedPages.map((p) => [p.path, p]));
  const topRows = [...bundle.graph.nodes]
    .filter((n) => n.type.toLowerCase() !== 'source')
    .sort((a, b) => b.degree - a.degree)
    .slice(0, 10)
    .map((n) => {
      const sum = (n.summary || pageMap.get(n.path)?.body.replace(/\n/g, ' ') || '').slice(0, 52);
      return `<tr>
        <td style="color:#0284C7;font-weight:700">${escHtml(n.category)}</td>
        <td style="font-weight:700">${escHtml(n.title)}</td>
        <td style="color:#059669;font-weight:700;text-align:center">${n.degree}</td>
        <td style="color:#475569">${escHtml(sum)}</td>
      </tr>`;
    })
    .join('');

  const histRows = history
    .map(
      (h) => `<div style="display:flex;gap:12px;padding:6px 0;border-bottom:1px solid #F1F5F9;font-size:12px">
        <span style="color:#0284C7;font-weight:700;min-width:120px">● ${escHtml(h.time)}</span>
        <span style="color:#1E293B">${escHtml(h.desc)}</span>
      </div>`
    )
    .join('');

  const detailPages = parsedPages
    .filter((p) => !p.path.startsWith('raw/') && !['index.md', 'log.md', 'SCHEMA.md', 'purpose.md', 'overview.md'].includes(p.path))
    .filter((p) => (p.frontmatter.type || '').toLowerCase() !== 'source')
    .sort((a, b) => a.path.localeCompare(b.path));

  const detailCards = detailPages
    .map((p, idx) => {
      const cat = p.path.includes('/') ? p.path.split('/')[0] : '기타';
      const title = p.frontmatter.title || p.path.split('/').pop()?.replace(/\.md$/, '') || p.path;
      const tags = p.frontmatter.tags || '';
      const cleanBody = p.body
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, (_, target: string) => target.split('/').pop() || target)
        .trim();
      const bodyHtml = cleanBody
        .split('\n')
        .map((line) => {
          if (line.startsWith('## ')) return `<div style="font-weight:700;color:#0F172A;margin:8px 0 3px">${escHtml(line.slice(3))}</div>`;
          if (line.startsWith('# ')) return '';
          if (line.startsWith('- ')) return `<div style="padding-left:10px">• ${escHtml(line.slice(2))}</div>`;
          if (!line.trim()) return '<div style="height:4px"></div>';
          return `<div>${escHtml(line)}</div>`;
        })
        .join('');
      const col = PALETTE[idx % PALETTE.length];
      return `<div class="card" style="border-left:4px solid ${col};margin-bottom:12px;break-inside:avoid">
        <div style="display:flex;align-items:baseline;gap:8px;margin-bottom:4px">
          <span style="font-size:11px;font-weight:700;color:${col}">[${escHtml(cat)}]</span>
          <strong style="font-size:14px;color:#0F172A">${escHtml(title)}</strong>
          ${tags ? `<span style="font-size:11px;color:#64748B;margin-left:auto">${escHtml(tags)}</span>` : ''}
        </div>
        <div style="font-size:12px;line-height:1.65;color:#334155">${bodyHtml || escHtml(p.frontmatter.summary || '(본문 없음)')}</div>
      </div>`;
    })
    .join('');

  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"/>
<title>MIKI_${escHtml(ws.name)}_Report</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { font-family: 'Pretendard','Apple SD Gothic Neo','Malgun Gothic',sans-serif; margin: 0; color: #0F172A; background: #F8FAFC; }
  .hero { background: linear-gradient(135deg,#0B162C,#1D4ED8); color: #fff; padding: 26px 28px; border-radius: 14px; margin-bottom: 18px; }
  .kpis { display: grid; grid-template-columns: repeat(4,1fr); gap: 10px; margin-bottom: 18px; }
  .card { background: #fff; border: 1px solid #E2E8F0; border-radius: 12px; padding: 14px 16px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 18px; }
  h2 { font-size: 14px; margin: 16px 0 8px; color: #0F172A; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { text-align: left; background: #F1F5F9; padding: 8px; color: #475569; }
  td { padding: 8px; border-top: 1px solid #E2E8F0; }
  .pb { page-break-before: always; }
</style></head><body>
  <div class="hero">
    <div style="font-size:11px;letter-spacing:1px;color:#93C5FD;font-weight:700">MIKI KNOWLEDGE INTELLIGENCE REPORT</div>
    <div style="font-size:28px;font-weight:800;margin:6px 0">${escHtml(ws.icon)} ${escHtml(ws.name)}</div>
    <div style="font-size:12.5px;color:#DBEAFE">워크스페이스 종합 분석 · 지식 그래프 · 장단점 · 히스토리 리포트 · ${escHtml(nowStr)}</div>
  </div>

  <div class="kpis">
    <div class="card"><div style="font-size:11px;color:#64748B;font-weight:700">지식 페이지</div><div style="font-size:24px;font-weight:800;color:#0284C7">${stats.pageCount}</div></div>
    <div class="card"><div style="font-size:11px;color:#64748B;font-weight:700">지식 연결</div><div style="font-size:24px;font-weight:800;color:#059669">${stats.linkCount}</div></div>
    <div class="card"><div style="font-size:11px;color:#64748B;font-weight:700">원본 소스</div><div style="font-size:24px;font-weight:800;color:#D97706">${stats.sourceCount}</div></div>
    <div class="card"><div style="font-size:11px;color:#64748B;font-weight:700">이번 주 추가</div><div style="font-size:24px;font-weight:800;color:#4F46E5">+${stats.weekPages}</div></div>
  </div>

  <h2>01. 워크스페이스 종합 요약</h2>
  <div class="card" style="background:#EFF6FF;border-color:#BFDBFE;font-size:13px;line-height:1.7;margin-bottom:16px">${escHtml(syn.executiveSummary)}</div>

  <div class="grid2">
    <div class="card"><h2 style="margin-top:0">02. 카테고리별 지식 분포</h2>${catBars || '<div style="color:#94A3B8">데이터 없음</div>'}</div>
    <div class="card"><h2 style="margin-top:0">03. 최근 14일 활동 추이</h2><div style="display:flex;gap:5px;padding-top:10px">${sparkBars}</div><div style="display:flex;justify-content:space-between;font-size:11px;color:#64748B;margin-top:8px"><span>14일 전</span><strong style="color:#0284C7">오늘 (+${stats.weekPages})</strong></div></div>
  </div>

  <div class="pb"></div>
  <h2>04. 지식 그래프 시각화 (${bundle.graph.nodes.length}개 노드 · ${bundle.graph.edges.length}개 연결)</h2>
  ${buildGraphSvg(bundle)}

  <h2>05. 워크스페이스 장점 · 단점 분석</h2>
  <div class="grid2">
    <div class="card" style="background:#ECFDF5;border-color:#A7F3D0">
      <strong style="color:#047857;font-size:13px">장점 · 강점 (Strengths)</strong>
      <ul style="padding-left:18px;font-size:12.5px;line-height:1.7;color:#064E3B">${syn.strengths.map((s) => `<li>${escHtml(s)}</li>`).join('')}</ul>
    </div>
    <div class="card" style="background:#FFF7ED;border-color:#FED7AA">
      <strong style="color:#C2410C;font-size:13px">단점 · 보완점 (Weaknesses)</strong>
      <ul style="padding-left:18px;font-size:12.5px;line-height:1.7;color:#7C2D12">${syn.weaknesses.map((w) => `<li>${escHtml(w)}</li>`).join('')}</ul>
    </div>
  </div>

  <div class="card" style="background:#EFF6FF;border-color:#93C5FD;margin-bottom:18px">
    <strong style="color:#1D4ED8;font-size:13px">다음 지식 확장 추천 (Next Actions)</strong>
    <ol style="padding-left:18px;font-size:12.5px;line-height:1.7;color:#1E3A8A;margin-bottom:0">${syn.recommendations.map((r) => `<li>${escHtml(r)}</li>`).join('')}</ol>
  </div>

  <div class="pb"></div>
  <h2>06. 핵심 지식 허브 인덱스</h2>
  <div class="card" style="padding:0;overflow:hidden;margin-bottom:18px">
    <table><thead><tr><th>카테고리</th><th>제목</th><th style="text-align:center">연결</th><th>핵심 요약</th></tr></thead><tbody>${topRows || '<tr><td colspan="4" style="color:#94A3B8">페이지 없음</td></tr>'}</tbody></table>
  </div>

  <h2>07. 워크스페이스 히스토리 타임라인</h2>
  <div class="card">${histRows || '<div style="color:#94A3B8;font-size:12px">기록된 히스토리가 없습니다.</div>'}</div>

  <div class="pb"></div>
  <h2>08. 워크스페이스 전체 지식 상세 내용 (${detailPages.length}개 페이지)</h2>
  ${detailCards || '<div class="card" style="color:#94A3B8;font-size:12px">저장된 지식 페이지가 없습니다.</div>'}

  <script>window.onload = () => setTimeout(() => window.print(), 300);</script>
</body></html>`;

  const w = window.open('', '_blank', 'width=900,height=1100');
  if (!w) {
    alert('팝업이 차단되었습니다. 브라우저에서 팝업을 허용한 뒤 다시 시도해 주세요.');
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
}
