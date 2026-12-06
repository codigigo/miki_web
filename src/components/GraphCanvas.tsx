import React, { useEffect, useRef, useState } from 'react';
import { GraphBundle } from '../core/mikiCore';

const PALETTE = ['#A78BFA', '#34D399', '#FBBF24', '#60A5FA', '#F472B6', '#2DD4BF', '#FB923C'];

interface Props {
  bundle: GraphBundle;
  onOpenPage: (path: string) => void;
  onDeleteNode?: (path: string) => void;
}

export const GraphCanvas: React.FC<Props> = ({ bundle, onOpenPage, onDeleteNode }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [catFilter, setCatFilter] = useState<string | null>(null);
  const [showSources, setShowSources] = useState(false);
  const camRef = useRef({ scale: 1, ox: 0, oy: 0, dragging: false, lastX: 0, lastY: 0 });

  const { nodes, edges } = bundle.graph;
  const hasKeywords = nodes.some((n) => n.type.toLowerCase() !== 'source');
  const isNodeVisible = (n: (typeof nodes)[number]) => {
    if (!showSources && hasKeywords && n.type.toLowerCase() === 'source') return false;
    if (catFilter && n.category !== catFilter) return false;
    return true;
  };
  const visibleNodes = nodes.filter((n) => showSources || !hasKeywords || n.type.toLowerCase() !== 'source');
  const cats = Array.from(new Set(visibleNodes.map((n) => n.category)));
  const colorOf = (cat: string) => PALETTE[Math.max(0, cats.indexOf(cat)) % PALETTE.length];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let phase = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      canvas.width = parent.clientWidth * devicePixelRatio;
      canvas.height = parent.clientHeight * devicePixelRatio;
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = () => {
      phase += 0.015;
      const dpr = devicePixelRatio;
      const w = canvas.width;
      const h = canvas.height;
      const cam = camRef.current;
      ctx.clearRect(0, 0, w, h);

      // Parallax dot grid
      const step = 30 * dpr;
      const px = (((cam.ox * 0.25) % step) + step) % step;
      const py = (((cam.oy * 0.25) % step) + step) % step;
      ctx.fillStyle = 'rgba(130,136,180,0.16)';
      for (let gx = px; gx < w; gx += step) {
        for (let gy = py; gy < h; gy += step) {
          ctx.beginPath();
          ctx.arc(gx, gy, 1.15 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (nodes.length === 0) {
        raf = requestAnimationFrame(draw);
        return;
      }

      const rx = Math.min(w, h) * 0.38 * cam.scale;
      const ry = Math.min(w, h) * 0.38 * cam.scale;
      const pos = nodes.map((_, i) => {
        const bx = w / 2 + cam.ox + (bundle.positions[2 * i] || 0) * rx;
        const by = h / 2 + cam.oy + (bundle.positions[2 * i + 1] || 0) * ry;
        const drift = selected === i ? 0 : 2.2 * dpr;
        return {
          x: bx + Math.sin(phase + i * 1.73) * drift,
          y: by + Math.cos(phase * 0.85 + i * 2.31) * drift,
        };
      });

      const directSet = new Set<number>();
      if (selected !== null) {
        edges.forEach((e) => {
          if (e.a === selected) directSet.add(e.b);
          if (e.b === selected) directSet.add(e.a);
        });
      }

      // Organic curved gradient edges
      edges.forEach((e, idx) => {
        const na = nodes[e.a];
        const nb = nodes[e.b];
        if (!isNodeVisible(na) || !isNodeVisible(nb)) return;
        const pa = pos[e.a];
        const pb = pos[e.b];
        const mx = (pa.x + pb.x) / 2;
        const my = (pa.y + pb.y) / 2;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const dist = Math.hypot(dx, dy) || 1;
        const bend = Math.min(44 * dpr, dist * 0.14) * (idx % 2 === 0 ? 1 : -1);
        const cx = mx - (dy / dist) * bend;
        const cy = my + (dx / dist) * bend;

        const isDirect = selected !== null && (e.a === selected || e.b === selected);
        const grad = ctx.createLinearGradient(pa.x, pa.y, pb.x, pb.y);
        grad.addColorStop(0, colorOf(na.category));
        grad.addColorStop(1, colorOf(nb.category));

        ctx.save();
        ctx.globalAlpha = selected === null ? 0.42 : isDirect ? 0.92 : 0.12;
        ctx.strokeStyle = grad;
        ctx.lineWidth = (isDirect ? 2.6 : 1.2) * dpr;
        if (e.kind === 'RELATED') ctx.setLineDash([8 * dpr, 6 * dpr]);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.quadraticCurveTo(cx, cy, pb.x, pb.y);
        ctx.stroke();

        if (isDirect) {
          const t = (phase * 0.42 + idx * 0.19) % 1;
          const u = 1 - t;
          const ox = u * u * pa.x + 2 * u * t * cx + t * t * pb.x;
          const oy = u * u * pa.y + 2 * u * t * cy + t * t * pb.y;
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(ox, oy, 2.5 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      });

      // 3D Spherical Nodes
      const maxDeg = Math.max(1, ...nodes.map((n) => n.degree));
      nodes.forEach((n, i) => {
        if (!isNodeVisible(n)) return;
        const p = pos[i];
        const baseR = (10 + 12 * Math.sqrt(n.degree / maxDeg)) * dpr * Math.min(1.3, Math.max(0.75, Math.sqrt(cam.scale)));
        const r = selected === i ? baseR * 1.18 : baseR;
        const col = colorOf(n.category);
        const active = selected === null || selected === i || directSet.has(i);

        ctx.save();
        ctx.globalAlpha = active ? 1 : 0.2;

        if (active) {
          const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 2.4);
          glow.addColorStop(0, col + '66');
          glow.addColorStop(1, 'transparent');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 2.4, 0, Math.PI * 2);
          ctx.fill();
        }

        const sg = ctx.createRadialGradient(p.x - r * 0.32, p.y - r * 0.32, r * 0.08, p.x, p.y, r * 1.35);
        sg.addColorStop(0, '#FFFFFFCC');
        sg.addColorStop(0.42, col);
        sg.addColorStop(1, '#090A0F');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1 * dpr;
        ctx.stroke();

        ctx.fillStyle = '#F1F1F8';
        ctx.font = `600 ${12 * dpr}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(n.label || n.title, p.x, p.y + r + 15 * dpr);
        ctx.restore();
      });

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, [bundle, selected, catFilter, showSources]);

  const hitTest = (clientX: number, clientY: number): number | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = (clientX - rect.left) * devicePixelRatio;
    const y = (clientY - rect.top) * devicePixelRatio;
    const cam = camRef.current;
    const rx = Math.min(canvas.width, canvas.height) * 0.38 * cam.scale;
    const ry = rx;
    for (let i = 0; i < nodes.length; i++) {
      if (!isNodeVisible(nodes[i])) continue;
      const nx = canvas.width / 2 + cam.ox + (bundle.positions[2 * i] || 0) * rx;
      const ny = canvas.height / 2 + cam.oy + (bundle.positions[2 * i + 1] || 0) * ry;
      if (Math.hypot(nx - x, ny - y) < 26 * devicePixelRatio) return i;
    }
    return null;
  };

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab' }}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.12 : 0.89;
          camRef.current.scale = Math.min(4, Math.max(0.45, camRef.current.scale * factor));
        }}
        onMouseDown={(e) => {
          camRef.current.dragging = true;
          camRef.current.lastX = e.clientX;
          camRef.current.lastY = e.clientY;
        }}
        onMouseMove={(e) => {
          if (!camRef.current.dragging) return;
          camRef.current.ox += (e.clientX - camRef.current.lastX) * devicePixelRatio;
          camRef.current.oy += (e.clientY - camRef.current.lastY) * devicePixelRatio;
          camRef.current.lastX = e.clientX;
          camRef.current.lastY = e.clientY;
        }}
        onMouseUp={() => {
          camRef.current.dragging = false;
        }}
        onClick={(e) => setSelected(hitTest(e.clientX, e.clientY))}
        onDoubleClick={(e) => {
          const hit = hitTest(e.clientX, e.clientY);
          if (hit !== null) onOpenPage(nodes[hit].path);
        }}
      />

      <div style={{ position: 'absolute', top: 16, left: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="pill-btn" style={{ borderColor: catFilter === null ? 'var(--primary)' : undefined }} onClick={() => setCatFilter(null)}>
          전체 ({visibleNodes.length})
        </button>
        {nodes.some((n) => n.type.toLowerCase() === 'source') && (
          <button
            className="pill-btn"
            style={{ borderColor: showSources ? 'var(--primary)' : undefined }}
            onClick={() => setShowSources((v) => !v)}
          >
            자료 요약 포함
          </button>
        )}
        {cats.map((c) => (
          <button
            key={c}
            className="pill-btn"
            style={{ borderColor: catFilter === c ? colorOf(c) : undefined }}
            onClick={() => setCatFilter(catFilter === c ? null : c)}
          >
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: colorOf(c) }} />
            {c}
          </button>
        ))}
      </div>

      {selected !== null && nodes[selected] && (
        <div
          className="card"
          style={{ position: 'absolute', bottom: 20, left: '50%', transform: 'translateX(-50%)', width: 420, maxWidth: '92%', display: 'flex', alignItems: 'center', gap: 12 }}
        >
          <span style={{ width: 12, height: 12, borderRadius: '50%', background: colorOf(nodes[selected].category), flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 14.5 }}>{nodes[selected].title}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {nodes[selected].category} · 연결 {nodes[selected].degree}개
            </div>
          </div>
          <button className="btn-primary" onClick={() => onOpenPage(nodes[selected].path)}>페이지 열기</button>
          {onDeleteNode && (
            <button
              className="btn-ghost"
              style={{ color: '#fb7185', borderColor: 'rgba(251,113,133,0.4)' }}
              onClick={() => {
                const target = nodes[selected];
                setSelected(null);
                onDeleteNode(target.path);
              }}
            >
              삭제
            </button>
          )}
        </div>
      )}
    </div>
  );
};
