import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './lib/config.js';

function defaultPluginTablePath() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'plugin-triggers.json');
}

const CACHE_MAX = 8;
const cache = new Map();

function load(tablePath = defaultPluginTablePath()) {
  const c = cache.get(tablePath);
  try {
    const st = fs.statSync(tablePath);
    if (c && st.mtimeMs === c.mtime) return c.data;
    const data = JSON.parse(fs.readFileSync(tablePath, 'utf8'));
    cache.delete(tablePath);
    cache.set(tablePath, { mtime: st.mtimeMs, data });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return data;
  } catch {
    return (c && c.data) || { routes: [] };
  }
}

const SKIP = [
  /^可能相关的记忆/,
  /^===== 长期记忆/,
  /^【现在的状态】/,
  /^Current runtime/,
  /^\[skills-guard\]/,
  /^\[plugin-route\]/,
  /^\[skill-route\]/,
  /^\[dsh-route\]/,
];

const KW_ASCII = /^[a-z0-9 .+#_-]+$/;
function kwMatch(low, raw) {
  const k = String(raw || '').toLowerCase().trim();
  if (!k) return false;
  if (KW_ASCII.test(k) && k.length <= 6) {
    const esc = k.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    return new RegExp('(^|[^a-z0-9])' + esc + '($|[^a-z0-9])').test(low);
  }
  return low.includes(k);
}

export function __cacheSize() {
  return cache.size;
}

export function routePluginHint(text, opts = {}) {
  if (typeof text !== 'string' || !text) return '';
  if (SKIP.some((r) => r.test(text))) return '';
  const c = load(opts.tablePath || defaultPluginTablePath());
  const cfg = opts.config || loadConfig(opts.configPath);
  const low = text.toLowerCase();
  const minHits = Number(c.rules && typeof c.rules.minHits === 'number' ? c.rules.minHits : 1);
  const hits = [];
  for (const r of c.routes || []) {
    if (!r || typeof r !== 'object') continue;
    if (Array.isArray(r.anti) && r.anti.some((a) => kwMatch(low, a))) continue;
    const kw = (r.keywords || []).filter((k) => kwMatch(low, k));
    if (!kw.length) continue;
    const needs = r.needs || [];
    if (needs.length && !needs.some((n) => kwMatch(low, n))) continue;
    const strong = (r.strong || []).some((k) => kwMatch(low, k));
    if (kw.length < minHits && !strong) continue;
    hits.push({ owner: r.owner, tools: r.tools || [], kw, score: kw.length });
  }
  if (!hits.length) return '';
  hits.sort((a, b) => b.score - a.score);
  const top = hits.slice(0, 3).map((h) =>
    `${h.owner}（命中：${h.kw.slice(0, 4).join('、')}）→ 先用 ${h.tools.slice(0, 3).join(' / ')}`
  );
  const mapHint = cfg.pluginRoutingMapRef
    ? `动手前按 ${cfg.pluginRoutingMapRef} 选路；若确实不用某个命中项，在回复首行写「插件：无（<原因>）」。`
    : '优先使用命中工具执行；若不用请在回复首行写「插件：无（<原因>）」。';
  return `[plugin-route] 本轮命中插件：${top.join('；')}。 ${mapHint}`;
}
