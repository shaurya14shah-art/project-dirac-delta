import { eventBus } from '../utils/EventBus.js';

/**
 * LoopMode — the HUD's colour state.
 *
 *   green   working    a turn is running, tools are firing
 *   blue    output     the answer has landed
 *   red     error      something failed
 *
 * Deliberately NOT a screen tint. A wash over everything is the cheap version
 * of this idea and it makes text harder to read for no information gain. The
 * elements that are white in this interface — the voice dots, the lattice, the
 * command bar, the mic — are exactly the ones the eye already tracks, so they
 * carry the state as their own colour and glow. Everything else is untouched.
 *
 * One `data-state` attribute on <body> drives all of it through CSS custom
 * properties; nothing here reaches into individual elements, so a new white
 * element only has to opt in with `var(--epsilon-state)` to join in.
 */
const HOLD_MS = 2600;      // how long "output" and "error" stay before resting

export class LoopMode {
  constructor() {
    this.state = 'idle';
    this.persistent = false;
    this._timer = null;
    this._wire();
  }

  _wire() {
    eventBus.on('epsilon:turn_start', (p) => {
      this.persistent = Boolean(p?.persistent);
      document.body.dataset.loop = this.persistent ? 'on' : '';
      this.set('working');
    });
    eventBus.on('epsilon:agent_state', (s) => {
      if (s === 'thinking') this.set('working');
    });
    eventBus.on('epsilon:tool_start', () => this.set('working'));

    eventBus.on('epsilon:message', ({ text, sender }) => {
      if (!text) return;
      const kind = String(sender || '');
      if (kind.includes('error')) return this.set('error', HOLD_MS);
      if (kind === 'assistant') return this.set('output', HOLD_MS);
    });

    eventBus.on('epsilon:tool_result', (evt) => {
      if (evt?.isError) this.set('error', HOLD_MS);
    });
  }

  /**
   * @param {'idle'|'working'|'output'|'error'} state
   * @param {number} [holdMs] revert to idle after this long
   */
  set(state, holdMs) {
    clearTimeout(this._timer);
    if (this.state !== state) {
      this.state = state;
      document.body.dataset.state = state === 'idle' ? '' : state;
      eventBus.emit('epsilon:visual_state', state);
    }
    if (holdMs) {
      this._timer = setTimeout(() => {
        // A finished `/loop` run drops its badge at the same moment the colour
        // rests, so the two never disagree about whether it is still going.
        this.persistent = false;
        document.body.dataset.loop = '';
        this.set('idle');
      }, holdMs);
    }
  }
}
