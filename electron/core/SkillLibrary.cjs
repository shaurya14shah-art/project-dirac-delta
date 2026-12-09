/**
 * SkillLibrary — reusable procedures Epsilon can write, keep, and follow.
 *
 * A skill is a folder holding one `SKILL.md`:
 *
 *     ---
 *     name: research-topic
 *     description: Research something on the web and say what it found
 *     when: the user asks you to look up, research, or find out about anything
 *     ---
 *     1. desktop_browser_navigate to a search URL for the topic
 *     2. desktop_browser_read, follow the best two results the same way
 *     3. Say the answer in two sentences. Offer desktop_open_url if they want the page.
 *
 * The token discipline is the whole point. Every turn carries only the
 * `name — description` line for each skill, which is roughly fifteen tokens
 * apiece; the body is pulled with `skill_read` and only when a skill is
 * actually going to be used. Loading every body into every prompt would cost
 * more than the skills save.
 *
 * Two sources, one namespace:
 *   • built-in — ships inside the app, read-only, always present
 *   • user     — written to userData at runtime, editable, wins on name clash
 *
 * A skill is data, not code. Nothing here executes anything; the body is text
 * the model reads. That keeps "Epsilon wrote itself a new skill" from meaning
 * "Epsilon wrote itself new privileges" — a skill can only ask for tools the
 * policy already allows.
 */
const fs = require('fs');
const path = require('path');

const SLUG = /^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/;

/** Parse the `---` frontmatter block. A deliberately small YAML subset. */
function parse(text, fallbackName) {
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/.exec(text);
  if (!m) return { name: fallbackName, description: '', when: '', body: text.trim() };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([a-zA-Z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return {
    name: meta.name || fallbackName,
    description: meta.description || '',
    when: meta.when || meta.when_to_use || '',
    body: (m[2] || '').trim(),
  };
}

function serialize({ name, description, when, body }) {
  const head = ['---', `name: ${name}`, `description: ${description}`];
  if (when) head.push(`when: ${when}`);
  head.push('---', '');
  return `${head.join('\n')}\n${String(body).trim()}\n`;
}

class SkillLibrary {
  /**
   * @param {object} o
   * @param {string} o.userDir     writable root (userData/skills)
   * @param {string} [o.builtinDir] packaged root (electron/skills)
   */
  constructor({ userDir, builtinDir }) {
    this.userDir = userDir;
    this.builtinDir = builtinDir;
    try { fs.mkdirSync(this.userDir, { recursive: true }); } catch { /* non-fatal */ }
  }

  _scan(dir, source) {
    const out = [];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const file = path.join(dir, e.name, 'SKILL.md');
      let raw;
      try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const parsed = parse(raw, e.name);
      out.push({ ...parsed, slug: e.name, source, path: file });
    }
    return out;
  }

  /** Every skill, metadata only. A user skill shadows a built-in of the same slug. */
  list() {
    const byslug = new Map();
    for (const s of this._scan(this.builtinDir, 'built-in')) byslug.set(s.slug, s);
    for (const s of this._scan(this.userDir, 'user')) byslug.set(s.slug, s);
    return [...byslug.values()]
      .map(({ body, ...meta }) => ({ ...meta, lines: body.split('\n').length }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }

  /** One skill including its body. Accepts the slug or the display name. */
  read(nameOrSlug) {
    const want = String(nameOrSlug || '').trim().toLowerCase().replace(/\s+/g, '-');
    for (const dir of [this.userDir, this.builtinDir]) {
      if (!dir) continue;
      const file = path.join(dir, want, 'SKILL.md');
      try {
        return { ...parse(fs.readFileSync(file, 'utf8'), want), slug: want, path: file,
          source: dir === this.userDir ? 'user' : 'built-in' };
      } catch { /* try the next root */ }
    }
    // Fall back to a name match, since the model may quote the display name.
    const hit = this.list().find((s) => s.name.toLowerCase() === want || s.slug === want);
    if (!hit) return null;
    try {
      return { ...parse(fs.readFileSync(hit.path, 'utf8'), hit.slug), slug: hit.slug,
        path: hit.path, source: hit.source };
    } catch { return null; }
  }

  /**
   * Create or replace a user skill. Built-ins are never touched — writing to a
   * built-in slug shadows it instead, so the original can always be restored by
   * deleting the copy.
   */
  write({ name, description, when, body }) {
    const slug = String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!SLUG.test(slug)) {
      throw new Error('A skill name must be 2-50 characters of letters, numbers and hyphens.');
    }
    if (!description || !String(description).trim()) {
      throw new Error('A skill needs a description — it is the only part loaded every turn.');
    }
    if (!body || !String(body).trim()) throw new Error('A skill needs a body: the steps to follow.');

    const dir = path.join(this.userDir, slug);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, serialize({
      name: slug,
      description: String(description).trim().replace(/\n+/g, ' '),
      when: String(when || '').trim().replace(/\n+/g, ' '),
      body,
    }), { mode: 0o600 });
    return { slug, path: file, source: 'user' };
  }

  /** Remove a user skill. A built-in of the same slug reappears underneath. */
  remove(nameOrSlug) {
    const slug = String(nameOrSlug || '').trim().toLowerCase().replace(/\s+/g, '-');
    const dir = path.join(this.userDir, slug);
    if (!fs.existsSync(path.join(dir, 'SKILL.md'))) {
      const builtin = this.builtinDir && fs.existsSync(path.join(this.builtinDir, slug, 'SKILL.md'));
      throw new Error(builtin
        ? `"${slug}" is built in and cannot be deleted.`
        : `No skill called "${slug}".`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    const restored = Boolean(this.builtinDir && fs.existsSync(path.join(this.builtinDir, slug, 'SKILL.md')));
    return { slug, restored };
  }

  /**
   * The block appended to every system prompt. One line per skill, capped, so
   * the cost of having skills at all stays roughly flat as the library grows.
   */
  catalogue(limit = 40) {
    const skills = this.list();
    if (!skills.length) return '';
    const lines = skills.slice(0, limit)
      .map((s) => `- ${s.slug}: ${s.description}${s.when ? ` (when: ${s.when})` : ''}`);
    const more = skills.length > limit ? `\n(+${skills.length - limit} more — skill_list shows all.)` : '';
    return `\nSKILLS — saved procedures you wrote or were given. When one matches what the user is
asking for, call skill_read to get its steps and follow them; do not guess the steps from the
name. When the user asks you to remember how to do something, save it with skill_create.
${lines.join('\n')}${more}\n`;
  }
}

module.exports = { SkillLibrary, parse, serialize };
