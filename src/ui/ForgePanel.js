import { eventBus } from '../utils/EventBus.js';
import { listForms } from '../engine/holo/Forge.js';

/**
 * ForgePanel — the hologram model editor, living inside Dirac-Delta.
 *
 * This replaces the `/forge` command, which was the wrong shape for the job:
 * a parametric editor is something you *steer*, watching the geometry answer
 * you, not something you describe once in a sentence and hope for. (It was
 * also broken — it refused unless the 3D workspace happened to be open
 * already, which is a state the user had no reason to be in.)
 *
 * The interface language is AGENT FORGE's, deliberately: sections in small
 * caps, a choice grid for the form, one labelled slider per dimension with a
 * live monospace readout, and a measured-quantities block underneath. What is
 * Dirac-Delta's is everything around it — the grid, the particles, the hand
 * tracking, the post-processing — so the editor reads as a panel *in* the
 * workspace rather than a second application borrowed into it.
 *
 * Every control writes straight through to the scene. There is no apply
 * button and no preview toggle: the hologram in front of you IS the state,
 * which is the whole reason to build hardware this way.
 */
export class ForgePanel {
  /** @param {{getScene: () => object}} o  resolves the live SceneManager */
  constructor({ getScene }) {
    this.getScene = getScene;
    this.forms = listForms();
    this.formId = this.forms[0]?.id || 'ring';
    this.params = {};
    this.el = null;
    this.controls = new Map();
    this._build();
    this.selectForm(this.formId);

    eventBus.on('forge:clear', () => this.clearAll());
  }

  // ------------------------------------------------------------------ chrome

  _build() {
    const host = document.getElementById('dirac-mode') || document.body;
    const el = document.createElement('div');
    el.className = 'panel forge-panel';
    el.id = 'forge-panel';
    el.innerHTML = `
      <div class="panel-head">
        <span class="ttl">Forge</span>
        <span class="spacer"></span>
        <span class="id" data-count>0 parts</span>
      </div>
      <div class="panel-body scroll">
        <div class="sect">Form</div>
        <div class="grid-2" data-forms></div>
        <div class="note" data-blurb></div>

        <div class="sect">Dimensions</div>
        <div data-dims></div>

        <div class="sect">Measured</div>
        <div data-stats class="stat-rows"></div>

        <div class="grid-2 forge-actions">
          <button class="btn primary" data-place>Place part</button>
          <button class="btn danger" data-clear>Clear all</button>
        </div>
      </div>`;
    host.appendChild(el);
    this.el = el;

    this.formsHost = el.querySelector('[data-forms]');
    this.blurbEl = el.querySelector('[data-blurb]');
    this.dimsHost = el.querySelector('[data-dims]');
    this.statsHost = el.querySelector('[data-stats]');
    this.countEl = el.querySelector('[data-count]');

    for (const f of this.forms) {
      const b = document.createElement('button');
      b.className = 'btn choice';
      b.dataset.form = f.id;
      b.innerHTML = `${f.label}<span class="btn-sub">${f.duty || ''}</span>`;
      b.addEventListener('click', () => this.selectForm(f.id));
      this.formsHost.appendChild(b);
    }

    el.querySelector('[data-place]').addEventListener('click', () => this.place());
    el.querySelector('[data-clear]').addEventListener('click', () => this.clearAll());
  }

  // ------------------------------------------------------------------- state

  selectForm(id) {
    const form = this.forms.find((f) => f.id === id);
    if (!form) return;
    this.formId = id;
    this.params = Object.fromEntries(form.params.map((p) => [p.key, p.default]));

    for (const b of this.formsHost.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.form === id));
    }
    this.blurbEl.textContent = form.blurb || '';
    this._renderDims(form);
    this.rebuild();
  }

  _renderDims(form) {
    this.dimsHost.replaceChildren();
    this.controls = new Map();
    for (const p of form.params) {
      const wrap = document.createElement('div');
      wrap.className = 'ctl';
      wrap.innerHTML = '<div class="ctl-top"><label></label><output></output></div><input type="range" />';
      wrap.querySelector('label').textContent = p.label;
      const input = wrap.querySelector('input');
      const min = Number.isFinite(p.min) ? p.min : 0;
      const max = Number.isFinite(p.max) ? p.max : Math.max(1, p.default * 4);
      input.min = min;
      input.max = max;
      // Lengths are metres but read in millimetres, so a 1mm step is the
      // finest control that still means something on real hardware.
      input.step = p.kind === 'count' ? 1 : (max - min) / 400;
      input.value = p.default;
      input.addEventListener('input', () => {
        this.params[p.key] = Number(input.value);
        this._show(p, wrap.querySelector('output'), Number(input.value));
        this.rebuild();
      });
      this._show(p, wrap.querySelector('output'), p.default);
      this.dimsHost.appendChild(wrap);
      this.controls.set(p.key, { input, out: wrap.querySelector('output'), spec: p });
    }
  }

  _show(spec, out, value) {
    let text = String(value);
    let unit = spec.unit || '';
    if (spec.kind === 'len') { text = (value * 1000).toFixed(0); unit = 'mm'; }
    else if (spec.kind === 'count') { text = String(Math.round(value)); unit = ''; }
    else if (spec.kind === 'angle') { text = value.toFixed(0); unit = '°'; }
    out.textContent = text;
    if (unit) {
      const u = document.createElement('span');
      u.className = 'u';
      u.textContent = unit;
      out.appendChild(u);
    }
  }

  // ------------------------------------------------------------------ action

  /** Push the current dimensions into the scene and read back what they mean. */
  rebuild() {
    const sm = this.getScene();
    if (!sm || !sm.forgePreview) return;
    try {
      const { measure } = sm.forgePreview(this.formId, this.params);
      this._renderStats(measure);
    } catch (e) {
      this.statsHost.textContent = e.message;
    }
  }

  _renderStats(m = {}) {
    const rows = [
      ['Volume', m.volume ? (m.volume * 1e6).toFixed(0) : null, 'cm³'],
      ['Surface', m.area ? m.area.toFixed(3) : null, 'm²'],
      ['Section', m.section ? (m.section * 1e4).toFixed(1) : null, 'cm²'],
      ['Bore radius', m.boreRadius ? (m.boreRadius * 1000).toFixed(0) : null, 'mm'],
      ['Outer radius', m.tipRadius ? (m.tipRadius * 1000).toFixed(0) : null, 'mm'],
      ['Span', m.span ? (m.span * 1000).toFixed(0) : null, 'mm'],
    ].filter(([, v]) => v !== null && v !== '0');

    this.statsHost.replaceChildren();
    if (!rows.length) { this.statsHost.innerHTML = '<div class="note">No measurements for this form.</div>'; return; }
    for (const [k, v, u] of rows) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `<span class="k"></span><span class="v"></span>`;
      row.querySelector('.k').textContent = k;
      row.querySelector('.v').innerHTML = `${v}<span class="u">${u}</span>`;
      this.statsHost.appendChild(row);
    }
  }

  place() {
    const sm = this.getScene();
    if (!sm?.commitPreview) return;
    const g = sm.commitPreview();
    if (!g) return;
    // Offset the next one so parts do not stack invisibly on top of each other.
    this._placed = (this._placed || 0) + 1;
    this._updateCount();
    this.rebuild();
    if (sm.preview) sm.preview.position.x = (this._placed % 6) * 0.9 - 2.2;
  }

  clearAll() {
    const sm = this.getScene();
    if (!sm?.clearForged) return;
    sm.clearForged();
    this._placed = 0;
    this._updateCount();
    this.rebuild();
  }

  _updateCount() {
    const sm = this.getScene();
    const n = (sm?.forged || []).length;
    this.countEl.textContent = `${n} part${n === 1 ? '' : 's'}`;
  }
}
