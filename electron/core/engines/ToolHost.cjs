/**
 * ToolHost — the tools an engine can call, in OpenAI function-calling shape.
 *
 * Claude Code shipped its own Read/Write/Edit/Bash/Glob/Grep. Every other
 * engine gets nothing, so this supplies them, and additionally speaks MCP to
 * the existing `epsilon-desktop` server so the 31 desktop tools (apps,
 * keyboard, clipboard, browser, downloads, workspace) work identically no
 * matter which model is driving.
 *
 * One host is shared by all sessions on a given engine: the MCP server boots
 * once, not per agent.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const HOME = os.homedir();
const expand = (p) => (String(p).startsWith('~') ? path.join(HOME, String(p).slice(1)) : String(p));

// ───────────────────────────────────────────────────────── MCP stdio client

class McpClient {
  constructor({ command, args, env }) {
    this.spec = { command, args, env };
    this.proc = null;
    this.buffer = '';
    this.seq = 0;
    this.pending = new Map();
    this.tools = [];
  }

  async start() {
    if (this.proc) return this.tools;
    this.proc = spawn(this.spec.command, this.spec.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.spec.env },
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (c) => this._ingest(c));
    this.proc.stderr.on('data', (c) => {
      const t = String(c).trim();
      if (t) console.warn('[ToolHost:mcp]', t.slice(0, 200));
    });
    this.proc.on('exit', () => { this.proc = null; });

    await this._rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'epsilon-toolhost', version: '46.3.0' },
    });
    this._notify('notifications/initialized', {});
    const listed = await this._rpc('tools/list', {});
    this.tools = listed.tools || [];
    return this.tools;
  }

  stop() {
    try { this.proc?.kill('SIGTERM'); } catch { /* already gone */ }
    this.proc = null;
  }

  _ingest(chunk) {
    this.buffer += chunk;
    let nl;
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const p = this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); p(msg); }
    }
  }

  _notify(method, params) {
    try { this.proc?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`); } catch { /* gone */ }
  }

  _rpc(method, params, timeout = 120000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out`));
      }, timeout);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      try {
        this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (e) { clearTimeout(timer); reject(e); }
    });
  }

  call(name, args) {
    return this._rpc('tools/call', { name, arguments: args || {} });
  }
}

// ─────────────────────────────────────────────────────────── native tools

function sh(command, { cwd, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('/bin/bash', ['-lc', command], {
      cwd: cwd ? expand(cwd) : HOME,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, timeout);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      const body = [out.trim(), err.trim()].filter(Boolean).join('\n');
      resolve(code === 0
        ? (body || '(no output)')
        : `exit ${code}\n${body || '(no output)'}`);
    });
    child.on('error', (e) => { clearTimeout(timer); resolve(`failed: ${e.message}`); });
  });
}

const NATIVE = [
  {
    name: 'read_file',
    description: 'Read a text file from disk. Returns the contents with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or one starting with ~.' },
        limit: { type: 'number', description: 'Max lines to return. Default 400.' },
        offset: { type: 'number', description: '1-based line to start at.' },
      },
      required: ['path'],
    },
    async run({ path: p, limit = 400, offset = 1 }) {
      const abs = expand(p);
      const text = await fsp.readFile(abs, 'utf8');
      const lines = text.split('\n');
      const start = Math.max(0, offset - 1);
      const slice = lines.slice(start, start + limit);
      const numbered = slice.map((l, i) => `${String(start + i + 1).padStart(5)}  ${l}`).join('\n');
      const more = lines.length > start + slice.length
        ? `\n… ${lines.length - start - slice.length} more lines` : '';
      return numbered + more;
    },
  },
  {
    name: 'write_file',
    description: 'Create a file, or overwrite it entirely. Creates parent directories as needed.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string', description: 'Full file contents.' },
      },
      required: ['path', 'content'],
    },
    async run({ path: p, content }) {
      const abs = expand(p);
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, String(content ?? ''), 'utf8');
      return `Wrote ${Buffer.byteLength(String(content ?? ''))} bytes to ${abs}`;
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact string in a file. old_text must appear exactly once.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_text: { type: 'string' },
        new_text: { type: 'string' },
      },
      required: ['path', 'old_text', 'new_text'],
    },
    async run({ path: p, old_text, new_text }) {
      const abs = expand(p);
      const text = await fsp.readFile(abs, 'utf8');
      const n = text.split(old_text).length - 1;
      if (n === 0) throw new Error('old_text not found. Read the file and copy the exact text.');
      if (n > 1) throw new Error(`old_text appears ${n} times; include more context to make it unique.`);
      await fsp.writeFile(abs, text.replace(old_text, new_text), 'utf8');
      return `Edited ${abs}`;
    },
  },
  {
    name: 'list_dir',
    description: 'List the entries of a directory.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    async run({ path: p }) {
      const abs = expand(p);
      const items = await fsp.readdir(abs, { withFileTypes: true });
      return items.map((d) => (d.isDirectory() ? `${d.name}/` : d.name)).sort().join('\n') || '(empty)';
    },
  },
  {
    name: 'glob',
    description: 'Find files matching a glob pattern, newest first.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'e.g. **/*.ts' },
        path: { type: 'string', description: 'Directory to search. Defaults to home.' },
      },
      required: ['pattern'],
    },
    run({ pattern, path: p }) {
      const dir = expand(p || HOME);
      return sh(`find ${JSON.stringify(dir)} -path '*/node_modules' -prune -o -name ${JSON.stringify(pattern.split('/').pop())} -print 2>/dev/null | head -80`);
    },
  },
  {
    name: 'grep',
    description: 'Search file contents with a regular expression.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        path: { type: 'string' },
        glob: { type: 'string', description: 'Restrict to files matching this, e.g. *.js' },
      },
      required: ['pattern'],
    },
    run({ pattern, path: p, glob }) {
      const dir = expand(p || HOME);
      const inc = glob ? `--include=${JSON.stringify(glob)}` : '';
      return sh(`grep -rn --exclude-dir=node_modules --exclude-dir=.git ${inc} -E ${JSON.stringify(pattern)} ${JSON.stringify(dir)} 2>/dev/null | head -60`);
    },
  },
  {
    name: 'bash',
    description: 'Run a shell command and return its output. Use for builds, tests, git, package managers.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['command'],
    },
    run({ command, cwd }) { return sh(command, { cwd }); },
  },
];

// ─────────────────────────────────────────────────────────────── the host

class ToolHost {
  constructor({ mcp } = {}) {
    this.mcpSpec = mcp || null;
    this.mcp = null;
    this.schemas = [];
    this.started = false;
  }

  async start() {
    if (this.started) return this.schemas;
    this.started = true;

    const list = NATIVE.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));

    if (this.mcpSpec) {
      try {
        this.mcp = new McpClient(this.mcpSpec);
        const tools = await this.mcp.start();
        for (const t of tools) {
          list.push({
            type: 'function',
            function: {
              // Prefix so a desktop tool can never collide with a native one.
              name: `desktop_${t.name}`,
              description: t.description,
              parameters: t.inputSchema || { type: 'object', properties: {} },
            },
          });
        }
      } catch (e) {
        console.error('[ToolHost] desktop tools unavailable:', e.message);
      }
    }

    this.schemas = list;
    return list;
  }

  stop() { this.mcp?.stop(); this.started = false; }

  /**
   * Execute a tool. Never throws — a failure is a result the model must read
   * and adapt to, exactly as in Claude Code.
   * @returns {Promise<{text:string, isError:boolean}>}
   */
  async call(name, args) {
    try {
      if (name.startsWith('desktop_')) {
        if (!this.mcp) throw new Error('Desktop tools are not available.');
        const r = await this.mcp.call(name.slice('desktop_'.length), args);
        const text = (r.content || [])
          .map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
        return { text: text || '(done)', isError: Boolean(r.isError) };
      }
      const tool = NATIVE.find((t) => t.name === name);
      if (!tool) throw new Error(`Unknown tool: ${name}`);
      const out = await tool.run(args || {});
      return { text: String(out ?? '(done)'), isError: false };
    } catch (e) {
      return { text: `Tool failed: ${e && e.message ? e.message : String(e)}`, isError: true };
    }
  }
}

module.exports = { ToolHost, McpClient, NATIVE };
