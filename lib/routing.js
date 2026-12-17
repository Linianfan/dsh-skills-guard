import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function routeTable(filename, compile) {
  const cache = new Map();
  return {
    size: () => cache.size,
    load(file = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), filename)) {
      const previous = cache.get(file);
      let stamp;
      try {
        const st = fs.statSync(file);
        stamp = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
        if (previous?.stamp === stamp) return previous.data;
        const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        const rules = raw.rules ?? {};
        if (typeof rules !== 'object' || Array.isArray(rules)
          || (rules.minScore != null && !Number.isFinite(rules.minScore))
          || (rules.topN != null && (!Number.isInteger(rules.topN) || rules.topN < 0))
          || (rules.minHits != null && (!Number.isInteger(rules.minHits) || rules.minHits < 1))) throw new TypeError();
        const data = compile(raw);
        cache.delete(file);
        cache.set(file, { stamp, data });
        if (cache.size > 8) cache.delete(cache.keys().next().value);
        return data;
      } catch (err) {
        // A partially written table must never replace the last valid one.
        if (stamp && previous && !err.code) previous.stamp = stamp;
        if (err.code !== 'ENOENT') console.warn('[skills-guard]', filename, err.code || err.name);
        return previous?.data;
      }
    },
  };
}

const SKIP = /^(?:可能(?:相关)?的记忆|===== 长期记忆|【现在的状态】|Current runtime|\[(?:skills?-guard|plugin-route|skill-route|dsh-route)\]|<system-reminder>|This is an automatically generated)/i;
const HAN = /[\u4e00-\u9fff]/;

export function query(text) {
  if (typeof text !== 'string') return;
  const raw = text.trim().replace(/\s+/g, ' ');
  if (!raw || SKIP.test(raw)) return;
  const low = raw.toLowerCase();
  return { low, compact: low.replaceAll(' ', '') };
}

export function words(list = []) {
  if (!Array.isArray(list)) throw new TypeError('Invalid trigger list');
  const unique = new Map();
  for (const item of list) {
    if (typeof item !== 'string') throw new TypeError('Invalid trigger');
    const raw = item.trim().replace(/\s+/g, ' ');
    const han = HAN.test(raw);
    const key = (han ? raw.replaceAll(' ', '') : raw).toLowerCase();
    if (!key || unique.has(key)) continue;
    const boundary = key.length <= 6 && /^[a-z0-9 .+#_-]+$/.test(key)
      ? new RegExp('(^|[^a-z0-9])' + key.replace(/[.+]/g, '\\$&') + '($|[^a-z0-9])')
      : null;
    unique.set(key, { raw, key, han, boundary });
  }
  return [...unique.values()];
}

export function matches(q, word) {
  const text = word.han ? q.compact : q.low;
  return text.includes(word.key) && (!word.boundary || word.boundary.test(text));
}

export function eligible(q, entry) {
  return !entry.anti.some(w => matches(q, w))
    && (!entry.needs.length || entry.needs.some(w => matches(q, w)));
}
