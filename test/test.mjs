import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { apply, cleanUserText, inject, name } from '../index.js';
import { clearConfigCache } from '../lib/config.js';
import { extractCompact, extractSection, readSkillRef } from '../lib/extractor.js';
import { matchSkills, routeHint, __cacheSize as skillCacheSize } from '../route.js';
import { routePluginHint, __cacheSize as pluginCacheSize } from '../route-plugins.js';

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skills-guard-oss-'));
const SKILL_DIR = path.join(TMP_ROOT, 'skills');
const CFG_TURN = path.join(TMP_ROOT, 'config-turn.json');
const CFG_EXPLICIT = path.join(TMP_ROOT, 'config-explicit.json');
const SKILL_TRIG = path.join(TMP_ROOT, 'skill-triggers.json');
const PLUG_TRIG = path.join(TMP_ROOT, 'plugin-triggers.json');

let passed = 0;
let total = 0;
async function test(label, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`PASS | ${label}`);
  } catch (err) {
    console.error(`FAIL | ${label}\n   ${err?.stack || err}`);
  }
}

function setupFixtures() {
  fs.mkdirSync(path.join(SKILL_DIR, 'large-guide', 'references'), { recursive: true });
  fs.mkdirSync(path.join(SKILL_DIR, 'always-on-style'), { recursive: true });

  // Build an ~65 KB synthetic SKILL.md with YAML frontmatter, core rules, and verbose examples
  const bigBody = [
    '---',
    'name: large-guide',
    'description: Comprehensive engineering checklist and workflow guide for testing compact extraction.',
    '---',
    '',
    '# Large Engineering Guide',
    '',
    '## Core Workflow Rules',
    '- Step 1: Verify inputs before running destructive actions.',
    '- Step 2: Run targeted checks and cite exact file paths.',
    '',
    '## Verification Checklist',
    '- Check exit code === 0.',
    '- Verify zero secret leaks.',
    '',
    '## Extensive Appendix Examples',
    ...Array.from({ length: 850 }, (_, i) => `Example row ${i + 1}: sample fixture token optimization record and log snippet validation.`),
  ].join('\n');
  fs.writeFileSync(path.join(SKILL_DIR, 'large-guide', 'SKILL.md'), bigBody, 'utf8');
  fs.writeFileSync(path.join(SKILL_DIR, 'large-guide', 'references', 'checklist.md'), '# Ref Checklist\n\nVerify byte-exact output.', 'utf8');

  fs.writeFileSync(
    path.join(SKILL_DIR, 'always-on-style', 'SKILL.md'),
    '---\nname: always-on-style\ndescription: Pinned style skill.\n---\n\n# Always On\nKeep prose concise.\n',
    'utf8'
  );

  fs.writeFileSync(CFG_TURN, JSON.stringify({
    minTools: 3,
    stubMinChars: 800,
    unloadMode: 'turn',
    compactMaxBytes: 3600,
    pinnedSkills: ['always-on-style'],
    globalRules: [
      { name: 'concise-output', text: 'Global rule: keep responses factual and concise.' },
    ],
    router: { minScore: 6, topN: 2, families: ['testing'], routers: ['testing-hub'] },
  }, null, 2));

  fs.writeFileSync(CFG_EXPLICIT, JSON.stringify({
    minTools: 3,
    stubMinChars: 800,
    unloadMode: 'explicit',
    compactMaxBytes: 3600,
    pinnedSkills: [],
    globalRules: [],
  }, null, 2));

  fs.writeFileSync(SKILL_TRIG, JSON.stringify({
    rules: { minScore: 6, topN: 2, families: ['testing'], routers: ['testing-hub'] },
    skills: {
      'large-guide': {
        w: 2,
        zh: ['长文档指南', '工程规范检查'],
        en: ['engineering checklist'],
        needs: ['指南', '规范', '检查', 'checklist'],
        anti: ['翻译一下'],
      },
      'testing-hub': {
        w: 3,
        zh: ['testing总入口'],
        en: ['testing'],
      },
      'testing-unit': {
        w: 2,
        zh: ['testing单元测试'],
        en: ['unit test'],
        needs: ['test', '测试', '单元测试'],
      },
      'git-conflict': {
        w: 2,
        zh: ['解决合并冲突'],
        en: ['git', 'merge conflict'],
        needs: ['冲突', 'conflict', 'git', 'merge'],
      },
      'ref-guide': {
        w: 2,
        zh: ['清单参考'],
        en: ['checklist ref'],
        refOf: 'large-guide',
        refPath: 'references/checklist.md',
      },
    },
  }, null, 2));

  fs.writeFileSync(PLUG_TRIG, JSON.stringify({
    rules: { minHits: 1 },
    routes: [
      {
        owner: 'mcp:docs',
        tools: ['query_docs'],
        keywords: ['api文档', 'sdk参考', 'context7'],
        strong: ['context7'],
        needs: ['文档', '参考', 'docs', 'context7'],
        anti: ['本地写死'],
      },
    ],
  }, null, 2));
}

function makeHarness(configPath) {
  const handlers = new Map();
  const tools = new Map();
  const ctx = {
    on(ev, fn) { handlers.set(ev, fn); },
    effect(fn) { fn(); },
    tools: { register(t) { tools.set(t.name, t); } },
    logger: { info() {}, warn() {}, error() {} },
  };
  apply(ctx, {
    configPath,
    skillTablePath: SKILL_TRIG,
    pluginTablePath: PLUG_TRIG,
    skillDirs: [SKILL_DIR],
  });
  return { handlers, tools };
}

setupFixtures();
clearConfigCache();

try {
  await test('exports expected plugin identity and tools injection', async () => {
    assert.equal(name, 'dsh-skills-guard');
    assert.deepEqual(inject, ['tools']);
    const { handlers, tools } = makeHarness(CFG_TURN);
    for (const ev of ['session/event', 'system-prompt/assemble', 'agent/pre-step']) {
      assert.ok(handlers.has(ev), `missing hook ${ev}`);
    }
    for (const t of ['skill_unload', 'skill_load_compact', 'skill_search']) {
      assert.ok(tools.has(t), `missing tool ${t}`);
    }
  });

  await test('skill router: needs gate, anti gate, ASCII boundary, hub demotion, refOf', async () => {
    // Positive with needs
    const hit1 = matchSkills('请帮我做一次工程规范检查', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    assert.equal(hit1[0]?.name, 'large-guide');

    // Anti exclusion
    const blocked = matchSkills('帮我把工程规范检查那句话翻译一下', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    assert.equal(blocked.length, 0);

    // ASCII boundary: "digit" must NOT trigger "git"
    const boundary = matchSkills('calculate digit conflict count', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    assert.equal(boundary.some((x) => x.name === 'git-conflict'), false);

    // Hub demotion: specific child beats hub unless user asks "which skill"
    const childFirst = matchSkills('帮我写一个 testing 里的单元测试', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    assert.equal(childFirst[0]?.name, 'testing-unit');

    const hubFirst = matchSkills('testing 这些我该用哪个技能，写单元测试', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    assert.equal(hubFirst[0]?.name, 'testing-hub');

    // refOf hint resolution
    const refHint = routeHint('给我看下清单参考', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    assert.ok(refHint.includes('large-guide') && refHint.includes('references/checklist.md'));
    assert.ok(skillCacheSize() >= 1);
  });

  await test('plugin router: strong hit + anti exclusion + LRU cache', async () => {
    const ok = routePluginHint('用 context7 查一下 docs', { tablePath: PLUG_TRIG, configPath: CFG_TURN });
    assert.ok(ok.includes('mcp:docs') && ok.includes('query_docs'));
    const blocked = routePluginHint('用 context7 查 docs（本地写死跳过）', { tablePath: PLUG_TRIG, configPath: CFG_TURN });
    assert.equal(blocked, '');
    assert.ok(pluginCacheSize() >= 1);
  });

  await test('cleanUserText strips injected hints & configured globalRules', async () => {
    const polluted = '继续修复测试\n<system-reminder>\n[skill-route] x\n</system-reminder>\nGlobal rule: keep responses factual and concise.\n[dsh-route] y';
    const cleaned = cleanUserText(polluted, { configPath: CFG_TURN });
    assert.equal(cleaned, '继续修复测试');
  });

  await test('extractor: compresses ~65 KB SKILL.md by >90%, extracts sections, blocks traversal', async () => {
    const raw = fs.readFileSync(path.join(SKILL_DIR, 'large-guide', 'SKILL.md'), 'utf8');
    const cmp = extractCompact(raw, 'large-guide', 3600);
    assert.ok(cmp.origBytes > 50000);
    assert.ok(cmp.returnedBytes <= 3800, `got ${cmp.returnedBytes}`);
    const pct = Math.round((1 - cmp.returnedBytes / cmp.origBytes) * 100);
    console.log(`   [compression] large-guide: ${cmp.origBytes} B -> ${cmp.returnedBytes} B (saved ${pct}%)`);
    assert.ok(pct >= 90);

    const sec = extractSection(raw, 'Verification Checklist');
    assert.ok(!sec.error && sec.text.includes('Verify zero secret leaks'));

    const safeRef = readSkillRef(path.join(SKILL_DIR, 'large-guide'), 'references/checklist.md');
    assert.ok(!safeRef.error && safeRef.text.includes('byte-exact'));

    const blockedRef = readSkillRef(path.join(SKILL_DIR, 'large-guide'), '../always-on-style/SKILL.md');
    assert.ok(blockedRef.error && blockedRef.error.includes('traversal'));
  });

  await test('tools: skill_search + skill_load_compact + skill_unload + lifecycle hooks', async () => {
    const { handlers, tools } = makeHarness(CFG_TURN);
    const onEvent = handlers.get('session/event');
    const onAssemble = handlers.get('system-prompt/assemble');
    const onPreStep = handlers.get('agent/pre-step');
    const next = async () => 'OK';

    const sr = await tools.get('skill_search').execute({ query: 'engineering checklist' });
    assert.equal(sr.ok, true);
    assert.equal(sr.matches[0]?.name, 'large-guide');

    const loaded = await tools.get('skill_load_compact').execute({ name: 'large-guide', mode: 'compact' });
    assert.equal(loaded.ok, true);
    assert.ok(loaded.returnedBytes < 3800);

    // Cross-turn unload keeps pinned skill and stubs non-pinned skill
    const s1 = { id: 's1' };
    onEvent(s1, { type: 'turn/start', data: { turn: 1 } });
    onEvent(s1, { type: 'tool/call', data: { turn: 1, callId: 'c1', name: 'skill_load_compact', arguments: '{"name":"large-guide"}' } });
    onEvent(s1, { type: 'turn/end', data: { turn: 1 } });

    onEvent(s1, { type: 'turn/start', data: { turn: 2 } });
    onEvent(s1, { type: 'tool/call', data: { turn: 2, callId: 'c2', name: 'skill', arguments: '{"name":"always-on-style"}' } });
    const msgs = [
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: `<skill_content name="large-guide">${'a'.repeat(1200)}</skill_content>` }] },
      { role: 'tool', toolCallId: 'old', content: [{ type: 'text', text: `<skill_content name="always-on-style">${'b'.repeat(1200)}</skill_content>` }] },
    ];
    await onPreStep({ agent: { session: s1 }, messages: msgs }, next);
    assert.ok(msgs[0].content[0].text.startsWith('<skill_unloaded name="large-guide">'));
    assert.ok(msgs[1].content[0].text.startsWith('<skill_content name="always-on-style">'), 'pinned skill stays across turns');

    // Global rule injection + account violation
    onEvent(s1, { type: 'turn/start', data: { turn: 3 } });
    for (let i = 0; i < 4; i++) onEvent(s1, { type: 'tool/ptc-dispatch', data: { name: 'bash', arguments: {} } });
    onEvent(s1, { type: 'turn/end', data: { turn: 3 } });
    const asm = { contexts: [] };
    await onAssemble(asm, { agent: { session: s1 } }, next);
    assert.ok(asm.contexts.some((c) => c.name === 'concise-output'));
    assert.ok(asm.contexts.some((c) => c.name === 'skills-guard'));
  });

  await test('unloadMode="explicit" preserves KV cache across turns until skill_unload is called', async () => {
    const { handlers, tools } = makeHarness(CFG_EXPLICIT);
    const onEvent = handlers.get('session/event');
    const onPreStep = handlers.get('agent/pre-step');
    const s = { id: 'kv-sess' };

    onEvent(s, { type: 'turn/start', data: { turn: 1 } });
    onEvent(s, { type: 'tool/call', data: { turn: 1, callId: 'k1', name: 'skill', arguments: '{"name":"large-guide"}' } });
    onEvent(s, { type: 'turn/end', data: { turn: 1 } });

    onEvent(s, { type: 'turn/start', data: { turn: 2 } });
    const msgs = [{ role: 'tool', toolCallId: 'k1', content: [{ type: 'text', text: `<skill_content name="large-guide">${'z'.repeat(1200)}</skill_content>` }] }];
    await onPreStep({ agent: { session: s }, messages: msgs }, async () => {});
    assert.ok(msgs[0].content[0].text.startsWith('<skill_content name="large-guide">'), 'must NOT strip implicitly in explicit mode');

    await tools.get('skill_unload').execute({ names: ['large-guide'] });
    await onPreStep({ agent: { session: s }, messages: msgs }, async () => {});
    assert.ok(msgs[0].content[0].text.startsWith('<skill_unloaded name="large-guide">'), 'must strip after explicit skill_unload');
  });

  await test('router performance (< 10ms avg)', async () => {
    matchSkills('预热', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      matchSkills('请帮我排查报错并用工程规范检查一遍', { tablePath: SKILL_TRIG, configPath: CFG_TURN });
    }
    const avg = (performance.now() - t0) / 50;
    console.log(`   [perf] avg route latency = ${avg.toFixed(3)} ms`);
    assert.ok(avg < 10);
  });
} finally {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}

console.log(`\nSummary: ${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
