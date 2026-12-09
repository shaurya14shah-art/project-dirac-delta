import ForceGraph from 'force-graph';
import { eventBus } from '../utils/EventBus.js';

/**
 * ContextGraphUI — `/mem`.
 *
 * An Obsidian-style view of what Epsilon is holding and what it has touched:
 * the live session, every turn, and every file, command, URL, and app that
 * passed through a tool call.
 *
 * The whole view is built from `epsilon:contextGraph`, which the main process
 * assembles from events it was already emitting. Opening this costs one IPC
 * round-trip and zero tokens — no model is asked to summarize anything.
 */

const PALETTE = {
  session: '#ff5edb',
  turn: '#7f8ea3',
  file: '#35e0ff',
  dir: '#3d5a73',
  command: '#ffd166',
  url: '#06d6a0',
  app: '#a78bfa',
  query: '#f4a261',
  tool: '#5f6b7a',
};

/** Files written or edited read differently from files merely read. */
const MUTATED = new Set(['write', 'edit', 'download']);

const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
};

const fmtAgo = (t) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

export class ContextGraphUI {
  constructor() {
    this.popup = document.getElementById('memory-core-popup');
    this.root = document.getElementById('memory-graph-container');
    this.graph = null;
    this.data = null;
    this.open = false;
    this.filter = '';
    this.selected = null;
    this.hovered = null;
    this.neighbours = new Set();
    this.refreshTimer = null;

    eventBus.on('ui:toggle_memory_core', () => this.toggle());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.open) this.hide();
    });
  }

  // --------------------------------------------------------------- lifecycle

  toggle() { return this.open ? this.hide() : this.show(); }

  async show() {
    if (!this.popup || !this.root) return;
    // `.overlay-screen` is opacity:0 / pointer-events:none until it also gets
    // `.visible` — setting display alone renders it invisible and unclickable.
    this.popup.style.display = 'flex';
    this.popup.classList.add('visible');
    this.open = true;
    if (!this.shell) this._buildShell();
    await this.refresh();
    // Cheap: one IPC read of an in-memory snapshot.
    this.refreshTimer = setInterval(() => this.refresh(), 4000);
  }

  hide() {
    if (!this.popup) return;
    this.popup.classList.remove('visible');
    this.popup.style.display = 'none';
    this.open = false;
    clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }

  async refresh() {
    if (!globalThis.epsilon?.contextGraph) {
      this._empty('The context graph needs the desktop shell.');
      return;
    }
    try {
      this.data = await globalThis.epsilon.contextGraph();
    } catch (e) {
      this._empty(`Could not read the context graph: ${e.message}`);
      return;
    }
    this._renderSidebar();
    this._renderGraph();
  }

  _empty(message) {
    if (this.canvas) this.canvas.innerHTML = `<div class="cg-empty">${message}</div>`;
  }

  // ------------------------------------------------------------------ shell

  _buildShell() {
    this.root.innerHTML = `
      <div class="cg">
        <aside class="cg-side">
          <div class="cg-block" id="cg-context"></div>
          <div class="cg-block cg-grow">
            <div class="cg-h">Files touched <span id="cg-filecount"></span></div>
            <input id="cg-search" class="cg-search" placeholder="Filter…" spellcheck="false" />
            <div class="cg-files" id="cg-files"></div>
          </div>
        </aside>
        <div class="cg-main">
          <div class="cg-canvas" id="cg-canvas"></div>
          <div class="cg-legend" id="cg-legend"></div>
          <div class="cg-detail" id="cg-detail" hidden></div>
        </div>
      </div>`;

    this.shell = true;
    this.canvas = this.root.querySelector('#cg-canvas');
    this.detail = this.root.querySelector('#cg-detail');

    this.root.querySelector('#cg-legend').innerHTML = Object.entries(PALETTE)
      .map(([k, c]) => `<span class="cg-key"><i style="background:${c}"></i>${k}</span>`).join('');

    document.getElementById('btn-close-memory')?.addEventListener('click', () => this.hide());
    document.getElementById('btn-mem-clear')?.addEventListener('click', async () => {
      await globalThis.epsilon?.clearContextGraph?.();
      this.selected = null;
      this.hovered = null;
      await this.refresh();
    });

    const search = this.root.querySelector('#cg-search');
    search.addEventListener('input', () => {
      this.filter = search.value.trim().toLowerCase();
      this._renderSidebar();
      this.graph?.nodeColor(this.graph.nodeColor());  // force a repaint
    });

    new ResizeObserver(() => {
      if (!this.graph || !this.canvas) return;
      this.graph.width(this.canvas.clientWidth).height(this.canvas.clientHeight);
    }).observe(this.canvas);
  }

  // ---------------------------------------------------------------- sidebar

  _renderSidebar() {
    const d = this.data;
    if (!d) return;

    const ctx = this.root.querySelector('#cg-context');
    const sessions = d.present || [];
    ctx.innerHTML = `
      <div class="cg-h">Present context</div>
      ${sessions.length ? sessions.map((s) => `
        <div class="cg-sess">
          <div class="cg-sess-id">${s.agentId}</div>
          <dl>
            <dt>model</dt><dd>${s.model || '—'}</dd>
            <dt>session</dt><dd class="mono">${(s.sessionId || '').slice(0, 8) || '—'}</dd>
            <dt>turns</dt><dd>${s.turns}</dd>
            <dt>tokens</dt><dd>${(s.tokens || 0).toLocaleString()}</dd>
            ${s.cacheRead ? `<dt>cached</dt><dd>${s.cacheRead.toLocaleString()}</dd>` : ''}
          </dl>
        </div>`).join('') : '<div class="cg-none">No active session.</div>'}
      <div class="cg-stats">
        ${d.counts.nodes} nodes · ${d.counts.edges} links · ${d.counts.turns} turns
      </div>`;

    const files = (d.files || []).filter((f) => !this.filter
      || f.display.toLowerCase().includes(this.filter));
    this.root.querySelector('#cg-filecount').textContent = `(${files.length})`;

    this.root.querySelector('#cg-files').innerHTML = files.length
      ? files.slice(0, 200).map((f) => {
        const mutated = (f.modes || []).some((m) => MUTATED.has(m));
        return `<button class="cg-file${mutated ? ' mut' : ''}" data-path="${encodeURIComponent(f.path)}">
            <span class="cg-file-name">${f.name}</span>
            <span class="cg-file-meta">${(f.modes || []).join('·')} · ${fmtAgo(f.lastAt)}</span>
            <span class="cg-file-path">${f.display}</span>
          </button>`;
      }).join('')
      : '<div class="cg-none">Nothing yet.</div>';

    for (const el of this.root.querySelectorAll('.cg-file')) {
      el.addEventListener('click', () => {
        const p = decodeURIComponent(el.dataset.path);
        const node = this.data.nodes.find((n) => n.fullPath === p && n.type === 'file');
        if (node) this._select(node, true);
      });
    }
  }

  // ------------------------------------------------------------------ graph

  _renderGraph() {
    const d = this.data;
    if (!d || !this.canvas) return;

    // force-graph mutates the objects it is given; hand it copies so a refresh
    // does not fight the running simulation over x/y.
    const byId = new Map();
    const nodes = d.nodes.map((n) => {
      const prev = this.graph?.graphData().nodes.find((p) => p.id === n.id);
      const node = { ...n, x: prev?.x, y: prev?.y, vx: prev?.vx, vy: prev?.vy };
      byId.set(n.id, node);
      return node;
    });
    const links = d.links.filter((l) => byId.has(l.source) && byId.has(l.target))
      .map((l) => ({ ...l }));

    this.adjacency = new Map();
    for (const l of links) {
      const s = typeof l.source === 'object' ? l.source.id : l.source;
      const t = typeof l.target === 'object' ? l.target.id : l.target;
      if (!this.adjacency.has(s)) this.adjacency.set(s, new Set());
      if (!this.adjacency.has(t)) this.adjacency.set(t, new Set());
      this.adjacency.get(s).add(t);
      this.adjacency.get(t).add(s);
    }

    if (!this.graph) {
      this.graph = ForceGraph()(this.canvas)
        .backgroundColor('#0b0e14')
        .nodeId('id')
        .nodeRelSize(4)
        .cooldownTicks(120)
        .d3AlphaDecay(0.03)
        .d3VelocityDecay(0.35)
        .linkColor((l) => this._linkColor(l))
        .linkWidth((l) => (this._isActiveLink(l) ? 1.6 : 0.5))
        .onNodeHover((n) => { this.hovered = n; this._recomputeNeighbours(); })
        .onNodeClick((n) => this._select(n))
        .onBackgroundClick(() => this._select(null))
        .nodeCanvasObject((n, ctx, scale) => this._paintNode(n, ctx, scale))
        .nodePointerAreaPaint((n, color, ctx) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(n.x, n.y, this._radius(n) + 3, 0, 2 * Math.PI);
          ctx.fill();
        });
      this.graph.d3Force('charge').strength(-90);
      this.graph.d3Force('link').distance((l) => (l.kind === 'contains' ? 18 : 42));
    }

    this.graph
      .width(this.canvas.clientWidth)
      .height(this.canvas.clientHeight)
      .graphData({ nodes, links });

    // Frame the graph once, after the simulation has settled. Refreshes must
    // not re-zoom or the view would jump under the user every few seconds.
    if (!this._framed && nodes.length) {
      this._framed = true;
      setTimeout(() => this.graph?.zoomToFit(600, 70), 900);
    }
  }

  _radius(n) {
    const base = { session: 8, turn: 4, file: 5, dir: 3.5, command: 5.5, url: 5, app: 5.5 }[n.type] || 4;
    return base + Math.min(4, Math.log2(1 + (n.hits || 1)) * 1.1);
  }

  _dimmed(n) {
    if (this.filter && !String(n.label).toLowerCase().includes(this.filter)
      && !String(n.display || '').toLowerCase().includes(this.filter)) return true;
    const focus = this.hovered || this.selected;
    if (!focus) return false;
    return n.id !== focus.id && !this.neighbours.has(n.id);
  }

  _recomputeNeighbours() {
    const focus = this.hovered || this.selected;
    this.neighbours = focus ? (this.adjacency?.get(focus.id) || new Set()) : new Set();
  }

  _isActiveLink(l) {
    const focus = this.hovered || this.selected;
    if (!focus) return false;
    const s = typeof l.source === 'object' ? l.source.id : l.source;
    const t = typeof l.target === 'object' ? l.target.id : l.target;
    return s === focus.id || t === focus.id;
  }

  _linkColor(l) {
    if (this._isActiveLink(l)) return 'rgba(53,224,255,0.75)';
    return (this.hovered || this.selected) ? 'rgba(120,140,160,0.08)' : 'rgba(120,140,160,0.20)';
  }

  _paintNode(n, ctx, scale) {
    const r = this._radius(n);
    const dim = this._dimmed(n);
    const colour = PALETTE[n.type] || '#8899aa';
    const mutated = n.type === 'file' && (n.modes || []).some((m) => MUTATED.has(m));

    ctx.globalAlpha = dim ? 0.12 : 1;

    if (!dim && (this.selected?.id === n.id || this.hovered?.id === n.id)) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4, 0, 2 * Math.PI);
      ctx.fillStyle = `${colour}33`;
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
    ctx.fillStyle = mutated ? '#ffb703' : colour;
    ctx.fill();

    if (n.type === 'file' && n.exists === false) {
      ctx.strokeStyle = '#ff5470';
      ctx.lineWidth = 1.2 / scale;
      ctx.stroke();
    }

    // Labels only when they can actually be read, as Obsidian does.
    const label = n.type === 'file' ? n.label : n.label;
    if (!dim && label && (scale > 1.6 || this.hovered?.id === n.id || this.selected?.id === n.id)) {
      const size = Math.max(9 / scale, 2.4);
      ctx.font = `${size}px ui-sans-serif, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(226,238,245,0.92)';
      ctx.fillText(String(label).slice(0, 28), n.x, n.y + r + 2 / scale);
    }
    ctx.globalAlpha = 1;
  }

  // ----------------------------------------------------------------- detail

  _select(node, centre = false) {
    this.selected = node;
    this._recomputeNeighbours();
    if (!node) { this.detail.hidden = true; return; }

    if (centre && Number.isFinite(node.x)) {
      this.graph.centerAt(node.x, node.y, 600);
      this.graph.zoom(3, 600);
    }

    const rows = [];
    const add = (k, v) => { if (v !== undefined && v !== null && v !== '') rows.push([k, v]); };
    add('type', node.type);
    if (node.type === 'file') {
      add('path', node.display);
      add('access', (node.modes || []).join(', '));
      add('size', node.exists ? fmtBytes(node.size) : 'missing on disk');
      add('extension', node.ext);
    }
    if (node.type === 'command') add('recent', (node.samples || []).slice(-2).join('\n'));
    if (node.type === 'url') add('last', node.lastUrl);
    if (node.type === 'session') { add('model', node.model); add('tools', node.toolCount); }
    add('touches', node.hits);
    add('first seen', fmtAgo(node.firstAt));
    add('last seen', fmtAgo(node.lastAt));

    this.detail.hidden = false;
    this.detail.innerHTML = `
      <div class="cg-detail-h">
        <strong>${node.label}</strong>
        <button class="cg-x" title="Close">×</button>
      </div>
      <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${String(v).replace(/</g, '&lt;')}</dd>`).join('')}</dl>
      ${node.type === 'file' && node.exists ? '<button class="cg-reveal">Reveal in Finder</button>' : ''}`;

    this.detail.querySelector('.cg-x').onclick = () => this._select(null);
    const reveal = this.detail.querySelector('.cg-reveal');
    if (reveal) {
      reveal.onclick = () => {
        // Routed through the agent so it goes through the same policy path as
        // everything else, rather than opening a second privileged channel.
        eventBus.emit('epsilon:command', `Reveal ${node.fullPath} in Finder`);
      };
    }
  }
}
