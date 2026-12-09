/**
 * PolicyEngine — what Epsilon is allowed to do.
 *
 * v45 handed model output straight to exec() and told the model in its system
 * prompt not to ask permission. This replaces that with an explicit tier table
 * translated into Claude Code's own permission flags, so the gate is enforced
 * by the harness rather than by the model's cooperation.
 *
 * v46.1: `sovereign` is the default. The owner asked for full control, so
 * nothing is withheld — Epsilon can write code, run builds, install packages,
 * download files, and drive the machine without prompting. The narrower modes
 * remain one command away (`/policy guarded`, `/policy readonly`) for when you
 * want a leash, and the HUD always shows which mode is live.
 *
 * See docs/ADR-002-credentials-and-trust.md and ADR-003-full-control.md.
 */

const os = require('os');
const path = require('path');

const MCP = 'mcp__epsilon-desktop__';

/** Tool name → risk tier. */
const TIERS = {
  read: [
    'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'NotebookRead', 'TodoWrite', 'Task',
    `${MCP}list_apps`, `${MCP}list_windows`, `${MCP}clipboard_read`, `${MCP}screenshot`,
    `${MCP}system_info`, `${MCP}network_status`, `${MCP}browser_read`, `${MCP}list_downloads`,
    `${MCP}weather`,
  ],
  write: [
    'Write', 'Edit', 'NotebookEdit',
    `${MCP}clipboard_write`, `${MCP}render_artifact`,
    `${MCP}scene_add`, `${MCP}scene_transform`, `${MCP}scene_delete`,
    `${MCP}workspace_mode`, `${MCP}speak`, `${MCP}notify`,
    `${MCP}download_file`, `${MCP}reveal_in_finder`,
  ],
  act: [
    `${MCP}open_app`, `${MCP}focus_app`, `${MCP}open_url`, `${MCP}open_in_editor`,
    `${MCP}browser_navigate`, `${MCP}browser_click`, `${MCP}browser_type`,
    `${MCP}type_text`, `${MCP}press_key`, `${MCP}click`,
  ],
  dangerous: [
    'Bash', 'BashOutput', 'KillShell',
    `${MCP}close_app`, `${MCP}run_in_terminal`,
  ],
};

/**
 * Shell commands read-only enough to run unattended in `guarded` mode.
 * `sovereign` needs no such list — it allows Bash outright.
 */
const SAFE_BASH = [
  'Bash(git status:*)', 'Bash(git log:*)', 'Bash(git diff:*)', 'Bash(git branch:*)',
  'Bash(ls:*)', 'Bash(pwd)', 'Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)',
  'Bash(wc:*)', 'Bash(which:*)', 'Bash(date)', 'Bash(whoami)', 'Bash(uname:*)',
  'Bash(df:*)', 'Bash(du:*)', 'Bash(ps:*)', 'Bash(echo:*)',
  'Bash(node --version)', 'Bash(npm --version)', 'Bash(python3 --version)',
];

const ALL_TOOLS = [...TIERS.read, ...TIERS.write, ...TIERS.act, ...TIERS.dangerous];

const MODES = {
  /** Read the world, speak, and drive the workspace. Never touches disk or shell. */
  readonly: {
    permissionMode: 'manual',
    allow: [...TIERS.read, `${MCP}speak`, `${MCP}notify`, `${MCP}render_artifact`, `${MCP}workspace_mode`],
    deny: [...TIERS.dangerous, 'Write', 'Edit', 'NotebookEdit'],
    scope: 'workspace',
  },
  /** Full desktop reach; arbitrary shell and quitting apps are blocked. */
  guarded: {
    permissionMode: 'acceptEdits',
    allow: [...TIERS.read, ...TIERS.write, ...TIERS.act, ...SAFE_BASH],
    deny: [],
    scope: 'workspace',
  },
  /**
   * Full control — the default. Every tool, every directory, no prompts.
   * This is a genuine root-of-trust: Epsilon can do anything you could do at
   * a terminal on this account.
   */
  sovereign: {
    permissionMode: 'bypassPermissions',
    allow: ALL_TOOLS,
    deny: [],
    scope: 'machine',
  },
};

/** Directories Epsilon can reach in `machine` scope. */
function machineRoots() {
  const home = os.homedir();
  return [
    home,
    '/tmp',
    ...['Developer', 'Projects', 'Code', 'src', 'AG', 'Downloads', 'Documents', 'Desktop']
      .map((d) => path.join(home, d)),
  ];
}

class PolicyEngine {
  constructor(mode = 'sovereign') {
    this.mode = MODES[mode] ? mode : 'sovereign';
    this.workspaceRoots = [];
  }

  setMode(mode) {
    if (!MODES[mode]) throw new Error(`Unknown policy mode: ${mode}`);
    this.mode = mode;
    return this.describe();
  }

  addWorkspaceRoot(dir) {
    if (dir && !this.workspaceRoots.includes(dir)) this.workspaceRoots.push(dir);
    return this;
  }

  /** Every directory the current mode may touch. */
  effectiveRoots() {
    const fsmod = require('fs');
    const roots = MODES[this.mode].scope === 'machine'
      ? [...machineRoots(), ...this.workspaceRoots]
      : [...this.workspaceRoots];
    // --add-dir rejects paths that don't exist, which would abort the launch.
    return [...new Set(roots)].filter((d) => {
      try { return fsmod.statSync(d).isDirectory(); } catch { return false; }
    });
  }

  /** Flags for ClaudeCodeSession. */
  toSessionPolicy() {
    const m = MODES[this.mode];
    return {
      permissionMode: m.permissionMode,
      // In sovereign mode bypassPermissions already clears everything; sending
      // a finite allowlist alongside it only risks capping tools we forgot to
      // enumerate (including any third-party MCP server the user installs).
      allowedTools: this.mode === 'sovereign' ? [] : m.allow,
      disallowedTools: m.deny,
      additionalDirs: this.effectiveRoots(),
    };
  }

  /** Renderer-safe summary for the HUD. */
  describe() {
    const m = MODES[this.mode];
    return {
      mode: this.mode,
      available: Object.keys(MODES),
      permissionMode: m.permissionMode,
      scope: m.scope,
      roots: this.effectiveRoots(),
      unrestricted: this.mode === 'sovereign',
      summary: {
        readonly: 'Observes and speaks. Cannot write files or run commands.',
        guarded: 'Full desktop control. Arbitrary shell and quitting apps are blocked; '
          + 'read-only shell commands are allowed.',
        sovereign: 'Full control. Every tool, every directory, no prompts — Epsilon can do '
          + 'anything you could do at a terminal on this account.',
      }[this.mode],
    };
  }

  static tierOf(toolName) {
    for (const [tier, names] of Object.entries(TIERS)) {
      if (names.includes(toolName)) return tier;
    }
    return toolName.startsWith('mcp__') ? 'act' : 'dangerous';
  }
}

module.exports = { PolicyEngine, TIERS, MODES, machineRoots };
