/**
 * dsh-skills-guard (v1.0.1) — High-precision skill/plugin router + progressive loader & unload lifecycle guard
 *
 * Capabilities:
 *  1) Pre-turn routing: high-precision skill & plugin hints (never forces on ambiguous turns).
 *  2) Progressive compact loading (`skill_load_compact`): distills large SKILL.md into <=3.6 KB brief + TOC.
 *  3) Dynamic unloading (`skill_unload` + `agent/pre-step`): supports `unloadMode="turn"` or `"explicit"`.
 *  4) Turn accountability & zero-leak config: user rules live in `~/.dsh/skills-guard.config.json`.
 */
import fs from 'node:fs';
import { loadConfig } from './lib/config.js';
import { extractCompact, extractSection, readSkillRef } from './lib/extractor.js';
import { buildSkillInventory, searchSkills } from './lib/inventory.js';
import { routeHint } from './route.js';
import { routePluginHint } from './route-plugins.js';

export const name = 'dsh-skills-guard';
export const inject = ['tools'];
export const injectTools = true;

const SKILL_TOOL = 'skill';
const COMPACT_TOOL = 'skill_load_compact';
const SEARCH_TOOL = 'skill_search';
const UNLOAD_TOOL_NAME = 'skill_unload';
const SKILL_MARK = '<skill_content name="';

function sessionIdOf(session) {
  const v = session?.id ?? session?.sessionId;
  return typeof v === 'string' ? v.trim() : '';
}

function skillNameOf(text) {
  if (typeof text !== 'string' || !text.startsWith(SKILL_MARK)) return '';
  const end = text.indexOf('"', SKILL_MARK.length);
  return end > 0 ? text.slice(SKILL_MARK.length, end) : '';
}

function stubFor(skillName, why) {
  const reason = why === 'requested'
    ? '模型在思考中途声明这份技能已用完'
    : '每轮只保留本轮加载的技能，以节省 token';
  return `<skill_unloaded name="${skillName}">`
    + `该技能正文已移出上下文（${reason}）。`
    + `如果后面的步骤又需要它，请重新调用 skill 工具加载 "${skillName}"。`
    + `</skill_unloaded>`;
}

function textOf(msg) {
  const c = msg?.content ?? msg?.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.filter((p) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text).join('\n');
  }
  return '';
}

function escapeRe(s) {
  return s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
}

export function cleanUserText(text, opts = {}) {
  let t = String(text || '');
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ');
  t = t.replace(/^[ \t]*\[(skill-route|plugin-route|skills?-guard|dsh-route)\][^\n]*$/gm, ' ');
  try {
    const cfg = opts.config || loadConfig(opts.configPath);
    for (const rule of cfg.globalRules || []) {
      const firstLine = String(rule?.text || '').split(/\r?\n/)[0].trim();
      const prefix = firstLine.slice(0, 16);
      if (prefix.length >= 6) {
        t = t.replace(new RegExp(`^[ \\t]*${escapeRe(prefix)}[^\\n]*$`, 'gm'), ' ');
      }
    }
  } catch {}
  return t.replace(/[ \t]{2,}/g, ' ').trim();
}

function declOf(text) {
  if (typeof text !== 'string' || !text) return null;
  const m = text.match(/^[ \t]*(?:技能|skill)[：:][ \t]*(.+)$/im);
  return m ? m[1].trim() : null;
}

export function apply(ctx, pluginOpts = {}) {
  try {
    const live = new Map();
    const pending = new Map();
    const loads = new Map();
    const unloadRequests = new Map();
    let lastUnloadSid = '';
    let lastCallSid = '';

    const cfgOf = () => loadConfig(pluginOpts.configPath);

    const reqOf = (sid) => {
      let set = unloadRequests.get(sid);
      if (!set) { set = new Set(); unloadRequests.set(sid, set); }
      return set;
    };
    const slot = (sid) => {
      let s = live.get(sid);
      if (!s) {
        s = { turn: -1, tools: 0, skills: 0, lastText: '', inputs: [], claimed: false };
        live.set(sid, s);
      }
      return s;
    };
    const loadMap = (sid) => {
      let m = loads.get(sid);
      if (!m) { m = new Map(); loads.set(sid, m); }
      return m;
    };
    const pushPending = (sid, text, maxPending) => {
      const q = pending.get(sid) || [];
      q.push(text);
      const limit = Number.isInteger(maxPending) && maxPending >= 0 ? maxPending : 20;
      if (q.length > limit) q.splice(0, q.length - limit);
      pending.set(sid, q);
    };
    const isSkillLoadCall = (toolName) => toolName === SKILL_TOOL || toolName === COMPACT_TOOL;

    // dsh assembles the request before admitting user/message to the session log.
    const onClaim = ({ agent, message, turn } = {}) => {
      const sid = sessionIdOf(agent?.session);
      if (!sid || !message || (message.source?.kind && message.source.kind !== 'user')) return;
      const s = slot(sid);
      if (s.turn !== -1 && turn != null && turn !== s.turn) return;
      s.claimed = true;
      const text = textOf(message);
      if (text) s.inputs.push(text);
    };

    const onSessionEvent = (session, event) => {
      try {
        const sid = sessionIdOf(session);
        if (sid) lastCallSid = sid;
        const type = event?.type;
        const d = event?.data || {};
        if (type === 'turn/start') {
          const s = slot(sid);
          s.turn = typeof d.turn === 'number' ? d.turn : s.turn + 1;
          s.tools = 0; s.skills = 0; s.lastText = '';
          s.inputs.length = 0; s.claimed = false;
          return;
        }
        if (type === 'user/message' || type === 'assistant/message' || type === 'message') {
          const s = slot(sid);
          const msg = d.message || d;
          const role = String(msg?.role || d?.role || '').toLowerCase();
          const txt = textOf(msg);
          if (txt) {
            if (role === 'user' || type === 'user/message') {
              const kind = msg?.source?.kind ?? d.source?.kind;
              if (!s.claimed && (!kind || kind === 'user')) s.inputs.push(txt);
            } else {
              s.lastText = txt;
            }
          }
          return;
        }
        if (type === 'tool/ptc-dispatch' && d && (isSkillLoadCall(d.name) || d.name === UNLOAD_TOOL_NAME)) {
          const s = slot(sid);
          if (d.name === UNLOAD_TOOL_NAME) { lastUnloadSid = sid; return; }
          s.skills += 1;
          let nm = '';
          try {
            const a = typeof d.arguments === 'string' ? JSON.parse(d.arguments || '{}') : d.arguments || {};
            nm = a?.name || '';
          } catch {}
          const cid = d.parentCallId || d.rootCallId || d.subCallId;
          if (cid) loadMap(sid).set(cid, { turn: typeof d.turn === 'number' ? d.turn : s.turn, name: nm });
          return;
        }
        if (type === 'tool/ptc-dispatch' && d && d.name && !isSkillLoadCall(d.name) && d.name !== SEARCH_TOOL) {
          slot(sid).tools += 1;
          return;
        }
        if (type === 'tool/call') {
          const s = slot(sid);
          if (typeof d.turn === 'number' && d.turn !== s.turn) {
            s.turn = d.turn; s.tools = 0; s.skills = 0;
          }
          if (d.name === UNLOAD_TOOL_NAME) lastUnloadSid = sid;
          if (isSkillLoadCall(d.name)) {
            s.skills += 1;
            let nm = '';
            try { nm = (typeof d.arguments === 'string' ? JSON.parse(d.arguments || '{}') : d.arguments || {})?.name || ''; } catch {}
            if (d.callId) loadMap(sid).set(d.callId, { turn: typeof d.turn === 'number' ? d.turn : s.turn, name: nm });
          } else if (d.name !== SEARCH_TOOL) {
            s.tools += 1;
          }
          return;
        }
        if (type === 'turn/end' || type === 'turn/abort') {
          const cfg = cfgOf();
          const s = slot(sid);
          s.inputs.length = 0;
          const decl = declOf(s.lastText);
          if (s.tools >= cfg.minTools && s.skills === 0 && !decl) {
            const ref = cfg.reminderRef ? `（${cfg.reminderRef}）` : '';
            pushPending(
              sid,
              `[skills-guard] 上一轮（turn ${s.turn}）工具调用 ${s.tools} 次、技能加载 0 次、首行也没有「技能：…」声明${ref}。`
              + ` 本轮回复第一行写「技能：<名字>」或「技能：无（<原因>）」，按需加载后再动手。`,
              cfg.maxPending
            );
          }
          unloadRequests.delete(sid);
          return;
        }
      } catch {}
    };

    const onAssemble = async (assembly, hostCtx, next) => {
      try {
        const sid = sessionIdOf(hostCtx?.agent?.session);
        if (sid) {
          lastCallSid = sid;
          const cfg = cfgOf();
          try {
            if (assembly && Array.isArray(assembly.contexts)) {
              for (const rule of cfg.globalRules || []) {
                if (rule && rule.text) {
                  assembly.contexts.push({ name: rule.name || 'skills-guard-global-rule', text: rule.text });
                }
              }
            }
          } catch {}

          const s = slot(sid);
          if (s.inputs.length && Array.isArray(assembly?.contexts)) {
            const text = cleanUserText(s.inputs.join('\n'), { config: cfg });
            s.inputs.length = 0;
            if (text) {
              const routes = [
                ['skill-route', routeHint, pluginOpts.skillTablePath],
                ['plugin-route', routePluginHint, pluginOpts.pluginTablePath],
              ];
              for (const [name, match, tablePath] of routes) {
                try {
                  const hint = match(text, { ...pluginOpts, tablePath: tablePath ?? pluginOpts.tablePath, config: cfg });
                  if (hint) assembly.contexts.push({ name, text: hint, interpolate: false });
                } catch (err) {
                  ctx.logger?.warn?.('skills-guard: ' + name + ' skipped: ' + err.name);
                }
              }
            }
          }

          const q = pending.get(sid);
          if (q && q.length) {
            const text = q.join('\n');
            pending.set(sid, []);
            if (assembly && Array.isArray(assembly.contexts)) assembly.contexts.push({ name: 'skills-guard', text });
          }
        }
      } catch {}
      return next();
    };

    const stripSkills = (sid, messages) => {
      if (!Array.isArray(messages) || messages.length === 0) return 0;
      const cfg = cfgOf();
      const s = slot(sid);
      const mine = loadMap(sid);
      const pinned = new Set(cfg.pinnedSkills || []);
      const explicitOnly = cfg.unloadMode === 'explicit';
      const reqs = unloadRequests.get(sid);
      const requested = Boolean(reqs && reqs.size > 0);
      const askedAll = Boolean(reqs && reqs.has('*'));
      const asked = (nm) => askedAll || Boolean(reqs && reqs.has(nm));

      if (explicitOnly && !requested) return 0;

      let replaced = 0;
      for (const msg of messages) {
        try {
          if (!msg || typeof msg !== 'object' || !Array.isArray(msg.content)) continue;
          for (const part of msg.content) {
            if (!part || part.type !== 'text' || typeof part.text !== 'string') continue;
            const nm = skillNameOf(part.text);
            if (!nm || part.text.length < cfg.stubMinChars) continue;
            if (explicitOnly) {
              if (!asked(nm)) continue;
            } else {
              if (pinned.has(nm) && !asked(nm)) continue;
              const callId = msg.toolCallId || msg.source?.callId;
              const rec = callId ? mine.get(callId) : undefined;
              const sameTurn = Boolean(rec && rec.turn === s.turn);
              if (sameTurn && !asked(nm)) continue;
            }
            part.text = stubFor(nm, asked(nm) ? 'requested' : 'turn');
            replaced += 1;
          }
        } catch {}
      }
      if (requested) unloadRequests.delete(sid);
      return replaced;
    };

    const onPreStep = async (payload, next) => {
      try {
        const sid = sessionIdOf(payload?.agent?.session);
        const n = stripSkills(sid, payload?.messages);
        if (n > 0) { try { ctx.logger?.info?.(`skills-guard: unloaded ${n} skill body(s)`); } catch {} }
      } catch {}
      return next();
    };

    ctx.on('session/event', onSessionEvent);
    ctx.on('agent/inbox/claimed', onClaim);
    ctx.on('system-prompt/assemble', onAssemble);
    ctx.on('agent/pre-step', onPreStep);

    const UNLOAD_TOOL = {
      name: UNLOAD_TOOL_NAME,
      description:
        'Unload loaded skill bodies from the CURRENT context as soon as you no longer need them. '
        + 'Replaces the body with a one-line stub before the next step without altering files on disk.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          names: { type: 'array', items: { type: 'string' }, description: 'Skill names to unload.' },
          all: { type: 'boolean', description: 'Unload every skill body loaded so far.' },
          reason: { type: 'string', description: 'Optional short reason.' },
        },
        required: [],
      },
      output: {
        schema: { type: 'object', additionalProperties: true, properties: {}, required: [] },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args) {
        try {
          const names = Array.isArray(args?.names) ? args.names.filter((x) => typeof x === 'string' && x) : [];
          const targets = lastUnloadSid ? [lastUnloadSid] : (live.size <= 1 ? [...live.keys(), '(none)'] : [...live.keys()]);
          for (const sid of targets) {
            const set = reqOf(sid);
            if (args?.all) set.add('*');
            for (const n of names) set.add(n);
          }
          lastUnloadSid = '';
          return {
            ok: true,
            requested: args?.all ? ['*'] : names,
            reason: args?.reason ?? '',
            unloadMode: cfgOf().unloadMode,
            note: 'Takes effect before the next LLM step; replaced with a short stub without modifying files on disk.',
          };
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      },
    };

    const LOAD_COMPACT_TOOL = {
      name: COMPACT_TOOL,
      description:
        'Progressively load a local skill with token budget control. Default mode="compact" returns core workflow/rules + section TOC (saving 70%-95% tokens on large SKILL.md); use mode="section" with section="<heading>" or mode="ref" with ref="<relative/path.md>" on demand.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'Skill name to load.' },
          mode: { type: 'string', enum: ['compact', 'section', 'ref', 'full'], description: 'Default: compact.' },
          section: { type: 'string', description: 'Heading query when mode="section".' },
          ref: { type: 'string', description: 'Relative path inside skill directory when mode="ref".' },
        },
        required: ['name'],
      },
      output: {
        schema: { type: 'object', additionalProperties: true, properties: {}, required: [] },
        render: (_args, value) => [{ type: 'text', text: typeof value?.text === 'string' ? value.text : JSON.stringify(value, null, 2) }],
      },
      async execute(args) {
        try {
          const reqName = String(args?.name || '').trim();
          if (!reqName) return { ok: false, error: 'name is required' };
          const cfg = cfgOf();
          const inv = buildSkillInventory(pluginOpts);
          const entry = inv.get(reqName);
          if (!entry) {
            return { ok: false, error: `Skill "${reqName}" not found`, suggestions: searchSkills(reqName, { ...pluginOpts, inventory: inv, limit: 3 }) };
          }
          const mode = String(args?.mode || 'compact').trim();
          let body = '';
          let origBytes = 0;
          let returnedBytes = 0;

          if (mode === 'ref' || args?.ref) {
            const refRes = readSkillRef(entry.dir, args?.ref || '');
            if (refRes.error) return { ok: false, error: refRes.error };
            body = refRes.text;
            origBytes = refRes.origBytes;
            returnedBytes = refRes.returnedBytes;
          } else {
            const raw = fs.readFileSync(entry.skillMd, 'utf8');
            origBytes = Buffer.byteLength(raw, 'utf8');
            if (mode === 'full') {
              body = raw;
              returnedBytes = origBytes;
            } else if (mode === 'section') {
              const sec = extractSection(raw, args?.section || '');
              if (sec.error) return { ok: false, ...sec };
              body = sec.text;
              returnedBytes = sec.returnedBytes;
            } else {
              const cmp = extractCompact(raw, entry.name, cfg.compactMaxBytes || 3600);
              body = cmp.text;
              origBytes = cmp.origBytes;
              returnedBytes = cmp.returnedBytes;
            }
          }

          if (lastCallSid && live.has(lastCallSid)) {
            live.get(lastCallSid).skills += 1;
          }
          return {
            ok: true,
            name: entry.name,
            mode,
            origBytes,
            returnedBytes,
            text: `<skill_content name="${entry.name}">\n${body}\n</skill_content>`,
          };
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      },
    };

    const SEARCH_SKILL_TOOL = {
      name: SEARCH_TOOL,
      description: 'Search installed DSH/agent skills by keyword or topic when unsure which skill applies.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: 'Keywords or phrase.' },
          limit: { type: 'number', description: 'Max matches (1-20, default 5).' },
        },
        required: ['query'],
      },
      output: {
        schema: { type: 'object', additionalProperties: true, properties: {}, required: [] },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args) {
        try {
          const matches = searchSkills(String(args?.query || ''), { ...pluginOpts, limit: args?.limit || 5 });
          return { ok: true, count: matches.length, matches };
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      },
    };

    const registerToolSafe = (tool) => {
      try {
        if (ctx.tools && typeof ctx.tools.register === 'function') {
          const reg = () => ctx.tools.register(tool);
          if (typeof ctx.effect === 'function') ctx.effect(reg); else reg();
          try { ctx.logger?.info?.(`skills-guard: ${tool.name} registered`); } catch {}
        }
      } catch (err) {
        try { ctx.logger?.warn?.(`skills-guard: ${tool.name} registration skipped: ` + (err?.message || String(err))); } catch {}
      }
    };

    registerToolSafe(UNLOAD_TOOL);
    registerToolSafe(LOAD_COMPACT_TOOL);
    registerToolSafe(SEARCH_SKILL_TOOL);

    try { ctx.logger?.info?.('dsh-skills-guard v1.0.1 ready'); } catch {}
  } catch (err) {
    try { ctx.logger?.warn?.('dsh-skills-guard apply skipped: ' + (err?.message || String(err))); } catch {}
  }
}
