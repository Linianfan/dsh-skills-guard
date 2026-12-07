import fs from 'node:fs';
import path from 'node:path';

const CORE_HEADING_RE = /(概览|简介|核心|流程|步骤|工作流|规则|铁律|原则|红线|清单|格式|输出|验收|避坑|禁用|overview|workflow|steps|rules|checklist|quick|when to use|protocol|process|usage)/i;

function sliceByBytes(str, maxBytes) {
  const s = String(str || '');
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (Buffer.byteLength(s.slice(0, mid), 'utf8') <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo);
}

export function parseSkillDoc(rawText) {
  const text = String(rawText || '');
  const lines = text.split(/\r?\n/);
  let bodyStartLine = 0;
  let name = '';
  let description = '';

  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < Math.min(lines.length, 60); i++) {
      if (lines[i].trim() === '---') {
        const fmStr = lines.slice(1, i).join('\n');
        const mName = /^name:\s*(.+)$/m.exec(fmStr);
        if (mName) name = mName[1].trim().replace(/^['"]|['"]$/g, '');
        const mDesc = /^description:\s*(.+)$/m.exec(fmStr);
        if (mDesc && !['>-', '|', '>', '|-'].includes(mDesc[1].trim())) {
          description = mDesc[1].trim().replace(/^['"]|['"]$/g, '');
        } else {
          const blk = /^description:\s*[>|]-?\s*\n((?:[ \t]+.+\n?)+)/m.exec(fmStr);
          if (blk) description = blk[1].replace(/^[ \t]+/gm, '').replace(/\n+/g, ' ').trim();
        }
        bodyStartLine = i + 1;
        break;
      }
    }
  }

  const parseAtLevel = (regex) => {
    const secs = [];
    let inFence = false;
    let cur = { title: '(Preamble)', startLine: bodyStartLine + 1, endLine: lines.length, lines: [] };
    for (let idx = bodyStartLine; idx < lines.length; idx++) {
      const ln = lines[idx];
      if (/^\s*```/.test(ln)) inFence = !inFence;
      if (!inFence) {
        const m = regex.exec(ln);
        if (m) {
          cur.endLine = idx;
          if (cur.lines.join('\n').trim()) secs.push(cur);
          cur = { title: m[1].trim(), startLine: idx + 1, endLine: lines.length, lines: [ln] };
          continue;
        }
      }
      cur.lines.push(ln);
    }
    cur.endLine = lines.length;
    if (cur.lines.join('\n').trim()) secs.push(cur);
    return secs;
  };

  let sections = parseAtLevel(/^##\s+(.+)$/);
  if (sections.filter((s) => s.title !== '(Preamble)').length === 0) {
    sections = parseAtLevel(/^#{1,3}\s+(.+)$/);
  }
  for (const s of sections) {
    s.body = s.lines.join('\n').trim();
    s.bytes = Buffer.byteLength(s.body, 'utf8');
  }

  return { name, description, sections, totalBytes: Buffer.byteLength(text, 'utf8'), totalLines: lines.length };
}

export function extractCompact(rawText, skillNameHint = '', maxBytes = 3600) {
  const doc = parseSkillDoc(rawText);
  const titleName = doc.name || skillNameHint || 'skill';
  if (doc.totalBytes <= maxBytes) {
    const clean = String(rawText || '').trim();
    const out = `${clean}\n\n[full-in-budget: ${doc.totalBytes} B / ${doc.totalLines} lines]`;
    return {
      text: out,
      origBytes: doc.totalBytes,
      returnedBytes: Buffer.byteLength(out, 'utf8'),
      headings: doc.sections.map((s) => s.title).filter((t) => t !== '(Preamble)'),
    };
  }

  const headerParts = [`# ${titleName}`];
  if (doc.description) headerParts.push(`> ${sliceByBytes(doc.description, 380)}`);

  const tocLines = ['## 目录 / Sections (mode="section" 按节拉取)'];
  let n = 1;
  for (const s of doc.sections) {
    if (s.title === '(Preamble)') continue;
    const line = `${n++}. ${s.title} [L${s.startLine}-${s.endLine}, ${s.bytes}B]`;
    if (Buffer.byteLength(tocLines.join('\n') + '\n' + line, 'utf8') > Math.floor(maxBytes * 0.42)) {
      tocLines.push(`... (共 ${doc.sections.length} 节)`);
      break;
    }
    tocLines.push(line);
  }
  const tocBlock = tocLines.join('\n');

  const ranked = doc.sections
    .filter((s) => s.body)
    .map((s, idx) => {
      let prio = 0;
      if (s.title === '(Preamble)' || idx <= 1) prio += 30;
      if (CORE_HEADING_RE.test(s.title)) prio += 50;
      if (/example|示例|参考|附录|appendix|history|changelog/i.test(s.title)) prio -= 20;
      return { s, idx, prio };
    })
    .sort((a, b) => b.prio - a.prio || a.idx - b.idx);

  const overhead = Buffer.byteLength(headerParts.join('\n') + '\n\n' + tocBlock, 'utf8') + 220;
  const budget = Math.max(600, maxBytes - overhead);
  const chosen = [];
  let used = 0;

  for (const item of ranked) {
    const body = item.s.body;
    const bodyB = Buffer.byteLength(body, 'utf8');
    if (used === 0 && bodyB > budget) {
      chosen.push({ idx: item.idx, text: sliceByBytes(body, Math.max(200, budget - 40)).trimEnd() + '\n...(truncated; pull section)' });
      used = budget;
      break;
    }
    if (used + bodyB + 2 <= budget) {
      chosen.push({ idx: item.idx, text: body });
      used += bodyB + 2;
    } else if (budget - used >= 320) {
      chosen.push({ idx: item.idx, text: sliceByBytes(body, budget - used - 40).trimEnd() + '\n...(section truncated)' });
      used = budget;
      break;
    }
  }

  chosen.sort((a, b) => a.idx - b.idx);
  const bodyBlock = chosen.map((c) => c.text).join('\n\n');
  const prelim = [headerParts.join('\n'), tocBlock, bodyBlock].filter(Boolean).join('\n\n');
  const retBytes = Buffer.byteLength(prelim, 'utf8');
  const savedPct = doc.totalBytes > 0 ? Math.max(0, Math.round((1 - retBytes / doc.totalBytes) * 100)) : 0;
  const footer = `\n\n[compact: ${retBytes} B / ${doc.totalBytes} B (${doc.totalLines} lines), saved ${savedPct}% — use mode="section", section="<heading>" for details]`;
  const finalOut = prelim + footer;

  return {
    text: finalOut,
    origBytes: doc.totalBytes,
    returnedBytes: Buffer.byteLength(finalOut, 'utf8'),
    headings: doc.sections.map((s) => s.title).filter((t) => t !== '(Preamble)'),
  };
}

export function extractSection(rawText, sectionQuery, maxBytes = 4800) {
  const doc = parseSkillDoc(rawText);
  const q = String(sectionQuery || '').trim().toLowerCase();
  if (!q) {
    return {
      error: 'section parameter is required when mode="section"',
      headings: doc.sections.map((s) => s.title).filter((t) => t !== '(Preamble)'),
    };
  }

  const norm = (s) => s.toLowerCase().replace(/[`*_#:\s]/g, '');
  const qn = norm(q);
  const scored = doc.sections
    .filter((s) => s.title !== '(Preamble)')
    .map((s) => {
      const tl = s.title.toLowerCase();
      const tn = norm(s.title);
      let score = 0;
      if (tl === q || tn === qn) score = 100;
      else if (tl.includes(q) || tn.includes(qn)) score = 70;
      else {
        const tokens = q.split(/\s+/).filter(Boolean);
        const hits = tokens.filter((t) => tl.includes(t) || tn.includes(norm(t))).length;
        if (hits > 0) score = 20 * hits;
      }
      return { s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!scored.length) {
    return {
      error: `Section "${sectionQuery}" not found`,
      headings: doc.sections.map((s) => s.title).filter((t) => t !== '(Preamble)'),
    };
  }
  const best = scored[0].s;
  const body = Buffer.byteLength(best.body, 'utf8') > maxBytes
    ? sliceByBytes(best.body, maxBytes - 100).trimEnd() + `\n\n...(truncated at ${maxBytes} B; full lines L${best.startLine}-${best.endLine})`
    : best.body;
  const out = `${body}\n\n[section "${best.title}" L${best.startLine}-${best.endLine} (${best.bytes} B)]`;
  return {
    title: best.title,
    startLine: best.startLine,
    endLine: best.endLine,
    origBytes: doc.totalBytes,
    returnedBytes: Buffer.byteLength(out, 'utf8'),
    text: out,
  };
}

export function readSkillRef(skillDir, relPath, maxBytes = 4800) {
  const rawRel = String(relPath || '').trim();
  if (!rawRel) return { error: 'empty ref path' };
  const base = path.resolve(skillDir);
  const target = path.resolve(base, rawRel);
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { error: `Path traversal blocked: "${relPath}" must stay inside skill directory` };
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    return { error: `Reference file not found: ${relPath}` };
  }
  const full = fs.readFileSync(target, 'utf8');
  const origBytes = Buffer.byteLength(full, 'utf8');
  const capped = origBytes > maxBytes
    ? sliceByBytes(full, maxBytes - 100).trimEnd() + `\n\n...(truncated at ${maxBytes} B; full file: ${target.replace(/\\/g, '/')})`
    : full;
  return {
    path: target.replace(/\\/g, '/'),
    origBytes,
    returnedBytes: Buffer.byteLength(capped, 'utf8'),
    text: capped,
  };
}
