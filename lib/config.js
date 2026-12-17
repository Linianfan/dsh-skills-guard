import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  minTools: 3,
  maxPending: 20,
  stubMinChars: 800,
  unloadMode: 'turn',
  compactMaxBytes: 3600,
  pinnedSkills: [],
  globalRules: [],
  filterMissingSkills: false,
  reminderRef: '',
  pluginRoutingMapRef: '',
  skillHintSuffix: '',
  router: {
    minScore: 6,
    topN: 2,
    families: [],
    routers: [],
  },
};

export function resolveConfigPath(explicitPath) {
  if (explicitPath) return explicitPath;
  if (process.env.DSH_SKILLS_GUARD_CONFIG) return process.env.DSH_SKILLS_GUARD_CONFIG;
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'skills-guard.config.json');
}

const cfgCache = new Map();

export function loadConfig(configPath) {
  const target = resolveConfigPath(configPath);
  const cached = cfgCache.get(target);
  try {
    const st = fs.statSync(target);
    const stamp = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
    if (cached?.stamp === stamp) return cached.data;
    const raw = JSON.parse(fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
    const merged = {
      ...DEFAULT_CONFIG,
      ...(raw && typeof raw === 'object' ? raw : {}),
      router: {
        ...DEFAULT_CONFIG.router,
        ...(raw?.router && typeof raw.router === 'object' ? raw.router : {}),
      },
    };
    merged.pinnedSkills = Array.isArray(merged.pinnedSkills)
      ? merged.pinnedSkills.filter((x) => typeof x === 'string' && x.trim())
      : [];
    merged.globalRules = Array.isArray(merged.globalRules)
      ? merged.globalRules.filter((r) => r && typeof r.text === 'string' && r.text.trim())
      : [];
    merged.unloadMode = merged.unloadMode === 'explicit' ? 'explicit' : 'turn';

    cfgCache.delete(target);
    cfgCache.set(target, { stamp, data: merged });
    if (cfgCache.size > 8) cfgCache.delete(cfgCache.keys().next().value);
    return merged;
  } catch (err) {
    if (err.code === 'ENOENT') return structuredClone(DEFAULT_CONFIG);
    return cached?.data || structuredClone(DEFAULT_CONFIG);
  }
}

export function clearConfigCache() {
  cfgCache.clear();
}
