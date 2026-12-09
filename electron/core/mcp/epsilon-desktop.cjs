#!/usr/bin/env node
/**
 * epsilon-desktop — the MCP server that turns Claude Code into Agent Epsilon.
 *
 * Claude Code already brings files, shell, and the web. This server adds the
 * rest of the machine: applications, keyboard and mouse, clipboard, screen
 * capture, notifications, a real embedded browser, the voice channel, and the
 * 3D Dirac-Delta workspace.
 *
 * It runs as its own process (spawned by `claude` via --mcp-config), so a hung
 * AppleScript can stall neither Electron's main loop nor the reasoning engine.
 * Tools that need live Electron objects round-trip to EpsilonBridge over the
 * unix socket named in EPSILON_BRIDGE_SOCKET.
 *
 * Speaks MCP over stdio. Nothing may be written to stdout except JSON-RPC.
 */
'use strict';

const { spawn, execFile } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER_NAME = 'epsilon-desktop';
const SERVER_VERSION = '46.0.0';
const BRIDGE_SOCKET = process.env.EPSILON_BRIDGE_SOCKET || null;
const AGENT_ID = process.env.EPSILON_AGENT_ID || 'primary';

// stdout is the JSON-RPC channel. Anything diagnostic goes to stderr.
const log = (...a) => console.error(`[${SERVER_NAME}]`, ...a);

// ─────────────────────────────────────────────────────────────── shell utils

function run(cmd, args, { input, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${cmd} timed out after ${timeout}ms`));
    }, timeout);

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `${cmd} exited ${code}`));
    });

    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/**
 * Run AppleScript with user data passed as argv, never interpolated into the
 * script text. `osascript -` reads the script from stdin and forwards the
 * remaining arguments to `on run argv`.
 */
function osa(script, args = [], opts = {}) {
  return run('osascript', ['-', ...args.map(String)], { input: script, ...opts });
}

// ───────────────────────────────────────────────────────────────── the bridge

let bridgeSocket = null;
let bridgeBuffer = '';
let bridgeSeq = 0;
const bridgePending = new Map();

function connectBridge() {
  if (!BRIDGE_SOCKET) return Promise.resolve(null);
  if (bridgeSocket && !bridgeSocket.destroyed) return Promise.resolve(bridgeSocket);
  return new Promise((resolve) => {
    const s = net.createConnection(BRIDGE_SOCKET);
    s.setEncoding('utf8');
    s.on('connect', () => { bridgeSocket = s; resolve(s); });
    s.on('data', (chunk) => {
      bridgeBuffer += chunk;
      let nl;
      while ((nl = bridgeBuffer.indexOf('\n')) !== -1) {
        const line = bridgeBuffer.slice(0, nl);
        bridgeBuffer = bridgeBuffer.slice(nl + 1);
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          const pending = bridgePending.get(msg.id);
          if (pending) { bridgePending.delete(msg.id); pending(msg); }
        } catch { /* ignore malformed frame */ }
      }
    });
    s.on('error', (e) => { log('bridge error:', e.message); bridgeSocket = null; resolve(null); });
    s.on('close', () => { bridgeSocket = null; });
  });
}

async function bridge(action, params = {}, timeout = 30000) {
  const socket = await connectBridge();
  if (!socket) throw new Error('The Epsilon workspace bridge is not available (is the app running?).');
  const id = `b${++bridgeSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      bridgePending.delete(id);
      reject(new Error(`Bridge action '${action}' timed out.`));
    }, timeout);
    bridgePending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error || 'Bridge call failed'));
    });
    socket.write(`${JSON.stringify({ id, action, params, agentId: AGENT_ID })}\n`);
  });
}

// ─────────────────────────────────────────────────────────── result helpers

const text = (s) => ({ content: [{ type: 'text', text: String(s) }] });
const json = (o) => text(JSON.stringify(o, null, 2));
const image = (data, mimeType = 'image/png') => ({ content: [{ type: 'image', data, mimeType }] });

// ───────────────────────────────────────────────────────────── the tool set

const TOOLS = [];
const HANDLERS = new Map();

function tool(name, description, inputSchema, handler) {
  TOOLS.push({
    name,
    description,
    inputSchema: { type: 'object', properties: {}, required: [], ...inputSchema },
  });
  HANDLERS.set(name, handler);
}

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });

// ── applications ────────────────────────────────────────────────────────────

tool(
  'list_apps',
  'List applications installed on this Mac. Use before opening something whose exact name you are unsure of.',
  { properties: { filter: str('Case-insensitive substring to match against app names.') } },
  async ({ filter }) => {
    const dirs = ['/Applications', '/System/Applications', path.join(os.homedir(), 'Applications')];
    const apps = new Set();
    for (const dir of dirs) {
      try {
        for (const entry of fs.readdirSync(dir)) {
          if (entry.endsWith('.app')) apps.add(entry.replace(/\.app$/, ''));
        }
      } catch { /* directory may not exist */ }
    }
    let list = [...apps].sort();
    if (filter) {
      const f = String(filter).toLowerCase();
      list = list.filter((a) => a.toLowerCase().includes(f));
    }
    return text(list.length ? list.join('\n') : 'No matching applications found.');
  },
);

tool(
  'open_app',
  'Launch a macOS application by name and bring it to the front.',
  { properties: { name: str('Exact application name, e.g. "Safari" or "Visual Studio Code".') }, required: ['name'] },
  async ({ name }) => {
    await run('open', ['-a', String(name)]);
    return text(`${name} is open and frontmost.`);
  },
);

tool(
  'focus_app',
  'Bring an already-running application to the front without relaunching it.',
  { properties: { name: str('Application name.') }, required: ['name'] },
  async ({ name }) => {
    await osa('on run argv\n  tell application (item 1 of argv) to activate\nend run', [name]);
    return text(`${name} is frontmost.`);
  },
);

tool(
  'close_app',
  'Quit an application. Unsaved work in that app may be lost, so confirm with the user first unless they explicitly asked.',
  { properties: { name: str('Application name.') }, required: ['name'] },
  async ({ name }) => {
    await osa('on run argv\n  tell application (item 1 of argv) to quit\nend run', [name]);
    return text(`${name} has quit.`);
  },
);

tool(
  'list_windows',
  'List the windows of every visible application, so you can see what the user is actually working on.',
  {},
  async () => {
    const script = `
tell application "System Events"
  set out to ""
  repeat with p in (every process whose visible is true)
    repeat with w in (every window of p)
      try
        set out to out & (name of p) & " — " & (name of w) & linefeed
      end try
    end repeat
  end repeat
  return out
end tell`;
    const out = await osa(script);
    return text(out || 'No visible windows.');
  },
);

// ── keyboard, mouse, clipboard ──────────────────────────────────────────────

const KEY_CODES = {
  return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51,
  escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126,
  home: 115, end: 119, pageup: 116, pagedown: 121, forwarddelete: 117,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100,
  f9: 101, f10: 109, f11: 103, f12: 111,
};

tool(
  'type_text',
  'Type text into whatever application is currently frontmost, as if the user typed it.',
  { properties: { text: str('The literal text to type.') }, required: ['text'] },
  async (args) => {
    await osa('on run argv\n  tell application "System Events" to keystroke (item 1 of argv)\nend run', [args.text]);
    return text(`Typed ${String(args.text).length} characters into the frontmost app.`);
  },
);

tool(
  'press_key',
  'Press a key, optionally with modifiers. Use for shortcuts like Cmd+S or navigation keys.',
  {
    properties: {
      key: str('A single character, or a named key: return, tab, space, delete, escape, up, down, left, right, home, end, pageup, pagedown, f1–f12.'),
      modifiers: {
        type: 'array',
        items: { type: 'string', enum: ['command', 'shift', 'option', 'control'] },
        description: 'Modifier keys to hold.',
      },
    },
    required: ['key'],
  },
  async ({ key, modifiers = [] }) => {
    const mods = (modifiers || [])
      .filter((m) => ['command', 'shift', 'option', 'control'].includes(m))
      .map((m) => `${m} down`);
    const using = mods.length ? ` using {${mods.join(', ')}}` : '';
    const code = KEY_CODES[String(key).toLowerCase()];
    if (code !== undefined) {
      await osa(`tell application "System Events" to key code ${code}${using}`);
    } else {
      await osa(
        `on run argv\n  tell application "System Events" to keystroke (item 1 of argv)${using}\nend run`,
        [key],
      );
    }
    const desc = [...(modifiers || []), key].join('+');
    return text(`Pressed ${desc}.`);
  },
);

tool(
  'click',
  'Click at absolute screen coordinates. Prefer application scripting or keyboard shortcuts when they are available — coordinates are brittle.',
  { properties: { x: num('X in screen points from the left.'), y: num('Y in screen points from the top.') }, required: ['x', 'y'] },
  async ({ x, y }) => {
    await osa(`tell application "System Events" to click at {${Math.round(x)}, ${Math.round(y)}}`);
    return text(`Clicked at ${Math.round(x)}, ${Math.round(y)}.`);
  },
);

tool(
  'clipboard_read',
  'Read the current contents of the system clipboard.',
  {},
  async () => {
    const out = await run('pbpaste', []);
    return text(out || '(clipboard is empty)');
  },
);

tool(
  'clipboard_write',
  'Replace the system clipboard contents.',
  { properties: { text: str('Text to place on the clipboard.') }, required: ['text'] },
  async (args) => {
    await run('pbcopy', [], { input: String(args.text) });
    return text('Copied to the clipboard.');
  },
);

// ── screen and system ───────────────────────────────────────────────────────

tool(
  'screenshot',
  'Capture the screen and look at it. Use this to see what the user sees before acting on a GUI, or to verify that something you did actually worked.',
  {
    properties: {
      mode: { type: 'string', enum: ['screen', 'window'], description: 'Whole screen, or just the frontmost window.' },
      max_width: num('Downscale so the long edge is at most this many pixels. Default 1600.'),
    },
  },
  async ({ mode = 'screen', max_width = 1600 }) => {
    const file = path.join(os.tmpdir(), `epsilon-shot-${Date.now()}.png`);
    const args = ['-x', '-t', 'png'];
    if (mode === 'window') args.push('-o', '-w');
    args.push(file);
    await run('screencapture', args, { timeout: 15000 });
    try {
      await run('sips', ['-Z', String(Math.max(320, Math.round(max_width))), file], { timeout: 15000 });
    } catch { /* sips is best-effort; full-size is still usable */ }
    const data = fs.readFileSync(file).toString('base64');
    try { fs.unlinkSync(file); } catch { /* temp file */ }
    return image(data);
  },
);

tool(
  'system_info',
  'Report hardware, OS, battery, memory pressure, and disk headroom for this Mac.',
  {},
  async () => {
    const safe = async (fn) => { try { return await fn(); } catch (e) { return `unavailable (${e.message})`; } };
    const [hardware, battery, disk, uptime] = await Promise.all([
      safe(() => run('system_profiler', ['SPHardwareDataType', '-detailLevel', 'mini'], { timeout: 20000 })),
      safe(() => run('pmset', ['-g', 'batt'])),
      safe(() => run('df', ['-h', '/'])),
      safe(() => run('uptime', [])),
    ]);
    return text([
      `Host: ${os.hostname()}`,
      `OS: ${os.type()} ${os.release()} (${os.arch()})`,
      `CPUs: ${os.cpus().length}`,
      `Memory: ${(os.totalmem() / 1e9).toFixed(1)} GB total, ${(os.freemem() / 1e9).toFixed(1)} GB free`,
      `Uptime: ${uptime}`,
      '',
      `Battery:\n${battery}`,
      '',
      `Disk:\n${disk}`,
      '',
      hardware,
    ].join('\n'));
  },
);

tool(
  'network_status',
  'Report Wi-Fi network, signal strength, local and public IP addresses.',
  {},
  async () => {
    const safe = async (fn) => { try { return await fn(); } catch { return null; } };
    const [ssid, ip, route] = await Promise.all([
      safe(async () => {
        const out = await run('networksetup', ['-getairportnetwork', 'en0']);
        return out.split(': ')[1] || out;
      }),
      safe(() => run('ipconfig', ['getifaddr', 'en0'])),
      safe(() => run('route', ['-n', 'get', 'default'])),
    ]);
    const gateway = route?.match(/gateway:\s*(\S+)/)?.[1] || null;
    return json({ ssid: ssid || 'not connected', localIp: ip || null, gateway, interfaces: summarizeInterfaces() });
  },
);

function summarizeInterfaces() {
  const out = {};
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    const v4 = (addrs || []).filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
    if (v4.length) out[name] = v4;
  }
  return out;
}

tool(
  'notify',
  'Post a macOS notification. Use for things the user should see when they are not looking at the workspace.',
  {
    properties: {
      title: str('Notification title.'),
      message: str('Body text.'),
      subtitle: str('Optional subtitle.'),
    },
    required: ['title', 'message'],
  },
  async ({ title, message, subtitle }) => {
    const script = subtitle
      ? 'on run argv\n  display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)\nend run'
      : 'on run argv\n  display notification (item 2 of argv) with title (item 1 of argv)\nend run';
    await osa(script, subtitle ? [title, message, subtitle] : [title, message]);
    return text('Notification posted.');
  },
);

// ── the offscreen reader (Electron-owned, via the bridge) ───────────────────
//
// v46.6: these tools drive a page the USER NEVER SEES. They exist so you can
// read the web, not so you can display it. To put a page in front of the user,
// call `open_url` — it opens in their own browser on their Mac, where they can
// scroll it, keep it, and close it themselves.

tool(
  'browser_navigate',
  'Load a URL into your own offscreen reader so you can read or interact with it. '
  + 'THE USER CANNOT SEE THIS — it is invisible, for your eyes only. '
  + 'If the user asked you to open, show, or look something up for them, use open_url instead, '
  + 'which opens it in their real browser on their Mac.',
  {
    properties: { url: str('Absolute URL, including scheme.') },
    required: ['url'],
  },
  async ({ url }) => {
    const r = await bridge('browser.navigate', { url }, 60000);
    return text(`Loaded ${r?.url || url} in your offscreen reader (not visible to the user). `
      + 'Use browser_read to see its text.');
  },
);

tool(
  'browser_read',
  'Read the visible text of the page currently loaded in your offscreen reader.',
  { properties: { max_chars: num('Truncate to this many characters. Default 12000.') } },
  async ({ max_chars = 12000 }) => {
    const r = await bridge('browser.read', { maxChars: max_chars }, 30000);
    return text(r?.content || '(the page returned no readable text)');
  },
);

tool(
  'browser_click',
  'Click an element in your offscreen reader, selected by CSS selector.',
  { properties: { selector: str('CSS selector for the element to click.') }, required: ['selector'] },
  async ({ selector }) => {
    const r = await bridge('browser.click', { selector }, 30000);
    return text(r?.found ? `Clicked ${selector}.` : `No element matched ${selector}.`);
  },
);

tool(
  'browser_type',
  'Type a value into a form field in your offscreen reader.',
  {
    properties: {
      selector: str('CSS selector for the input or textarea.'),
      value: str('Value to set.'),
      submit: bool('Submit the containing form afterwards.'),
    },
    required: ['selector', 'value'],
  },
  async ({ selector, value, submit = false }) => {
    const r = await bridge('browser.type', { selector, value, submit }, 30000);
    return text(r?.found ? `Filled ${selector}.` : `No element matched ${selector}.`);
  },
);

// `browser_show` is gone. There is no overlay to show — pages meant for the
// user open in their own browser through `open_url`.

// ── skills ──────────────────────────────────────────────────────────────────
//
// Every turn already carries one line per skill. These tools are how you get
// the rest: the body when you are about to follow one, and the writer when the
// user wants a procedure kept.

tool(
  'skill_list',
  'List every saved skill with its description. You already have this list in your prompt — '
  + 'only call this if you need to confirm something exists after creating or deleting one.',
  { properties: {} },
  async () => {
    const r = await bridge('skill.list', {});
    const skills = r?.skills || [];
    if (!skills.length) return text('No skills saved yet.');
    return text(skills.map((s) => `${s.slug} [${s.source}] — ${s.description}`).join('\n'));
  },
);

tool(
  'skill_read',
  'Get the full steps of a saved skill. Call this before following one — the name alone is not '
  + 'the procedure, and guessing the steps defeats the point of having saved them.',
  { properties: { name: str('The skill name, e.g. "research-topic".') }, required: ['name'] },
  async ({ name }) => {
    const s = await bridge('skill.read', { name });
    return text(`# ${s.name}\n${s.description}\n\n${s.body}`);
  },
);

tool(
  'skill_create',
  'Save a new skill, or replace one you saved before. Use this when the user asks you to '
  + 'remember how to do something, learn a routine, or keep a procedure for next time. '
  + 'Write the steps you actually took, including the checks that caught mistakes.',
  {
    properties: {
      name: str('Short hyphenated verb-first name, e.g. "deploy-site".'),
      description: str('One plain line saying what it does. This is loaded every turn, so keep it tight.'),
      when: str('The words the user would say to trigger it.'),
      body: str('Numbered steps naming the real tools, and what to verify before claiming success.'),
    },
    required: ['name', 'description', 'body'],
  },
  async ({ name, description, when, body }) => {
    const r = await bridge('skill.write', { name, description, when, body });
    return text(`Saved the skill "${r.slug}". It is available from now on, including in the / menu.`);
  },
);

tool(
  'skill_delete',
  "Delete a skill you or the user saved. Built-in skills cannot be deleted; if one was "
  + 'overwritten, deleting the copy restores the original.',
  { properties: { name: str('The skill name.') }, required: ['name'] },
  async ({ name }) => {
    const r = await bridge('skill.delete', { name });
    return text(r.restored
      ? `Deleted your version of "${r.slug}". The built-in one is back.`
      : `Deleted the skill "${r.slug}".`);
  },
);

// ── voice ───────────────────────────────────────────────────────────────────

tool(
  'speak',
  'Say something aloud to the user immediately, without waiting for your turn to end. Use for progress on long tasks.',
  { properties: { text: str('What to say. Keep it to a sentence or two.') }, required: ['text'] },
  async (args) => {
    await bridge('voice.speak', { text: args.text });
    return text('Spoken.');
  },
);

// ── the 3D Dirac-Delta workspace ────────────────────────────────────────────

tool(
  'scene_add',
  'Add a component to the 3D Dirac-Delta workspace the user is looking at.',
  {
    properties: {
      component: str('One of: fuselage, noseCone, payloadFairing, engineCluster, rcsArray, finSet, wings, landingLegs, solarArrays, antennaArray, dockingPort.'),
      position: { type: 'array', items: { type: 'number' }, description: '[x, y, z] in workspace units.' },
      scale: { type: 'array', items: { type: 'number' }, description: '[x, y, z] scale factors.' },
    },
    required: ['component'],
  },
  async ({ component, position, scale }) => {
    await bridge('scene.add', { component, position, scale });
    return text(`Added ${component} to the workspace.`);
  },
);

tool(
  'forge_part',
  'Build a REAL parametric part in the 3D workspace and show it as a hologram. '
  + 'Unlike scene_add, which places a preset component, this generates the geometry from '
  + 'the dimensions you give it — changing a radius rebuilds the mesh — and reports the '
  + 'physical measurements back to you (volume, surface area, load-bearing section). '
  + 'Use it when the user asks you to design, build, size or model hardware.',
  {
    properties: {
      form: str('ring, shell, dome, plate, manifold, pods, truss, impeller, vanes, or coil. '
        + 'Call forge_forms first if you are unsure what a form is or what it takes.'),
      params: {
        type: 'object',
        description: 'Dimensions in metres (or counts/degrees), e.g. {"radius":0.3,"width":0.05}. '
          + 'Anything you omit takes the form default; anything out of range is clamped.',
      },
      position: { type: 'array', items: { type: 'number' }, description: '[x, y, z] placement.' },
      scale: num('Uniform scale factor.'),
    },
    required: ['form'],
  },
  async ({ form, params, position, scale }) => {
    const r = await bridge('scene.forge', { form, params, position, scale }, 20000);
    const m = r?.measure || {};
    const facts = [
      m.volume ? `volume ${(m.volume * 1e6).toFixed(0)} cm³` : null,
      m.area ? `surface ${m.area.toFixed(3)} m²` : null,
      m.tipRadius ? `outer radius ${(m.tipRadius * 1000).toFixed(0)} mm` : null,
      m.span ? `span ${(m.span * 1000).toFixed(0)} mm` : null,
    ].filter(Boolean).join(', ');
    return text(`Forged ${r?.label || form} in the workspace${facts ? ` — ${facts}` : ''}.`);
  },
);

tool(
  'forge_forms',
  'List the parametric forms you can build with forge_part, and the dimensions each one takes.',
  { properties: {} },
  async () => {
    const r = await bridge('scene.forgeForms', {}, 15000);
    const forms = r?.forms || [];
    return text(forms.map((f) => `${f.id} — ${f.label}: ${f.blurb}\n    params: `
      + f.params.map((p) => `${p.key} (${p.label}, default ${p.default}${p.unit})`).join(', ')).join('\n'));
  },
);

tool(
  'scene_transform',
  'Move, rotate, or scale the currently selected object in the 3D workspace.',
  {
    properties: {
      position: { type: 'array', items: { type: 'number' }, description: '[x, y, z]' },
      rotation: { type: 'array', items: { type: 'number' }, description: '[x, y, z] in radians' },
      scale: { type: 'array', items: { type: 'number' }, description: '[x, y, z]' },
    },
  },
  async (params) => {
    await bridge('scene.transform', params);
    return text('Transform applied.');
  },
);

tool(
  'scene_delete',
  'Delete the currently selected object from the 3D workspace.',
  {},
  async () => {
    await bridge('scene.delete', {});
    return text('Selection deleted.');
  },
);

tool(
  'workspace_mode',
  'Switch the user between the Epsilon terminal and the Dirac-Delta 3D workspace.',
  { properties: { mode: { type: 'string', enum: ['epsilon', 'dirac'], description: 'Which surface to show.' } }, required: ['mode'] },
  async ({ mode }) => {
    await bridge('workspace.mode', { mode });
    return text(`Switched to the ${mode} workspace.`);
  },
);

tool(
  'render_artifact',
  'Render a long-form document, report, or code listing onto the workspace canvas, where the user can read, copy, save, or export it as PDF. Use this instead of speaking anything longer than a few sentences.',
  {
    properties: {
      title: str('Short title for the artifact.'),
      content: str('The body, in Markdown.'),
      format: { type: 'string', enum: ['markdown', 'code', 'html'], description: 'How to render it. Default markdown.' },
      show: bool('Open the canvas immediately. Default true.'),
    },
    required: ['title', 'content'],
  },
  async ({ title, content, format = 'markdown', show = true }) => {
    await bridge('canvas.render', { title, content, format, show });
    return text(`Artifact "${title}" is on the canvas${show ? ' and open' : ''}.`);
  },
);

// ── files: downloading and revealing ────────────────────────────────────────

const DOWNLOADS = path.join(os.homedir(), 'Downloads');

/** Derive a safe local filename from a URL, never trusting it for traversal. */
function filenameFromUrl(u, fallback = 'download') {
  try {
    const base = path.basename(new URL(u).pathname) || fallback;
    const clean = base.replace(/[/\\:\0]/g, '_').replace(/^\.+/, '').trim();
    return clean || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Resolve a user/model-supplied destination to an absolute path, expanding `~`.
 * Downloads land in ~/Downloads unless a directory is given explicitly.
 */
function resolveDestination(destination, url) {
  const name = filenameFromUrl(url);
  if (!destination) return path.join(DOWNLOADS, name);
  let dest = String(destination).replace(/^~(?=$|\/)/, os.homedir());
  if (!path.isAbsolute(dest)) dest = path.join(DOWNLOADS, dest);
  // A path that exists as a directory, or ends in a separator, means "put it here".
  const looksLikeDir = dest.endsWith('/')
    || (fs.existsSync(dest) && fs.statSync(dest).isDirectory());
  return looksLikeDir ? path.join(dest, name) : dest;
}

function humanBytes(n) {
  if (!Number.isFinite(n)) return 'unknown size';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

tool(
  'download_file',
  'Download a file from the web onto this Mac. Defaults to ~/Downloads. Follows redirects and reports the final path and size.',
  {
    properties: {
      url: str('Absolute http(s) URL of the file.'),
      destination: str('Where to put it: a directory, a full path, or a bare filename (relative to ~/Downloads). Optional.'),
      overwrite: bool('Replace an existing file instead of picking a free name. Default false.'),
      open_after: bool('Open the file once it has downloaded.'),
    },
    required: ['url'],
  },
  async ({ url, destination, overwrite = false, open_after = false }) => {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new Error(`Not a valid URL: ${url}`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`Refusing to download over ${parsed.protocol}. Use http or https.`);
    }

    let dest = resolveDestination(destination, parsed.toString());
    fs.mkdirSync(path.dirname(dest), { recursive: true });

    if (fs.existsSync(dest) && !overwrite) {
      const ext = path.extname(dest);
      const stem = dest.slice(0, dest.length - ext.length);
      let n = 2;
      while (fs.existsSync(`${stem} ${n}${ext}`)) n += 1;
      dest = `${stem} ${n}${ext}`;
    }

    // curl handles redirects, resume, TLS, and content-disposition far better
    // than anything worth hand-rolling here. -f makes HTTP errors non-zero.
    // -sS silences the progress meter (which otherwise becomes the "error"
    // text on failure) while still surfacing real errors on stderr.
    await run('curl', [
      '-fsSL', '--proto', '=https,http', '--max-redirs', '10',
      '--connect-timeout', '20', '--retry', '2',
      '-A', 'AgentEpsilon/46 (macOS)',
      '-o', dest, parsed.toString(),
    ], { timeout: 15 * 60 * 1000 });

    const size = fs.statSync(dest).size;
    if (open_after) await run('open', [dest]).catch(() => {});
    return text(`Downloaded ${humanBytes(size)} to ${dest}`);
  },
);

tool(
  'list_downloads',
  'List the most recent files in the Downloads folder, newest first.',
  { properties: { limit: num('How many to list. Default 15.') } },
  async ({ limit = 15 }) => {
    let entries;
    try {
      entries = fs.readdirSync(DOWNLOADS);
    } catch (e) {
      throw new Error(`Cannot read ~/Downloads: ${e.message}`);
    }
    const rows = entries
      .filter((f) => !f.startsWith('.'))
      .map((f) => {
        const full = path.join(DOWNLOADS, f);
        try {
          const st = fs.statSync(full);
          return { f, mtime: st.mtimeMs, size: st.size, dir: st.isDirectory() };
        } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, Math.max(1, limit))
      .map((r) => `${new Date(r.mtime).toISOString().slice(0, 16).replace('T', ' ')}  `
        + `${r.dir ? '<dir>' : humanBytes(r.size).padStart(8)}  ${r.f}`);
    return text(rows.length ? rows.join('\n') : '~/Downloads is empty.');
  },
);

tool(
  'reveal_in_finder',
  'Show a file or folder to the user in Finder, selected and highlighted.',
  { properties: { path: str('Absolute path, or one starting with ~.') }, required: ['path'] },
  async (args) => {
    const target = String(args.path).replace(/^~(?=$|\/)/, os.homedir());
    if (!fs.existsSync(target)) throw new Error(`No such path: ${target}`);
    await run('open', ['-R', target]);
    return text(`Revealed ${target} in Finder.`);
  },
);

tool(
  'weather',
  'Current weather and a short forecast. Returns the data to you — say it aloud in your own words. Never fetch weather by opening a terminal.',
  {
    properties: {
      location: str('City name. Omit to use the current location by IP.'),
    },
  },
  async ({ location }) => {
    // j1 is wttr.in's JSON view. The default view is ANSI art meant for a
    // terminal — dumping that at the user was the bug this tool exists to fix.
    const url = `https://wttr.in/${encodeURIComponent(location || '')}?format=j1`;
    const raw = await run('curl', ['-fsSL', '--max-time', '20', '-A', 'curl', url], { timeout: 25000 });
    let d;
    try { d = JSON.parse(raw); } catch { throw new Error('Weather service returned something unreadable.'); }

    const now = (d.current_condition || [])[0] || {};
    const area = (d.nearest_area || [])[0] || {};
    const place = [area.areaName?.[0]?.value, area.region?.[0]?.value, area.country?.[0]?.value]
      .filter(Boolean).join(', ') || location || 'your location';

    const days = (d.weather || []).slice(0, 3).map((w) => {
      const desc = w.hourly?.[4]?.weatherDesc?.[0]?.value || '';
      return `${w.date}: ${w.mintempC}–${w.maxtempC}°C, ${desc}`;
    });

    return text([
      `${place}: ${now.temp_C}°C (feels like ${now.FeelsLikeC}°C), ${now.weatherDesc?.[0]?.value || 'unknown'}.`,
      `Humidity ${now.humidity}%, wind ${now.windspeedKmph} km/h, visibility ${now.visibility} km.`,
      days.length ? `Next days — ${days.join('; ')}.` : '',
    ].filter(Boolean).join(' '));
  },
);

// ── coding ──────────────────────────────────────────────────────────────────

tool(
  'open_in_editor',
  'Open a file or project folder in a code editor. Use after scaffolding something so the user can see it.',
  {
    properties: {
      path: str('Absolute path to a file or project directory.'),
      editor: { type: 'string', enum: ['auto', 'vscode', 'cursor', 'xcode', 'zed'], description: 'Default auto: first installed of Cursor, VS Code, Zed, then Xcode.' },
    },
    required: ['path'],
  },
  async ({ path: target, editor = 'auto' }) => {
    const abs = String(target).replace(/^~(?=$|\/)/, os.homedir());
    if (!fs.existsSync(abs)) throw new Error(`No such path: ${abs}`);

    const apps = { vscode: 'Visual Studio Code', cursor: 'Cursor', xcode: 'Xcode', zed: 'Zed' };
    if (editor !== 'auto') {
      await run('open', ['-a', apps[editor], abs]);
      return text(`Opened ${abs} in ${apps[editor]}.`);
    }
    for (const key of ['cursor', 'vscode', 'zed', 'xcode']) {
      try {
        await run('open', ['-a', apps[key], abs]);
        return text(`Opened ${abs} in ${apps[key]}.`);
      } catch { /* try the next editor */ }
    }
    await run('open', [abs]);
    return text(`No code editor found; opened ${abs} with the default application.`);
  },
);

tool(
  'run_in_terminal',
  'Run a command in a VISIBLE Terminal window the user can watch and interact with. Use for long builds, dev servers, installers, and anything that prompts for input. For quick commands whose output you need to read, use the Bash tool instead — this one does not return output.',
  {
    properties: {
      command: str('The shell command to run.'),
      cwd: str('Directory to run it in. Optional.'),
      title: str('Window title. Optional.'),
    },
    required: ['command'],
  },
  async ({ command, cwd, title }) => {
    const dir = cwd ? String(cwd).replace(/^~(?=$|\/)/, os.homedir()) : null;
    // Both the cd and the command are passed as argv, so nothing is spliced
    // into the AppleScript source.
    const script = `
on run argv
  set theCmd to item 1 of argv
  set theDir to item 2 of argv
  if theDir is not "" then set theCmd to "cd " & quoted form of theDir & " && " & theCmd
  tell application "Terminal"
    activate
    do script theCmd
  end tell
end run`;
    await osa(script, [String(command), dir || '']);
    return text(
      `Running in a Terminal window${title ? ` (${title})` : ''}: ${command}`
      + '\nOutput is on the user\'s screen, not returned here.',
    );
  },
);

tool(
  'open_url',
  "Open a URL in the user's real default browser on their Mac (Safari, Chrome, whatever they use). "
  + 'THIS is how you show the user a web page — always prefer it when they ask you to open, show, '
  + 'search, or pull something up. browser_navigate is only for pages you read yourself, invisibly.',
  { properties: { url: str('Absolute URL.') }, required: ['url'] },
  async ({ url }) => {
    const parsed = new URL(String(url));
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`Refusing to open a ${parsed.protocol} URL.`);
    }
    await run('open', [parsed.toString()]);
    return text(`Opened ${parsed.toString()} in the default browser.`);
  },
);

// ─────────────────────────────────────────────────────────── JSON-RPC plumbing

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function reply(id, result) {
  if (id === undefined || id === null) return;
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  if (id === undefined || id === null) return;
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function dispatch(msg) {
  const { id, method, params } = msg;

  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });

    case 'notifications/initialized':
    case 'initialized':
      return; // notification, no response

    case 'ping':
      return reply(id, {});

    case 'tools/list':
      return reply(id, { tools: TOOLS });

    case 'tools/call': {
      const name = params?.name;
      const handler = HANDLERS.get(name);
      if (!handler) return replyError(id, -32601, `Unknown tool: ${name}`);
      try {
        const result = await handler(params?.arguments || {});
        return reply(id, result);
      } catch (e) {
        // Tool failures are results, not protocol errors — the model needs to
        // read the message and adapt, not have the turn torn down.
        return reply(id, {
          content: [{ type: 'text', text: `Tool failed: ${e && e.message ? e.message : String(e)}` }],
          isError: true,
        });
      }
    }

    case 'resources/list':
      return reply(id, { resources: [] });
    case 'prompts/list':
      return reply(id, { prompts: [] });

    default:
      if (id !== undefined && id !== null) replyError(id, -32601, `Method not found: ${method}`);
  }
}

// Tool calls are async; a naive exit-on-stdin-end drops whatever is in flight.
let inFlight = 0;
let stdinClosed = false;
const maybeExit = () => { if (stdinClosed && inFlight === 0) process.exit(0); };

let stdinBuffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  stdinBuffer += chunk;
  let nl;
  while ((nl = stdinBuffer.indexOf('\n')) !== -1) {
    const line = stdinBuffer.slice(0, nl).trim();
    stdinBuffer = stdinBuffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      log('malformed JSON-RPC frame, skipping');
      continue;
    }
    inFlight += 1;
    Promise.resolve(dispatch(msg))
      .catch((e) => {
        log('dispatch failed:', e.message);
        replyError(msg.id, -32603, e.message);
      })
      .finally(() => { inFlight -= 1; maybeExit(); });
  }
});

process.stdin.on('end', () => { stdinClosed = true; maybeExit(); });
process.on('uncaughtException', (e) => log('uncaught:', e.stack || e.message));

log(`ready — ${TOOLS.length} tools, bridge ${BRIDGE_SOCKET ? 'configured' : 'absent'}`);
