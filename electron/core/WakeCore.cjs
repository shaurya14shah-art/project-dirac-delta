/**
 * WakeCore — every way of summoning Epsilon, in one place.
 *
 * Named after the older `WakeWord` structure and built on the same idea: one
 * state machine owns activation, and everything else just asks it to happen.
 * What changed is what sits underneath.
 *
 * The old design had a single trigger — hearing a phrase — and that trigger
 * turned out to rest on a stack of things outside our control: a microphone
 * grant that resets on every rebuild, a TCC prompt that aborts the process
 * that asks for it, and macOS Dictation being switched on. When any one of
 * them was off, there was no way to summon Epsilon at all.
 *
 * So the primary trigger is now the one with no dependencies:
 *
 *   HOTKEY   a global shortcut. Works from any app, whether the window is
 *            open, hidden, or behind fifteen others. No microphone, no
 *            permission prompt, no Dictation, and it costs exactly nothing
 *            when idle because the OS delivers it.
 *
 *   TRAY     the menu-bar icon. Click it to talk; it is also the honest
 *            signal that Epsilon is still resident after you close the window.
 *
 *   VOICE    "Hey Epsilon", when the machine can actually do speech. Now a
 *            bonus rather than the only door, so its absence costs nothing.
 *
 * All three land on `activate()`, which reveals the window and asks the HUD to
 * start recording — the same path the microphone button uses, so hands-free
 * can never drift away from press-to-talk.
 */
const path = require('path');
const { app, globalShortcut, Tray, Menu, nativeImage, BrowserWindow } = require('electron');

/**
 * Tried in order. Alt+Space is the assistant convention and is usually free;
 * the rest are fallbacks for when something else already owns it. Whichever
 * one registers is reported, because a shortcut nobody can discover is the
 * same as no shortcut.
 */
const CANDIDATE_HOTKEYS = [
  'Alt+Space',
  'Command+Shift+Space',
  'Control+Option+E',
  'Command+Shift+E',
];

class WakeCore {
  /**
   * @param {object} o
   * @param {() => import('electron').BrowserWindow|null} o.getMainWindow
   * @param {() => void} [o.createWindow]  rebuild the window if it was destroyed
   * @param {(source: string) => void} o.onActivate
   * @param {object} [o.prefs]             persisted { hotkey }
   */
  constructor(o) {
    this.getMainWindow = o.getMainWindow;
    this.createWindow = o.createWindow;
    this.onActivate = o.onActivate || (() => {});
    this.prefs = o.prefs || {};

    this.hotkey = null;
    this.hotkeys = [];
    this.tray = null;
    this.lastActivation = null;
  }

  init() {
    this._registerHotkey(this.prefs.hotkey);
    this._buildTray();
    this._announce();
    return this;
  }

  /**
   * Say which key summons Epsilon, once, on screen.
   *
   * A global shortcut that is never mentioned anywhere is indistinguishable
   * from one that does not work — which is exactly how the last one was
   * reported. This is a notification rather than a HUD message because it has
   * to be visible even when the window is closed, which is precisely the case
   * the shortcut exists for.
   */
  _announce() {
    if (!this.hotkeys.length) return;
    setTimeout(() => {
      try {
        const { Notification } = require('electron');
        if (!Notification.isSupported()) return;
        new Notification({
          title: 'Agent Epsilon is listening',
          body: `Press ${this._pretty(this.hotkey)} anywhere to talk — even with the window closed. `
            + 'Also in your menu bar.',
          silent: true,
        }).show();
      } catch { /* notifications are a nicety, never a dependency */ }
    }, 4000);
  }

  // ------------------------------------------------------------------ hotkey

  /**
   * Register EVERY candidate that will take, not just the first.
   *
   * `register()` returning true is not proof the key will ever be delivered —
   * a system function or another app can still swallow it, and there is no API
   * that tells you so. Binding several combinations means one being eaten is
   * an inconvenience rather than a dead feature, and `/hotkey` can list all of
   * them so at least one is known to work.
   */
  _registerHotkey(preferred) {
    globalShortcut.unregisterAll();
    const order = preferred
      ? [preferred, ...CANDIDATE_HOTKEYS.filter((k) => k !== preferred)]
      : CANDIDATE_HOTKEYS;
    this.hotkeys = [];
    for (const accel of order) {
      try {
        if (globalShortcut.register(accel, () => this.activate(`hotkey:${accel}`))) {
          this.hotkeys.push(accel);
        }
      } catch { /* try the next one */ }
    }
    this.hotkey = this.hotkeys[0] || null;
    if (this.hotkey) console.log(`[WakeCore] hotkeys: ${this.hotkeys.join(', ')}`);
    else console.warn('[WakeCore] every candidate hotkey was already taken');
    return this.hotkey;
  }

  /** Swap the shortcut at runtime. Falls back to the previous one on failure. */
  setHotkey(accel) {
    const previous = this.hotkey;
    const won = this._registerHotkey(accel);
    if (won === accel) return { ok: true, hotkey: won };
    return { ok: false, hotkey: won || previous, error: `${accel} is already taken by another app.` };
  }

  // -------------------------------------------------------------------- tray

  /**
   * Draw the menu-bar icon rather than loading one.
   *
   * The first version read `build/icon.png`, which is not in `build.files` and
   * therefore does not exist in a packaged app — `createFromPath` returned an
   * empty image and the tray item was INVISIBLE. A menu-bar affordance nobody
   * can see is the same as not having one, and it was one of the two reasons
   * "the shortcut doesn't work": there was nothing on screen to click either.
   *
   * A generated bitmap has no such failure mode. Template mode means macOS
   * tints it correctly in both light and dark menu bars.
   */
  _icon() {
    const S = 36;                     // 18pt @2x
    const buf = Buffer.alloc(S * S * 4);
    const c = (S - 1) / 2;
    const outer = S * 0.46;
    const inner = S * 0.30;
    for (let y = 0; y < S; y += 1) {
      for (let x = 0; x < S; x += 1) {
        const d = Math.hypot(x - c, y - c);
        // A ring, antialiased at both edges.
        let a = 0;
        if (d <= outer && d >= inner) {
          a = Math.min(1, outer - d, d - inner, 1) * 255;
        } else if (d < inner + 1 && d > inner - 1) {
          a = Math.max(0, 1 - Math.abs(d - inner)) * 255;
        } else if (d < outer + 1 && d > outer - 1) {
          a = Math.max(0, 1 - Math.abs(d - outer)) * 255;
        }
        // A solid dot in the middle, so it reads as an eye rather than an O.
        if (d < S * 0.13) a = 255;
        const i = (y * S + x) * 4;
        buf[i] = 0; buf[i + 1] = 0; buf[i + 2] = 0;   // BGR: template art is black
        buf[i + 3] = Math.round(a);                    // alpha carries the shape
      }
    }
    const img = nativeImage.createFromBitmap(buf, { width: S, height: S, scaleFactor: 2 });
    img.setTemplateImage(true);
    return img;
  }

  _buildTray() {
    if (this.tray) return;
    try {
      this.tray = new Tray(this._icon());
      this.tray.setToolTip('Agent Epsilon');
      this._refreshMenu();
      // Clicking the icon talks, rather than only opening a menu: the fastest
      // path should be the default one.
      this.tray.on('click', () => this.activate('tray'));
    } catch (e) {
      console.warn('[WakeCore] tray unavailable:', e.message);
    }
  }

  _refreshMenu() {
    if (!this.tray) return;
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: `Talk to Epsilon${this.hotkey ? `  (${this._pretty(this.hotkey)})` : ''}`,
        click: () => this.activate('tray-menu') },
      { label: 'Show window', click: () => this.reveal() },
      { type: 'separator' },
      ...(this.hotkeys || []).map((k) => ({ label: `Shortcut: ${this._pretty(k)}`, enabled: false })),
      { type: 'separator' },
      // Closing the window only hides it now, so quitting needs to be somewhere
      // obvious. This is that somewhere.
      { label: 'Quit Agent Epsilon', click: () => { app.isQuittingEpsilon = true; app.quit(); } },
    ]));
  }

  _pretty(accel) {
    return accel
      .replace('CommandOrControl', '⌘').replace('Command', '⌘')
      .replace('Control', '⌃').replace('Option', '⌥').replace('Alt', '⌥')
      .replace('Shift', '⇧').replace(/\+/g, '');
  }

  // ---------------------------------------------------------------- activate

  /** Bring the window back, whatever state it was left in. */
  reveal() {
    let win = this.getMainWindow();
    if (!win || win.isDestroyed()) {
      this.createWindow?.();
      win = this.getMainWindow();
      if (!win) return null;
    }
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    // Without this the window can come back behind whatever the user was in,
    // which for a summon is indistinguishable from nothing happening.
    app.focus({ steal: true });
    return win;
  }

  /**
   * The one entry point. Reveals the HUD and tells it to start listening —
   * the renderer treats this exactly like the wake phrase, which is to say it
   * presses the microphone button.
   */
  activate(source = 'unknown') {
    this.lastActivation = { source, at: Date.now() };
    const win = this.reveal();
    if (!win) return { ok: false, error: 'The workspace window could not be opened.' };
    // A beat, so the window is actually on screen before the recorder opens
    // and the first word is not lost to the animation.
    setTimeout(() => this.onActivate(source), win.isVisible() ? 60 : 220);
    return { ok: true, source };
  }

  describe() {
    return {
      hotkey: this.hotkey,
      hotkeys: this.hotkeys || [],
      hotkeysPretty: (this.hotkeys || []).map((k) => this._pretty(k)),
      hotkeyPretty: this.hotkey ? this._pretty(this.hotkey) : null,
      tray: Boolean(this.tray),
      lastActivation: this.lastActivation,
    };
  }

  destroy() {
    try { globalShortcut.unregisterAll(); } catch { /* already gone */ }
    try { this.tray?.destroy(); } catch { /* already gone */ }
    this.tray = null;
  }
}

module.exports = { WakeCore, CANDIDATE_HOTKEYS };
