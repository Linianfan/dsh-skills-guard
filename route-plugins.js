import { loadConfig } from './lib/config.js';
import { routeTable, query, words, matches, eligible } from './lib/routing.js';

const table = routeTable('plugin-triggers.json', ({ routes, rules = {} }) => {
  if (!Array.isArray(routes) || !rules) throw new TypeError();
  const entries = routes.map(r => {
    const { id, owner, tools = [], keywords } = r;
    if (typeof owner !== 'string' || !owner.trim() || !Array.isArray(keywords)
        || !Array.isArray(tools) || !tools.every(t => typeof t === 'string')) throw new TypeError();
    return { id, owner, tools, triggers: words(keywords), anti: words(r.anti),
      needs: words(r.needs), strong: words(r.strong) };
  });
  return { entries, minHits: Math.max(1, Number(rules.minHits) || 1) };
});

export const __cacheSize = table.size;

export function matchPlugins(text, opts = {}) {
  const q = query(text);
  if (!q) return [];
  const data = table.load(opts.tablePath);
  if (!data) return [];
  const hits = [];
  for (const r of data.entries) {
    if (!eligible(q, r)) continue;
    const found = r.triggers.filter(w => matches(q, w));
    if (!found.length) continue;
    const keywords = found.filter(a => !found.some(b => b !== a && b.key.includes(a.key))).map(w => w.raw);
    if (keywords.length < data.minHits && !r.strong.some(w => matches(q, w))) continue;
    hits.push({ id: r.id, owner: r.owner, tools: [...r.tools], keywords, score: keywords.length });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 3);
}

export function routePluginHint(text, opts = {}) {
  const hits = matchPlugins(text, opts);
  if (!hits.length) return '';
  const cfg = opts.config || loadConfig(opts.configPath);
  const top = hits.map((h) =>
    `${h.owner}（命中：${h.keywords.slice(0, 4).join('、')}）→ 先用 ${h.tools.slice(0, 3).join(' / ')}`
  );
  const mapHint = cfg.pluginRoutingMapRef
    ? `动手前按 ${cfg.pluginRoutingMapRef} 选路；若确实不用某个命中项，在回复首行写「插件：无（<原因>）」。`
    : '优先使用命中工具执行；若不用请在回复首行写「插件：无（<原因>）」。';
  return `[plugin-route] 本轮命中插件：${top.join('；')}。 ${mapHint}`;
}
