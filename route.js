import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './lib/config.js';
import { buildSkillInventory } from './lib/inventory.js';

function defaultTablePath() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'skill-triggers.json');
}

const CACHE_MAX = 8;
const cache = new Map();
let lastGood = null;

function loadTable(tablePath = defaultTablePath()) {
  const c = cache.get(tablePath);
  try {
    const st = fs.statSync(tablePath);
    if (c && st.mtimeMs === c.mtime) return c.data;
    const data = JSON.parse(fs.readFileSync(tablePath, 'utf8'));
    cache.delete(tablePath);
    cache.set(tablePath, { mtime: st.mtimeMs, data });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    if (tablePath === defaultTablePath()) lastGood = data;
    return data;
  } catch {
    return (c && c.data) || (tablePath === defaultTablePath() && lastGood) || { skills: {}, rules: { minScore: 6, topN: 2 } };
  }
}

export function __cacheSize() {
  return cache.size;
}

function normalize(s) {
  return String(s || '').toLowerCase();
}

function escapeRe(s) {
  return s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
}

function gateHit(q, raw) {
  const nd = normalize(raw).trim();
  if (!nd) return false;
  if (/^[a-z0-9 .+#_-]+$/.test(nd) && nd.length <= 6) {
    return new RegExp('(^|[^a-z0-9])' + escapeRe(nd) + '($|[^a-z0-9])').test(q);
  }
  const qCompact = /[\u4e00-\u9fff]/.test(nd) ? q.replace(/\s+/g, '') : q;
  const nCompact = /[\u4e00-\u9fff]/.test(nd) ? nd.replace(/\s+/g, '') : nd;
  return qCompact.includes(nCompact);
}

/**
 * Match user prompt against a skill trigger table.
 * Supports `w`, `zh`, `en`, `needs`, `anti`, `refOf`, `refPath`, family splitting, and router demotion.
 */
export function matchSkills(text, opts = {}) {
  try {
    const q = normalize(text);
    if (!q.trim()) return [];
    const cfg = opts.config || loadConfig(opts.configPath);
    const table = loadTable(opts.tablePath);
    const rules = table.rules || {};
    const topN = opts.topN ?? rules.topN ?? cfg.router?.topN ?? 2;
    const minScore = opts.minScore ?? rules.minScore ?? cfg.router?.minScore ?? 6;
    const checkInstalled = opts.filterMissingSkills ?? cfg.filterMissingSkills ?? false;
    const inv = checkInstalled ? (opts.inventory || buildSkillInventory(opts)) : null;

    const famList = rules.families || cfg.router?.families || [];
    const familyRe = famList.length
      ? new RegExp(`^(${famList.map((f) => escapeRe(String(f).toLowerCase())).join('|')})`, 'i')
      : null;

    const out = [];
    for (const [name, entryCfg] of Object.entries(table.skills || {})) {
      if (!entryCfg || typeof entryCfg !== 'object') continue;
      const targetName = entryCfg.refOf || name;
      if (inv && !inv.has(targetName)) continue;

      if (Array.isArray(entryCfg.anti) && entryCfg.anti.some((a) => gateHit(q, a))) continue;
      if (Array.isArray(entryCfg.needs) && entryCfg.needs.length > 0 && !entryCfg.needs.some((n) => gateHit(q, n))) continue;

      const w = typeof entryCfg.w === 'number' ? entryCfg.w : 1;
      const seen = new Set();
      const words = [];
      for (const raw of [...(entryCfg.zh || []), ...(entryCfg.en || [])]) {
        const k = String(raw).toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        words.push(raw);
      }

      let score = 0;
      const hits = [];
      const weightOf = (raw) => {
        const wd = normalize(raw);
        return /[\u4e00-\u9fff]/.test(wd) ? wd.length : Math.max(1, wd.split(/\s+/).length * 2);
      };

      for (const raw of words) {
        const wd = normalize(raw).trim();
        if (!wd) continue;
        const qCompact = /[\u4e00-\u9fff]/.test(wd) ? q.replace(/\s+/g, '') : q;
        const wdCompact = /[\u4e00-\u9fff]/.test(wd) ? wd.replace(/\s+/g, '') : wd;
        const fam = familyRe ? familyRe.exec(wdCompact) : null;
        const domain = fam ? wdCompact.slice(fam[0].length) : '';
        const famInText = fam
          ? new RegExp('(^|[^a-z])' + escapeRe(fam[0]) + '($|[^a-z])', 'i').test(q)
          : false;

        let hit = false;
        if (/^[a-z0-9 .+#_-]+$/.test(wd) && wd.length <= 5) {
          hit = gateHit(q, wd);
        } else {
          hit = qCompact.includes(wdCompact) || (Boolean(fam) && domain.length >= 2 && famInText && qCompact.includes(domain));
        }

        if (hit) {
          score += weightOf(raw) * w;
          hits.push(raw);
        }
      }

      for (let i = 0; i < hits.length; i++) {
        for (let j = 0; j < hits.length; j++) {
          if (i !== j && hits[j].toLowerCase().includes(hits[i].toLowerCase())) {
            score -= weightOf(hits[i]) * w;
            hits.splice(i, 1);
            i--;
            break;
          }
        }
      }

      if (score >= minScore) out.push({ name, score, hits });
    }

    const ROUTERS = new Set(rules.routers || cfg.router?.routers || []);
    const domainHits = (h) => h.hits.filter((w) => {
      const s = normalize(w).replace(/\s+/g, '');
      const stripped = familyRe ? s.replace(familyRe, '') : s;
      return stripped.length >= 2;
    }).length;
    const routingIntent = /(该用哪个|用哪个|从哪个|怎么选|该选|哪个技能|什么技能|which skill|which workflow)/i.test(q);
    const HUB_RANK = (n) => (/(-best-practices|-reference|-index|-help)$/i.test(n) ? 0 : 1);

    out.sort((a, b) => {
      const ra = ROUTERS.has(a.name);
      const rb = ROUTERS.has(b.name);
      if (routingIntent && ra !== rb) return ra ? -1 : 1;
      if (routingIntent && ra && rb) return HUB_RANK(a.name) - HUB_RANK(b.name);
      if (ra !== rb) {
        const aDom = domainHits(a);
        const bDom = domainHits(b);
        if (ra && bDom > 0) return 1;
        if (rb && aDom > 0) return -1;
      }
      return b.score - a.score || a.name.localeCompare(b.name);
    });
    return out.slice(0, topN);
  } catch {
    return [];
  }
}

const SKIP = [
  /^可能相关的记忆/,
  /^===== 长期记忆/,
  /^【现在的状态】/,
  /^Current runtime/,
  /^\[skills?-guard\]/i,
  /^\[plugin-route\]/i,
  /^\[skill-route\]/i,
  /^\[dsh-route\]/i,
  /^<system-reminder>/i,
  /^This is an automatically generated/i,
];

export function routeHint(text, opts = {}) {
  if (typeof text !== 'string' || !text || SKIP.some((r) => r.test(text))) return '';
  const hits = matchSkills(text, opts);
  if (!hits.length) return '';
  const table = loadTable(opts.tablePath);
  const cfg = opts.config || loadConfig(opts.configPath);
  const parts = hits.map((h) => {
    const entryCfg = (table.skills || {})[h.name] || {};
    if (entryCfg.refOf) return `${entryCfg.refOf}（读 ${entryCfg.refPath}；命中：${h.hits.slice(0, 3).join('、')}）`;
    return `${h.name}（命中：${h.hits.slice(0, 3).join('、')}）`;
  });
  const suffix = cfg.skillHintSuffix || '动手前按需要用 skill_load_compact / skill 加载对应技能；确实不需要可在首行声明排除理由。';
  return `[skill-route] 本轮用户消息命中技能：${parts.join('；')}。 ${suffix}`;
}

export default matchSkills;
