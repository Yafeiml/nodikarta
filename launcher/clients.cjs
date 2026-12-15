'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { t } = require('./locale.cjs');

function clients() {
  const home = os.homedir();
  const data = process.platform === 'win32' ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.config');
  const code = path.join(data, 'Code', 'User');
  return [
    ['cursor', 'Cursor', home, '.cursor/mcp.json'],
    ['vscode', 'VS Code', code, 'mcp.json'],
    ['claude-desktop', 'Claude Desktop', data, 'Claude/claude_desktop_config.json'],
    ['windsurf', 'Windsurf', home, '.codeium/windsurf/mcp_config.json'],
    ['cline', 'Cline', code, 'globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json'],
    ['trae', 'Trae', data, 'Trae/User/mcp.json'],
    ['opencode', 'OpenCode', home, '.config/opencode/opencode.json'],
    ['codex', 'Codex', home, '.codex/config.toml']
  ].map(([id, name, base, file]) => ({
    id, name, format: id === 'codex' ? 'toml' : 'json', configPath: path.join(base, file)
  }));
}

function listClients() {
  return clients().map(client => ({ ...client, exists: fs.existsSync(client.configPath) }));
}

function checkPath(file) {
  const parents = [];
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) parents.push(dir);
  for (const part of [...parents.reverse(), file]) {
    const stat = fs.lstatSync(part, { throwIfNoEntry: false });
    if (!stat) return false;
    if (stat.isSymbolicLink() || (part === file ? !stat.isFile() : !stat.isDirectory()))
      throw Error(t('配置路径不能包含符号链接，目标必须是普通文件。', 'Use a regular config file with no symbolic links in its path.'));
  }
  return true;
}

// Use a fresh, private file for both destinations. In particular, never write
// through an existing backup or inherit its potentially wider permissions.
function replace(file, bytes, beforeRename = checkPath) {
  const tmp = path.join(path.dirname(file), '.nodicarta-' + randomUUID() + '.tmp');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    beforeRename(file);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !JSON.isRawJSON(value);

function mergeJson(id, text, command, args) {
  const invalid = () => Error(t('客户端 JSON 配置无效，请先修复原文件。', 'Invalid client JSON configuration. Repair the original file first.'));
  let config;
  try {
    // Preserve numeric settings exactly, including IDs outside the safe integer range.
    config = JSON.parse(text, (_key, value, context) =>
      typeof value === 'number' ? JSON.rawJSON(context.source) : value);
  }
  catch { throw invalid(); } // Parse errors can contain excerpts of private settings.
  const key = id === 'vscode' ? 'servers' : id === 'opencode' ? 'mcp' : 'mcpServers';
  if (!object(config) || (Object.hasOwn(config, key) && !object(config[key]))) throw invalid();
  const servers = config[key] ??= {};
  const preview = id === 'opencode' ? { type: 'local', command: [command, ...args], enabled: true }
    : id === 'vscode' ? { type: 'stdio', command, args } : { command, args };
  if (isDeepStrictEqual(servers.nodicarta, preview)) return { preview };
  servers.nodicarta = preview;
  return { preview, content: JSON.stringify(config, null, 2) + '\n' };
}

const invalidToml = () => Error(t('无法安全识别 Codex TOML 配置，请先检查原文件。',
  'Cannot safely edit this Codex TOML configuration. Check the original file.'));
const quote = value => JSON.stringify(value).replace(/\x7f/g, '\\u007f');

function compactString(raw) {
  if (raw.startsWith("'")) return quote(raw.slice(1, -1));
  // Normalize escaped characters in quoted table names and executable paths.
  return raw.replace(/\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}|x[\da-fA-F]{2}|.)/g, escape => {
    if (escape.length === 2) return escape;
    const point = parseInt(escape.slice(2), 16);
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) throw invalidToml();
    return quote(String.fromCodePoint(point)).slice(1, -1);
  });
}

// Split logical statements, not physical lines. A line resembling a table
// inside a multiline string or array must never become a replacement boundary.
// Keep the original slices for output and compact only the comparison text.
function tomlStatements(text) {
  const result = [];
  let start = 0, depth = 0, code = '', comments = '';
  for (let i = 0; i < text.length;) {
    const ch = text[i++];
    if (ch === '#') {
      const eol = text.indexOf('\n', i);
      const end = eol < 0 ? text.length : eol;
      let from = i - 1;
      while (from > start && /[ \t]/.test(text[from - 1])) from--;
      comments += text.slice(from, end) + (eol < 0 ? '' : '\n');
      i = end;
    } else if (ch === '"' || ch === "'") {
      const first = i - 1;
      const triple = text.startsWith(ch.repeat(3), first);
      if (triple) i += 2;
      for (;;) {
        if (i >= text.length || (!triple && text[i] === '\n')) throw invalidToml();
        if (ch === '"' && text[i] === '\\') { i += 2; continue; }
        if (text[i++] !== ch) continue;
        if (!triple) break;
        if (text.startsWith(ch + ch, i)) {
          i += 2;
          // TOML allows one or two literal quote characters before the delimiter.
          for (let n = 0; n < 2 && text[i] === ch; n++) i++;
          break;
        }
      }
      const raw = text.slice(first, i);
      code += triple ? raw : compactString(raw);
    } else if (ch === '\n' && !depth) {
      result.push({ raw: text.slice(start, i), code, comments });
      start = i;
      code = comments = '';
    } else if (!/\s/.test(ch)) {
      if (ch === '[' || ch === '{') depth++;
      if ((ch === ']' || ch === '}') && --depth < 0) throw invalidToml();
      code += ch;
    }
  }
  if (depth) throw invalidToml();
  if (start < text.length) result.push({ raw: text.slice(start), code, comments });
  return result;
}

function findServerTable(lines) {
  let section = '', start = -1;
  for (const [index, { code }] of lines.entries()) {
    const key = code.split('=', 1)[0].replace(/"(mcp_servers|nodicarta)"/g, '$1');
    if (code.startsWith('[')) {
      section = key;
      if (section === '[[mcp_servers]]' || section === '[[mcp_servers.nodicarta]]') throw invalidToml();
      if (section !== '[mcp_servers.nodicarta]') continue;
      if (start !== -1) throw invalidToml();
      start = index;
    } else if ((!section && /^mcp_servers($|\.nodicarta($|\.))/.test(key)) ||
        (section === '[mcp_servers]' && /^nodicarta($|\.)/.test(key))) {
      // Appending a table over an inline or dotted declaration creates invalid TOML.
      throw invalidToml();
    }
  }
  return start;
}

function mergeToml(text, command, args) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const header = '[mcp_servers.nodicarta]';
  const pending = new Map([
    ['command', 'command = ' + quote(command)],
    ['args', 'args = [' + args.map(quote).join(', ') + ']']
  ]);
  const preview = [header, ...pending.values()].join(eol);
  const lines = tomlStatements(text);
  const start = findServerTable(lines);
  if (start < 0) {
    const gap = !text ? '' : text.endsWith('\n') ? eol : eol + eol;
    return { preview, content: text + gap + preview + eol };
  }
  let end = start + 1;
  while (end < lines.length && !lines[end].code.startsWith('[')) end++;
  const body = lines.slice(start + 1, end);
  const keys = body.filter(line => line.code).map(line =>
    line.code.replace(/^"(command|args)"=/, '$1=').replace(/,\]$/, ']'));
  if (keys.length === 2 && keys.includes('command=' + quote(command)) &&
      keys.includes('args=[' + args.map(quote).join(',') + ']')) return { preview };

  const prefix = lines.slice(0, start + 1).map(line => line.raw).join('');
  // Replace keys in place so explanatory comments stay next to their settings.
  const preserved = body.map(({ code, raw, comments }) => {
    if (!code) return raw;
    const key = /^"?(command|args)"?=/.exec(code)?.[1];
    if (!pending.has(key)) return comments;
    const value = pending.get(key);
    pending.delete(key);
    return raw.match(/^[ \t]*/)[0] + value + (comments || eol);
  }).join('');
  const missing = Array.from(pending.values(), value => value + eol).join('');
  const suffix = lines.slice(end).map(line => line.raw).join('');
  return { preview, content: prefix + (prefix.endsWith('\n') ? '' : eol) +
    missing + preserved + suffix };
}

function installClient(id, { configPath, dryRun = false, cliRealPath = fs.realpathSync.native(require.resolve('./cli.cjs')) } = {}) {
  const client = clients().find(item => item.id === id);
  if (!client) throw Error(t('未知客户端。请运行 ndct setup --client list。', 'Unknown client. Run ndct setup --client list.'));
  const { name, format } = client;
  configPath = path.resolve(configPath ?? client.configPath);
  const command = process.execPath, args = [cliRealPath, 'mcp'];
  if ([command, cliRealPath].some(value => /nc[mlfiu]_[a-f0-9]{64}/i.test(value)))
    throw Error(t('启动器路径中不能包含凭据。', 'Launcher paths must not contain credentials.'));

  const original = checkPath(configPath) ? fs.readFileSync(configPath) : undefined;
  let text = format === 'json' ? '{}' : '';
  if (original) {
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original); }
    catch { throw Error(t('客户端配置不是有效的 UTF-8 文件。', 'Client configuration is not valid UTF-8.')); }
  }
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  text = text.slice(bom.length);
  const { preview, content } = format === 'toml' ? mergeToml(text, command, args) : mergeJson(id, text, command, args);
  const action = content === undefined ? 'unchanged' : original ? 'updated' : 'created';
  const result = { client: id, name, format, configPath, action };
  if (content === undefined) return dryRun ? { ...result, preview } : result;
  const backupPath = configPath + '.nodicarta.bak';
  if (original) checkPath(backupPath);
  if (dryRun) return { ...result, preview };

  function assertCurrent() {
    if (checkPath(configPath) !== Boolean(original) || (original && !fs.readFileSync(configPath).equals(original)))
      throw Error(t('配置在安装期间已变更，请重试。', 'Configuration changed during installation. Retry setup.'));
  }
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  assertCurrent();
  if (original) {
    replace(backupPath, original);
    result.backupPath = backupPath;
  }
  replace(configPath, bom + content, assertCurrent);
  return result;
}

module.exports = { listClients, installClient };
