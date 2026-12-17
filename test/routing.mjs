import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
import { matchSkills, routeHint } from '../route.js';
import { matchPlugins, routePluginHint } from '../route-plugins.js';

const dir = mkdtempSync(join(tmpdir(), 'guard-routing-'));
const skillTablePath = join(dir, 'skills.json');
const pluginTablePath = join(dir, 'plugins.json');
const configPath = join(dir, 'config.json');
const handlers = new Map();
const options = { configPath, skillTablePath, pluginTablePath };
apply({ on: (name, fn) => handlers.set(name, fn) }, options);
const event = (agent, type, data) => handlers.get('session/event')(agent.session, { type, data });
const user = text => ({ source: { kind: 'user' }, role: 'user', content: [{ type: 'text', text }] });
const claim = (agent, turn, text) => handlers.get('agent/inbox/claimed')({ agent, turn, message: user(text) });
async function assemble(agent) {
  const a = { contexts: [] };
  assert.equal(await handlers.get('system-prompt/assemble')(a, { agent }, () => 42), 42);
  return a.contexts.map(c => c.name);
}
const skill = { tablePath: skillTablePath, config: {} };
const plugin = { tablePath: pluginTablePath, config: {} };
const save = (p, v) => writeFileSync(p, '\uFEFF' + JSON.stringify(v));
const routes = [{ owner: 'check', keywords: ['文档', '文 档', 'DOC', 'doc', '查看文档'],
  needs: ['打开', '查看'], anti: ['不要'], strong: ['查看文档'], tools: ['read'] }];
try {
  save(configPath, {});
  assert.equal(typeof handlers.get('agent/inbox/claimed'), 'function');
  save(skillTablePath, { skills: {
    main: { zh: ['路由', '路 由', '路由检查'], w: 2 },
    ref: { refOf: 'main', refPath: 'ref.md', zh: ['检查路由'], w: 2 },
    other: { en: ['debug'], w: 3 },
  }, rules: { topN: 2, minScore: 4 } });
  save(pluginTablePath, { routes, rules: { minHits: 2 } });
  for (const value of [undefined, null, {}, '', '  ', '[skill-route] 路由检查 查看文档', '<system-reminder>路由检查 查看文档</system-reminder>']) {
    assert.deepEqual(matchSkills(value, skill), []);
    assert.deepEqual(matchPlugins(value, plugin), []);
  }
  assert.deepEqual(matchSkills('路 由 检查', skill), [{ name: 'main', score: 8, hits: ['路由检查'] }]);
  assert.equal(matchSkills('检查路由 路由检查 debug', skill).length, 2);
  assert.match(routeHint('检查路由 路由检查 debug', skill), /ref.md/);
  assert.deepEqual(matchSkills('路由检查', { ...skill, filterMissingSkills: true, inventory: new Map() }), []);
  assert.deepEqual(matchSkills('debugger', { ...skill, minScore: 0 }), []);
  assert.deepEqual(matchSkills('debug', { ...skill, topN: 0 }), []);
  for (const q of ['打开文档', '打开doc', '打开文档 doctor', '不要查看文档', '文档 doc']) {
    assert.equal(routePluginHint(q, plugin), '');
  }
  assert.deepEqual(matchPlugins('打开文档 Doc', plugin)[0].keywords, ['文档', 'DOC']);
  assert.match(routePluginHint('查看 文档', plugin), /check/);
  const a = { session: { id: 'A' } }, b = { session: { id: 'B' } };
  for (const agent of [a,b]) event(agent, 'turn/start', { turn: 1 });
  claim(a, 1, '路由检查');
  claim(a, 1, '查看文档');
  claim(b, 1, '继续');
  assert.deepEqual(await assemble(b), []);
  assert.deepEqual(await assemble(a), ['skill-route', 'plugin-route']);
  event(a, 'user/message', user('路由检查 查看文档'));
  event(a, 'user/message', { ...user('路由检查 查看文档'), source: { kind: 'runtime-context' } });
  assert.deepEqual(await assemble(a), []);
  claim(b, 1, '查看文档');
  assert.deepEqual(await assemble(b), ['plugin-route']);
  claim(a, 1, '路由检查');
  event(a, 'turn/abort', {});
  event(a, 'turn/start', { turn: 2 });
  claim(a, 1, '路由检查');
  event(a, 'user/message', { ...user('查看文档'), source: { kind: 'agent-instructions' } });
  assert.deepEqual(await assemble(a), []);
  event(a, 'user/message', user('路由检查'));
  assert.deepEqual(await assemble(a), ['skill-route']);
  console.log('Testing fallback with two intentionally invalid tables');
  writeFileSync(skillTablePath, '{');
  save(pluginTablePath, { routes: [{ owner: 'broken', keywords: 'abc' }] });
  assert.equal(matchSkills('路由检查', skill)[0].name, 'main');
  assert.match(routePluginHint('查看文档', plugin), /check/);
  save(skillTablePath, { skills: {
    'guide-index': { en: ['guide'], w: 3 },
    'guide-entry': { en: ['guide reference'], w: 3 },
  }, rules: { families: ['guide'], routers: ['guide-index'] } });
  assert.equal(matchSkills('guide reference', skill)[0].name, 'guide-entry');
  assert.equal(matchSkills('which skill for guide reference', skill)[0].name, 'guide-index');
  save(skillTablePath, { skills: { next: { zh: ['全新测试'], w: 3 } } });
  save(pluginTablePath, { routes: [] });
  assert.equal(matchSkills('全新测试', skill)[0].name, 'next');
  assert.deepEqual(matchPlugins('查看文档', plugin), []);
  console.log('PASS routing events, isolation, gates, aliases, BOM, reload and last-good recovery');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
