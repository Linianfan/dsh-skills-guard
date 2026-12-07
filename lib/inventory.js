import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let invCache = { key: '', map: null };

export function defaultSkillRoots(opts = {}) {
  if (Array.isArray(opts.skillDirs) && opts.skillDirs.length) {
    return opts.skillDirs;
  }
  const dshHome = opts.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const home = opts.homeDir || os.homedir();
  return [
    path.join(dshHome, 'skills'),
    path.join(home, '.agents', 'skills'),
  ];
}

function readSkillMeta(skillMdPath) {
  try {
    const head = fs.readFileSync(skillMdPath, 'utf8').slice(0, 1400);
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    if (!fm) return { name: '', description: '' };
    const fmStr = fm[1];
    const mName = /^name:\s*(.+)$/m.exec(fmStr);
    const name = mName ? mName[1].trim().replace(/^['"]|['"]$/g, '') : '';
    let desc = '';
    const mDesc = /^description:\s*(.+)$/m.exec(fmStr);
    if (mDesc && !['>-', '|', '>', '|-'].includes(mDesc[1].trim())) {
      desc = mDesc[1].trim().replace(/^['"]|['"]$/g, '');
    } else {
      const blk = /^description:\s*[>|]-?\s*\n((?:[ \t]+.+\n?)+)/m.exec(fmStr);
      if (blk) desc = blk[1].replace(/^[ \t]+/gm, '').replace(/\n+/g, ' ').trim();
    }
    return { name, description: desc };
  } catch {
    return { name: '', description: '' };
  }
}

export function buildSkillInventory(opts = {}) {
  const roots = defaultSkillRoots(opts);
  const keyParts = roots.map((r) => {
    try { return `${r}:${fs.statSync(r).mtimeMs}`; } catch { return `${r}:0`; }
  });
  const cacheKey = keyParts.join('|');
  if (!opts.noCache && invCache.key === cacheKey && invCache.map) {
    return invCache.map;
  }

  const inv = new Map();
  for (const r of roots) {
    let entries = [];
    try { entries = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const fullDir = path.join(r, ent.name);
      let isDir = ent.isDirectory();
      if (ent.isSymbolicLink()) {
        try { isDir = fs.statSync(fs.realpathSync(fullDir)).isDirectory(); } catch { isDir = false; }
      }
      if (!isDir) continue;
      const sm = path.join(fullDir, 'SKILL.md');
      if (!fs.existsSync(sm)) continue;
      const meta = readSkillMeta(sm);
      const entry = {
        key: ent.name,
        name: meta.name || ent.name,
        dir: fullDir.replace(/\\/g, '/'),
        skillMd: sm.replace(/\\/g, '/'),
        description: meta.description || '',
      };
      if (!inv.has(ent.name)) inv.set(ent.name, entry);
      if (meta.name && !inv.has(meta.name)) inv.set(meta.name, entry);
    }
  }

  if (!opts.noCache) invCache = { key: cacheKey, map: inv };
  return inv;
}

export function searchSkills(query, opts = {}) {
  const q = String(query || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(20, Number(opts.limit || 5)));
  const inv = opts.inventory || buildSkillInventory(opts);
  const tableSkills = opts.tableSkills || {};

  const unique = new Map();
  for (const entry of inv.values()) {
    if (!unique.has(entry.skillMd)) unique.set(entry.skillMd, entry);
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const entry of unique.values()) {
    if (!tokens.length) {
      scored.push({ entry, score: 1 });
      continue;
    }
    const trig = tableSkills[entry.name] || tableSkills[entry.key] || {};
    const trigWords = [...(trig.zh || []), ...(trig.en || [])].join(' ').toLowerCase();
    const hay = `${entry.name} ${entry.key} ${entry.description} ${trigWords}`.toLowerCase();
    let score = 0;
    if (entry.name.toLowerCase() === q || entry.key.toLowerCase() === q) score += 100;
    else if (entry.name.toLowerCase().includes(q) || entry.key.toLowerCase().includes(q)) score += 40;
    for (const tk of tokens) {
      if (entry.name.toLowerCase().includes(tk)) score += 15;
      else if (hay.includes(tk)) score += 5;
    }
    if (score > 0) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
  return scored.slice(0, limit).map((x) => ({
    name: x.entry.name,
    description: x.entry.description.slice(0, 180),
    path: x.entry.skillMd,
    score: x.score,
  }));
}
