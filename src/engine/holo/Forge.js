import { Group } from 'three';
import { FORMS, FORM_IDS } from './forms.js';
import { tickMaterials } from './holoMaterial.js';

/**
 * Forge — parametric holographic hardware, brought in from AGENT FORGE.
 *
 * `holoMaterial`, `profile`, `meshkit` and `forms` are ported unchanged from
 * ~/AG/agent-forge (its holographic propulsion lab). They were worth taking
 * whole because they are honest geometry: nothing here is a loaded asset, every
 * part is generated from its dimensions, so changing a radius genuinely rebuilds
 * the mesh rather than scaling a model. That is the difference between a prop
 * and a workbench, and it is what makes the Dirac-Delta side feel like a lab
 * rather than a screensaver.
 *
 * What is NOT ported is that project's `src/ai` layer — it drives Claude
 * through `@anthropic-ai/sdk` with an API key, and Epsilon must not spend money
 * or Claude quota. The forms are driven here by Epsilon's own engine through
 * the tools it already has, so the capability arrives without the bill.
 *
 * This file is the seam: form ids and parameter specs out, a Three.Group in.
 */

/** Every form, with its parameters, for the agent and the HUD to read. */
export function listForms() {
  return FORM_IDS
    .filter((id) => FORMS[id] && FORMS[id].build)
    .map((id) => {
      const f = FORMS[id];
      return {
        id,
        label: f.label,
        blurb: f.blurb,
        duty: f.duty,
        params: Object.entries(f.params || {}).map(([key, spec]) => ({
          key,
          label: spec.label,
          kind: spec.kind,
          // `def` is in metres for lengths, plain numbers otherwise.
          default: spec.def,
          min: spec.kind === 'len' ? spec.abs?.[0] : spec.min,
          max: spec.kind === 'len' ? spec.abs?.[1] : spec.max,
          unit: spec.unit || (spec.kind === 'len' ? 'm' : ''),
        })),
      };
    });
}

/** Fill in defaults and clamp anything the caller got wrong. */
function resolve(form, params = {}) {
  const out = {};
  for (const [key, spec] of Object.entries(form.params || {})) {
    const raw = params[key];
    let v = Number.isFinite(Number(raw)) ? Number(raw) : spec.def;
    const min = spec.kind === 'len' ? spec.abs?.[0] : spec.min;
    const max = spec.kind === 'len' ? spec.abs?.[1] : spec.max;
    // Clamping rather than rejecting: a model asking for a 5-metre flange
    // should get the largest one that exists, not an error and no hologram.
    if (Number.isFinite(min)) v = Math.max(min, v);
    if (Number.isFinite(max)) v = Math.min(max, v);
    if (spec.kind === 'count') v = Math.round(v);
    out[key] = v;
  }
  return out;
}

/**
 * Build one part.
 * @returns {{group: Group, dims: object, measure: object, label: string}}
 */
export function forge(formId, params = {}) {
  const form = FORMS[String(formId || '').toLowerCase()];
  if (!form || !form.build) {
    throw new Error(`No such form "${formId}". Available: ${FORM_IDS.filter((i) => FORMS[i]?.build).join(', ')}`);
  }
  const dims = resolve(form, params);
  const group = new Group();
  group.name = `forge:${formId}`;
  form.build(dims, group);

  let measure = {};
  try { measure = form.measure ? form.measure(dims) : {}; } catch { /* geometry still stands */ }

  return { group, dims, measure, label: form.label };
}

/** Drive the shader clock. Call once per frame from the render loop. */
export function tickForge(timeSeconds) {
  tickMaterials(timeSeconds);
}

/** Free the GPU buffers a forged group recorded on itself. */
export function disposeForged(group) {
  if (!group) return;
  for (const g of group.userData?.geometries || []) {
    try { g.dispose(); } catch { /* already gone */ }
  }
  group.traverse((o) => {
    if (o.geometry) { try { o.geometry.dispose(); } catch { /* gone */ } }
  });
}
