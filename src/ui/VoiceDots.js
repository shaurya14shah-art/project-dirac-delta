import { eventBus } from '../utils/EventBus.js';

/**
 * VoiceDots - A minimalist vocal visualization.
 * Renders vertical dots that oscillate based on the speaking state.
 *
 * The dots are also the microphone indicator. Tinting twelve dots red says
 * "I am recording you" as clearly as a full-screen wash and costs the design
 * nothing — so the wash was removed and this carries the signal instead.
 * While recording they track the real input level, which makes a dead
 * microphone visibly different from a quiet room.
 */
const PALETTE = {
  idle:     { core: '255, 255, 255', glow: 0.2 },
  speaking: { core: '255, 255, 255', glow: 0.4 },
  mic:      { core: '255, 84, 112',  glow: 0.45 },
};

/**
 * The HUD state colours, matching the CSS custom properties in hud.css.
 *
 * A canvas cannot inherit `var(--epsilon-state)`, so the values are mirrored
 * here rather than parsed off the DOM every frame — reading a computed style
 * inside the render loop is the kind of thing that quietly costs you 60fps.
 */
const STATE_CORE = {
  working: '74, 222, 128',
  output:  '56, 189, 248',
  error:   '255, 84, 112',
};

export class VoiceDots {
  constructor(container) {
    this.container = container;
    this.isSpeaking = false;
    this.isListening = false;    // mic is recording
    this.isTranscribing = false; // audio captured, text on its way
    this.level = 0;              // 0..1 smoothed input level
    this.state = null;           // working | output | error, from LoopMode
    this.dotCount = 12;
    this.dots = [];
    this.active = false;

    this.initCanvas();
    this.bindEvents();
  }

  initCanvas() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.container.appendChild(this.canvas);
    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());
  }

  handleResize() {
    this.width = this.container.clientWidth;
    this.height = this.container.clientHeight;
    this.canvas.width = this.width * window.devicePixelRatio;
    this.canvas.height = this.height * window.devicePixelRatio;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
    this.canvas.style.width = this.width + 'px';
    this.canvas.style.height = this.height + 'px';
    this.initDots();
  }

  initDots() {
    this.dots = [];
    const spacing = this.width / (this.dotCount + 1);
    for (let i = 0; i < this.dotCount; i++) {
      this.dots.push({
        x: spacing * (i + 1),
        y: this.height / 2,
        baseY: this.height / 2,
        size: 3,
        amplitude: 0,
        targetAmplitude: 0,
        speed: 0.1 + Math.random() * 0.1,
        offset: Math.random() * Math.PI * 2
      });
    }
  }

  startLoop() {
    if (!this.active) {
      this.active = true;
      this.animate();
    }
  }

  bindEvents() {
    eventBus.on('epsilon:speaking_state', (state) => {
      this.isSpeaking = state;
      this.startLoop();
      this.dots.forEach(dot => {
        dot.targetAmplitude = state ? 25 + Math.random() * 25 : (this.isThinking ? 12 : 0);
      });
    });

    eventBus.on('epsilon:thinking_start', () => {
      this.isThinking = true;
      this.startLoop();
      this.dots.forEach(dot => {
        dot.targetAmplitude = 12;
        dot.speed = 0.25; // Speed up for thinking ripple
      });
    });

    eventBus.on('epsilon:thinking_stop', () => {
      this.isThinking = false;
      this.dots.forEach(dot => {
        dot.targetAmplitude = this.isSpeaking ? dot.targetAmplitude : 0;
        dot.speed = 0.1 + Math.random() * 0.1;
      });
    });

    // Follow the HUD's working/output/error colour, and keep animating while
    // a turn runs so the colour has something to move on.
    eventBus.on('epsilon:visual_state', (state) => {
      this.state = state === 'idle' ? null : state;
      this.startLoop();
      if (this.state === 'working') {
        this.dots.forEach((dot, i) => { dot.targetAmplitude = 7; dot.speed = 0.2 + i * 0.003; });
      } else if (!this.isSpeaking && !this.isThinking && !this.isListening) {
        this.dots.forEach((dot) => { dot.targetAmplitude = this.state ? 4 : 0; });
      }
    });

    // ── microphone ────────────────────────────────────────────────────────
    eventBus.on('epsilon:ptt_state', ({ state }) => {
      if (state === 'error') return;               // transient; keep last state
      this.isListening = state === 'recording';
      this.isTranscribing = state === 'transcribing';
      this.startLoop();

      if (this.isListening) {
        // A visible floor, so the dots are alive the instant recording starts
        // rather than waiting for the first syllable.
        this.dots.forEach(dot => { dot.targetAmplitude = 6; dot.speed = 0.16; });
      } else if (this.isTranscribing) {
        this.dots.forEach((dot, i) => { dot.targetAmplitude = 9; dot.speed = 0.22 + i * 0.004; });
      } else {
        this.level = 0;
        this.dots.forEach(dot => {
          dot.targetAmplitude = (this.isSpeaking || this.isThinking) ? dot.targetAmplitude : 0;
          dot.speed = 0.1 + Math.random() * 0.1;
        });
      }
    });

    // Live input level while recording. Centre dots swing widest, which reads
    // as a waveform rather than twelve independent bouncing dots.
    eventBus.on('epsilon:ptt_level', ({ level }) => {
      if (!this.isListening) return;
      this.level += (level - this.level) * 0.35;
      const mid = (this.dotCount - 1) / 2;
      this.dots.forEach((dot, i) => {
        const weight = 1 - Math.abs(i - mid) / (mid + 1.4);
        dot.targetAmplitude = 5 + this.level * 34 * weight;
      });
    });
  }

  /** Colour and motion for whatever state currently owns the dots. */
  _palette() {
    // The microphone outranks everything: while it is open, that is the single
    // most important thing on screen and it must not be recoloured by a turn
    // finishing underneath it.
    if (this.isListening || this.isTranscribing) return PALETTE.mic;
    if (this.state && STATE_CORE[this.state]) {
      return { core: STATE_CORE[this.state], glow: this.state === 'working' ? 0.4 : 0.45 };
    }
    if (this.isSpeaking) return PALETTE.speaking;
    return PALETTE.idle;
  }

  animate() {
    if (!this.active) return;
    
    this.ctx.clearRect(0, 0, this.width, this.height);
    const time = Date.now() * 0.005;

    let allSettled = true;

    const mic = this.isListening || this.isTranscribing;
    const active = this.isSpeaking || this.isThinking || mic || Boolean(this.state);
    const { core, glow } = this._palette();
    // Transcribing has no input to track, so the dots breathe instead of
    // going still — stillness is what a broken microphone looks like.
    const breathe = this.isTranscribing ? 0.72 + Math.sin(time * 2.2) * 0.28 : 1;

    this.dots.forEach((dot, i) => {
      // Lerp amplitude for smoothness
      dot.amplitude += (dot.targetAmplitude - dot.amplitude) * 0.1;
      if (Math.abs(dot.amplitude) > 0.1) allSettled = false;

      // Thinking and transcribing both use a sequenced phase shift, which
      // travels along the row rather than pulsing in unison.
      const phase = (this.isThinking || this.isTranscribing) ? (i * 0.2) : 0;
      const oscillation = Math.sin(time * dot.speed * 10 + dot.offset + phase) * dot.amplitude;
      dot.y = dot.baseY + oscillation;

      if (active) {
        // Draw glow as a larger transparent circle
        this.ctx.beginPath();
        this.ctx.arc(dot.x, dot.y, dot.size * 2.5, 0, Math.PI * 2);
        this.ctx.fillStyle = `rgba(${core}, ${glow * breathe})`;
        this.ctx.fill();
        this.ctx.closePath();
      }

      // Draw dot
      this.ctx.beginPath();
      this.ctx.arc(dot.x, dot.y, dot.size, 0, Math.PI * 2);
      this.ctx.fillStyle = active ? `rgba(${core}, ${breathe})` : `rgba(${core}, 0.3)`;
      this.ctx.fill();
      this.ctx.closePath();
    });

    if (!active && allSettled) {
      this.active = false;
    } else {
      requestAnimationFrame(() => this.animate());
    }
  }
}
