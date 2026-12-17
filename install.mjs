#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.dirname(__filename);

function usage() {
  console.log(`dsh-skills-guard v1.0.1 installer

Usage:
  node install.mjs [options]

Options:
  --profile <name>   DSH profile to wire into ~/.dsh/profiles/<name> (default: desktop)
  --skill-only       Only install skills/skills-guard/SKILL.md into ~/.dsh/skills/
  --dry-run          Print planned operations without writing any files
  --doctor           Check installation state in ~/.dsh and exit
  -h, --help         Show this help message
`);
}

function parseArgs(argv) {
  const opts = { profile: 'desktop', skillOnly: false, dryRun: false, doctor: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--profile' && argv[i + 1]) opts.profile = argv[++i];
    else if (a === '--skill-only') opts.skillOnly = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--doctor') opts.doctor = true;
    else if (a === '-h' || a === '--help') opts.help = true;
  }
  return opts;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(sp, dp);
    else fs.copyFileSync(sp, dp);
  }
}

function doctor(dshHome, profile) {
  const pluginDir = path.join(dshHome, 'plugins', 'dsh-skills-guard');
  const nmLink = path.join(dshHome, 'profiles', profile, 'node_modules', 'dsh-skills-guard');
  const skillFile = path.join(dshHome, 'skills', 'skills-guard', 'SKILL.md');
  const cfgFile = path.join(dshHome, 'skills-guard.config.json');
  const trigFile = path.join(dshHome, 'skill-triggers.json');
  console.log('dsh-skills-guard doctor:');
  console.log(`  DSH_HOME     : ${dshHome}`);
  console.log(`  Plugin copy  : ${fs.existsSync(path.join(pluginDir, 'index.js')) ? 'OK' : 'MISSING'} (${pluginDir})`);
  console.log(`  Profile link : ${fs.existsSync(nmLink) ? 'OK' : 'MISSING'} (${nmLink})`);
  console.log(`  Skill manual : ${fs.existsSync(skillFile) ? 'OK' : 'MISSING'} (${skillFile})`);
  console.log(`  Config file  : ${fs.existsSync(cfgFile) ? 'OK' : 'DEFAULT'} (${cfgFile})`);
  console.log(`  Trigger table: ${fs.existsSync(trigFile) ? 'OK' : 'MISSING'} (${trigFile})`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return;
  }
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  if (opts.doctor) {
    doctor(dshHome, opts.profile);
    return;
  }

  const actions = [];
  const skillSrc = path.join(REPO_ROOT, 'skills', 'skills-guard', 'SKILL.md');
  const skillDst = path.join(dshHome, 'skills', 'skills-guard', 'SKILL.md');
  actions.push(`Install skill -> ${skillDst}`);

  const pluginDst = path.join(dshHome, 'plugins', 'dsh-skills-guard');
  const cfgDst = path.join(dshHome, 'skills-guard.config.json');
  const trigDst = path.join(dshHome, 'skill-triggers.json');
  const plugTrigDst = path.join(dshHome, 'plugin-triggers.json');
  const profLink = path.join(dshHome, 'profiles', opts.profile, 'node_modules', 'dsh-skills-guard');

  if (!opts.skillOnly) {
    actions.push(`Copy plugin runtime -> ${pluginDst}`);
    actions.push(`Wire profile symlink/junction -> ${profLink}`);
    if (!fs.existsSync(cfgDst)) actions.push(`Initialize default config -> ${cfgDst}`);
    if (!fs.existsSync(trigDst)) actions.push(`Initialize example skill triggers -> ${trigDst}`);
    if (!fs.existsSync(plugTrigDst)) actions.push(`Initialize example plugin triggers -> ${plugTrigDst}`);
  }

  if (opts.dryRun) {
    console.log('[dry-run] Planned actions:');
    for (const a of actions) console.log('  -', a);
    return;
  }

  fs.mkdirSync(path.dirname(skillDst), { recursive: true });
  fs.copyFileSync(skillSrc, skillDst);
  console.log('[ok] Installed companion skill:', skillDst);

  if (opts.skillOnly) return;

  for (const item of ['index.js', 'route.js', 'route-plugins.js', 'cordis.patch.yml', 'package.json']) {
    fs.mkdirSync(pluginDst, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, item), path.join(pluginDst, item));
  }
  copyDir(path.join(REPO_ROOT, 'lib'), path.join(pluginDst, 'lib'));
  copyDir(path.join(REPO_ROOT, 'skills'), path.join(pluginDst, 'skills'));
  console.log('[ok] Copied plugin runtime:', pluginDst);

  fs.mkdirSync(path.dirname(profLink), { recursive: true });
  if (fs.existsSync(profLink)) fs.rmSync(profLink, { recursive: true, force: true });
  fs.symlinkSync(pluginDst, profLink, process.platform === 'win32' ? 'junction' : 'dir');
  console.log('[ok] Linked into profile node_modules:', profLink);

  if (!fs.existsSync(cfgDst)) {
    fs.copyFileSync(path.join(REPO_ROOT, 'examples', 'skills-guard.config.example.json'), cfgDst);
    console.log('[ok] Created config:', cfgDst);
  }
  if (!fs.existsSync(trigDst)) {
    fs.copyFileSync(path.join(REPO_ROOT, 'examples', 'skill-triggers.example.json'), trigDst);
    console.log('[ok] Created example skill triggers:', trigDst);
  }
  if (!fs.existsSync(plugTrigDst)) {
    fs.copyFileSync(path.join(REPO_ROOT, 'examples', 'plugin-triggers.example.json'), plugTrigDst);
    console.log('[ok] Created example plugin triggers:', plugTrigDst);
  }

  console.log('\nNext step: restart DeepSeek Harness to load the plugin and tools.');
}

main();
