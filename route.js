import { loadConfig, DEFAULT_CONFIG } from './lib/config.js';
import { buildSkillInventory } from './lib/inventory.js';
import { routeTable, query, words, matches, eligible } from './lib/routing.js';

const table = routeTable('skill-triggers.json', ({ skills, rules = {} }) => {
  if (!skills || typeof skills !== 'object' || Array.isArray(skills) || !rules) throw new TypeError();
  if (rules.families != null) words(rules.families);
  if (rules.routers != null) words(rules.routers);
  const entries = Object.entries(skills).map(([name, entry]) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new TypeError();
    const { zh = [], en = [], w = 1, refOf, refPath } = entry;
    if ((refOf != null && typeof refOf !== 'string') || (refPath != null && typeof refPath !== 'string')) throw new TypeError();
    if (!Array.isArray(zh) || !Array.isArray(en) || !Number.isFinite(w)) throw new TypeError();
    const triggers = words([...zh, ...en]);
    for (const t of triggers) t.weight = w * (t.han ? t.key.length : t.key.split(' ').length * 2);
    return { name, target: refOf || name, refPath, triggers, anti: words(entry.anti), needs: words(entry.needs) };
  });
  return { rules, entries };
});

export const __cacheSize = table.size;

function prepare(data, cfg) {
  const { rules } = data;
  const families = rules.families ?? cfg.router?.families ?? DEFAULT_CONFIG.router.families;
  const routers = rules.routers ?? cfg.router?.routers ?? DEFAULT_CONFIG.router.routers;
  const signature = JSON.stringify([families, routers]);
  if (data.signature === signature) return;
  const prefixes = words(Array.isArray(families) ? families.filter(f => typeof f === 'string') : []).map(w => ({
    key: w.key,
    re: new RegExp('(^|[^a-z])' + w.key.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&') + '($|[^a-z])'),
  }));
  const hubs = new Set(Array.isArray(routers) ? routers : []);
  for (const e of data.entries) {
    e.router = hubs.has(e.name);
    for (const w of e.triggers) {
      const family = prefixes.find(f => w.key.startsWith(f.key));
      w.domain = family && w.key.length >= family.key.length + 2 ? w.key.slice(family.key.length) : '';
      w.family = family;
      w.specific = w.domain.length >= 2 || (!family && w.raw.length >= 2);
    }
  }
  data.signature = signature;
}

function rank(h, intent) {
  if (intent) return !h.router ? 2 : /(-best-practices|-reference|-index|-help)$/i.test(h.name) ? 0 : 1;
  return !h.router && h.specific ? 0 : 1;
}

function select(text, opts) {
  const q = query(text);
  if (!q) return [];
  const data = table.load(opts.tablePath);
  if (!data) return [];
  const cfg = opts.config || loadConfig(opts.configPath);
  const topN = opts.topN ?? data.rules.topN ?? cfg.router?.topN ?? DEFAULT_CONFIG.router.topN;
  const minScore = opts.minScore ?? data.rules.minScore ?? cfg.router?.minScore ?? 6;
  if (!(topN > 0) || !Number.isFinite(minScore)) return [];
  const inv = (opts.filterMissingSkills ?? cfg.filterMissingSkills)
    ? opts.inventory || buildSkillInventory(opts) : null;
  prepare(data, cfg);
  const intent = /用哪个|从哪个|怎么选|该选|哪个技能|什么技能|which skill|which workflow/i.test(q.low);
  const out = [];
  for (const e of data.entries) {
    if ((inv && !inv.has(e.target)) || !eligible(q, e)) continue;
    let found;
    for (const w of e.triggers) {
      if (matches(q, w) || (w.domain && (w.han ? q.compact : q.low).includes(w.domain) && w.family.re.test(q.low))) {
        (found ??= []).push(w);
      }
    }
    if (!found) continue;
    const kept = found.filter(a => !found.some(b => b !== a && b.key.includes(a.key)));
    const score = kept.reduce((sum, w) => sum + w.weight, 0);
    if (score < minScore) continue;
    const specific = kept.some(w => w.specific);
    out.push({ name: e.name, target: e.target, refPath: e.refPath, router: e.router, specific,
      score, hits: kept.map(w => w.raw) });
  }
  out.sort((a, b) => rank(a, intent) - rank(b, intent) || b.score - a.score || a.name.localeCompare(b.name));
  // Reference pages consume the same skill slot, but retain all matching paths.
  const groups = new Map();
  for (const hit of out) {
    if (!groups.has(hit.target)) groups.set(hit.target, { ...hit, refs: [] });
    const group = groups.get(hit.target);
    if (hit.refPath && !group.refs.includes(hit.refPath)) group.refs.push(hit.refPath);
  }
  return [...groups.values()].slice(0, topN);
}

export function matchSkills(text, opts = {}) {
  return select(text, opts).map(({ name, score, hits }) => ({ name, score, hits }));
}

export function routeHint(text, opts = {}) {
  const config = opts.config || loadConfig(opts.configPath);
  const hits = select(text, { ...opts, config });
  if (!hits.length) return '';
  const parts = hits.map(h => {
    const ref = h.refs.length ? '读 ' + h.refs.join('、') + '；' : '';
    return h.target + '（' + ref + '命中：' + h.hits.slice(0, 3).join('、') + '）';
  });
  const suffix = config.skillHintSuffix || '动手前按需要用 skill_load_compact / skill 加载对应技能；确实不需要可在首行声明排除理由。';
  return `[skill-route] 本轮用户消息命中技能：${parts.join('；')}。 ${suffix}`;
}

export default matchSkills;
