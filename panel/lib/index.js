import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'dsh-test-pilot-panel';
export const inject = ['connection'];

const ROUTE = '/api/dsh-test-pilot-panel/config';
const BLOCK_ID = 'dsh-test-pilot';
const RUNNERS = ['auto', 'npm', 'pytest', 'jest', 'vitest', 'go', 'rust', 'tap', 'tsc', 'deno'];
const HEADER = '# Test Pilot 设置（由 Test Pilot 面板写入，保存后几秒生效）';

const DEFAULTS = {
  enabled: true,
  runScope: 'auto',
  runner: 'npm',
  command: '',
  cwd: '',
  timeoutMs: 120000,
};

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: HEADERS });
}

function profilesRoot() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'profiles');
}

async function findPatchFile() {
  const root = profilesRoot();
  let entries = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const hits = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, 'cordis.patch.yml');
    try {
      const text = await fs.readFile(file, 'utf8');
      if (new RegExp('^-\\s*id:\\s*' + BLOCK_ID + '\\s*$', 'm').test(text)) hits.push(file);
    } catch { void 0; }
  }
  hits.sort((a, b) => (a.includes(`${path.sep}desktop${path.sep}`) ? -1 : 0) - (b.includes(`${path.sep}desktop${path.sep}`) ? -1 : 0));
  if (hits.length) return hits[0];
  const fallback = path.join(root, 'desktop', 'cordis.patch.yml');
  try {
    await fs.access(fallback);
    return fallback;
  } catch {
    return null;
  }
}

function findBlockRange(lines) {
  const start = lines.findIndex((line) => new RegExp('^-\\s*id:\\s*' + BLOCK_ID + '\\s*$').test(line));
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^-/.test(lines[index])) { end = index; break; }
  }
  return { start, end };
}

function unquote(value) {
  const text = String(value == null ? '' : value).trim();
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1);
  }
  return text;
}

function parseBlock(text) {
  const values = { ...DEFAULTS };
  const lines = String(text || '').split(/\r?\n/);
  const range = findBlockRange(lines);
  if (!range) return values;
  for (let index = range.start + 1; index < range.end; index += 1) {
    const match = /^\s+([A-Za-z]+)\s*:\s*(.*)$/.exec(lines[index]);
    if (!match) continue;
    const key = match[1];
    if (key === 'config' || !(key in values)) continue;
    const raw = match[2];
    if (key === 'enabled') values.enabled = unquote(raw) !== 'false';
    else if (key === 'timeoutMs') {
      const number = Number(unquote(raw));
      values.timeoutMs = Number.isFinite(number) && number > 0 ? Math.floor(number) : DEFAULTS.timeoutMs;
    } else values[key] = unquote(raw);
  }
  return values;
}

function quote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, "''")}'`;
}

function renderBlock(values) {
  return [
    HEADER,
    `- id: ${BLOCK_ID}`,
    '  config:',
    `    enabled: ${values.enabled ? 'true' : 'false'}`,
    `    runScope: ${values.runScope}`,
    `    runner: ${values.runner}`,
    `    command: ${quote(values.command)}`,
    `    cwd: ${quote(values.cwd)}`,
    `    timeoutMs: ${values.timeoutMs}`,
  ].join('\n');
}

function validate(input) {
  const values = {
    enabled: String(input.enabled ?? '') !== 'false',
    runScope: String(input.runScope || 'auto') === 'full' ? 'full' : 'auto',
    runner: String(input.runner || 'npm').toLowerCase(),
    command: String(input.command || '').trim(),
    cwd: String(input.cwd || '').trim(),
    timeoutMs: Math.floor(Number(input.timeoutMs) || 0),
  };
  if (!RUNNERS.includes(values.runner)) return { ok: false, error: `不支持的运行器：${values.runner}` };
  if (/[;&|<>$()`]/.test(values.command)) return { ok: false, error: '命令里不能出现 ; & | < > $ ( ) 或反引号' };
  if (values.command.includes('\\')) return { ok: false, error: '命令里请用正斜杠 / ，反斜杠会被插件当转义符吃掉' };
  if (!values.timeoutMs || values.timeoutMs < 1000 || values.timeoutMs > 3600000) return { ok: false, error: '超时要在 1000 到 3600000 毫秒之间' };
  if (values.cwd && !/^[A-Za-z]:[\\/]/.test(values.cwd) && !values.cwd.startsWith('/')) return { ok: false, error: '工作区目录要写绝对路径' };
  return { ok: true, values };
}

async function save(file, values) {
  const text = await fs.readFile(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const range = findBlockRange(lines);
  const block = renderBlock(values).split('\n');
  if (range) {
    lines.splice(range.start, range.end - range.start, ...block);
  } else {
    if (lines.length && lines[lines.length - 1].trim()) lines.push('');
    lines.push(...block, '');
  }
  await fs.writeFile(file, lines.join('\n'), 'utf8');
}

async function handler(request) {
  try {
    const url = new URL(request.url);
    const file = await findPatchFile();
    if (!file) return json({ ok: false, error: '找不到 profiles/*/cordis.patch.yml' }, 500);
    if (url.searchParams.get('save') === '1') {
      const checked = validate(Object.fromEntries(url.searchParams));
      if (!checked.ok) return json({ ok: false, error: checked.error }, 400);
      await save(file, checked.values);
      return json({ ok: true, values: checked.values, file });
    }
    const text = await fs.readFile(file, 'utf8');
    return json({ ok: true, values: parseBlock(text), file });
  } catch (error) {
    return json({ ok: false, error: String(error && error.message ? error.message : error) }, 500);
  }
}

export function apply(ctx) {
  const connection = ctx?.connection;
  if (!connection || typeof connection.fetch?.register !== 'function') {
    try { ctx?.logger?.warn?.('dsh-test-pilot-panel: connection.fetch is unavailable'); } catch { void 0; }
    return;
  }
  const register = (route, extra = {}) => () => connection.fetch.register({
    path: route,
    methods: ['GET'],
    fetch: handler,
    ...extra,
  });
  const routes = [
    [ROUTE, { requestBody: 'buffered' }],
    ['/api/dsh-test-pilot-panel/settings', {}],
  ];
  for (const [route, extra] of routes) {
    try {
      if (typeof ctx.effect === 'function') ctx.effect(register(route, extra), 'dsh-test-pilot-panel: config endpoint ' + route);
      else register(route, extra)();
    } catch (error) {
      try { ctx?.logger?.warn?.('dsh-test-pilot-panel: could not register endpoint ' + route, error); } catch { void 0; }
    }
  }
}
