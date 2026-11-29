// Turn raw/*.jsonl into the offline library under data/:
// passages in shards, a packed BM25 index and the document list.
// usage: node tools/build-index.mjs [rawDir] [outDir]
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { tokens, writeVarint } from '../search-core.js';

const RAW = process.argv[2] || 'raw';
const OUT = process.argv[3] || 'data';
const SHARD = 2000;
const SKIP = /^(references|notes|see also|external links|further reading|bibliography|citations|sources|footnotes|gallery|works cited|explanatory notes|notes and references|references and notes|selected works|filmography|discography|primary sources|secondary sources)$/i;

function stripMath(t) {
  let out = '';
  let i = 0;
  while (i < t.length) {
    const j = t.indexOf('{\\displaystyle', i);
    if (j < 0) { out += t.slice(i); break; }
    out += t.slice(i, j);
    let depth = 0, k = j;
    for (; k < t.length; k++) {
      if (t[k] === '{') depth++;
      else if (t[k] === '}') { depth--; if (depth === 0) { k++; break; } }
    }
    i = k;
  }
  return out;
}

function sections(text) {
  const out = [];
  let cur = { title: '', level: 1, lines: [] };
  let skipLevel = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const h = line.match(/^(={2,6})\s*(.*?)\s*\1$/);
    if (h) {
      const level = h[1].length;
      if (skipLevel && level > skipLevel) continue;
      skipLevel = 0;
      if (cur.lines.length) out.push(cur);
      if (SKIP.test(h[2])) { skipLevel = level; cur = { title: h[2], level, lines: [] }; continue; }
      cur = { title: h[2], level, lines: [] };
      continue;
    }
    if (skipLevel) continue;
    if (line) cur.lines.push(line);
  }
  if (cur.lines.length && !skipLevel) out.push(cur);
  return out;
}

function chunk(lines, target = 700, max = 1100) {
  const parts = [];
  for (const l of lines) {
    if (l.length <= max) { parts.push(l); continue; }
    let buf = '';
    for (const s of l.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [l]) {
      if (buf && buf.length + s.length > target) { parts.push(buf.trim()); buf = ''; }
      buf += s;
    }
    if (buf.trim()) parts.push(buf.trim());
  }
  const out = [];
  let buf = '';
  for (const p of parts) {
    if (buf && buf.length + p.length + 1 > target) { out.push(buf); buf = ''; }
    buf = buf ? buf + '\n' + p : p;
  }
  if (buf) out.push(buf);
  return out.filter((p) => p.length >= 60 || out.length === 1);
}

async function* readJsonl(file) {
  if (!fs.existsSync(file)) return;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) yield JSON.parse(line);
}

const docs = { titles: [], src: [], rev: [], first: [], count: [] };
const passages = [];
const seen = new Set();
const capFor = (src, title) => (src === 0 ? 9000 : /phrasebook$/i.test(title) ? 32000 : 20000);

for (const [src, file] of [[0, 'wikipedia.jsonl'], [1, 'wikivoyage.jsonl']]) {
  const arts = [];
  for await (const a of readJsonl(path.join(RAW, file))) {
    if (a.missing || !a.text) continue;
    const key = src + ':' + a.pageid;
    if (seen.has(key)) continue;
    seen.add(key);
    arts.push(a);
  }
  arts.sort((x, y) => x.title.localeCompare(y.title, 'en'));
  for (const a of arts) {
    const cap = capFor(src, a.title);
    let used = 0;
    const ps = [];
    for (const s of sections(stripMath(a.text))) {
      if (used >= cap) break;
      for (const p of chunk(s.lines)) {
        if (used >= cap) break;
        ps.push([s.title, p]);
        used += p.length;
      }
    }
    if (!ps.length) continue;
    const d = docs.titles.length;
    docs.titles.push(a.title);
    docs.src.push(src);
    docs.rev.push(a.revid || 0);
    docs.first.push(passages.length);
    docs.count.push(ps.length);
    for (const [sec, text] of ps) passages.push([d, sec, text]);
  }
}
console.log('docs', docs.titles.length, 'passages', passages.length);

const post = new Map();
const lens = new Uint16Array(passages.length);
passages.forEach(([d, sec, text], pid) => {
  const toks = [...tokens(docs.titles[d]), ...tokens(docs.titles[d]), ...tokens(sec), ...tokens(text)];
  lens[pid] = Math.min(65535, toks.length);
  const tf = new Map();
  for (const w of toks) tf.set(w, (tf.get(w) || 0) + 1);
  for (const [w, n] of tf) {
    let l = post.get(w);
    if (!l) post.set(w, (l = []));
    l.push(pid, n);
  }
});
const terms = [...post.keys()].sort();
const df = new Uint32Array(terms.length);
const offsets = new Uint32Array(terms.length + 1);
const bytes = [];
terms.forEach((w, i) => {
  offsets[i] = bytes.length;
  const l = post.get(w);
  df[i] = l.length / 2;
  let prev = -1;
  for (let j = 0; j < l.length; j += 2) {
    writeVarint(bytes, (l[j] - prev) * 4 + Math.min(l[j + 1], 4) - 1);
    prev = l[j];
  }
});
offsets[terms.length] = bytes.length;
const pdoc = new Uint16Array(passages.length);
passages.forEach(([d], i) => { pdoc[i] = d; });
if (docs.titles.length > 65535) throw new Error('too many docs for Uint16 map');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'p'), { recursive: true });
const w = (name, buf) => fs.writeFileSync(path.join(OUT, name), buf);
w('terms.json', JSON.stringify(terms));
w('df.bin', Buffer.from(df.buffer));
w('off.bin', Buffer.from(offsets.buffer));
w('post.bin', Buffer.from(Uint8Array.from(bytes)));
w('len.bin', Buffer.from(lens.buffer));
w('pdoc.bin', Buffer.from(pdoc.buffer));
w('docs.json', JSON.stringify(docs));
const shards = Math.ceil(passages.length / SHARD);
for (let s = 0; s < shards; s++) {
  const items = passages.slice(s * SHARD, (s + 1) * SHARD).map(([, sec, text]) => [sec, text]);
  w(`p/${String(s).padStart(3, '0')}.json`, JSON.stringify(items));
}
const files = fs.readdirSync(OUT).filter((f) => f !== 'p').concat(
  fs.readdirSync(path.join(OUT, 'p')).map((f) => 'p/' + f));
const sizes = Object.fromEntries(files.map((f) => [f, fs.statSync(path.join(OUT, f)).size]));
const total = Object.values(sizes).reduce((a, b) => a + b, 0);
const meta = {
  version: new Date().toISOString().slice(0, 10).replaceAll('-', ''),
  built: new Date().toISOString(),
  docs: docs.titles.length,
  wikipedia: docs.src.filter((s) => s === 0).length,
  wikivoyage: docs.src.filter((s) => s === 1).length,
  passages: passages.length,
  terms: terms.length,
  shard: SHARD,
  shards,
  bytes: total,
  files: sizes,
};
w('meta.json', JSON.stringify(meta, null, 1));
console.log(JSON.stringify({ ...meta, files: undefined }, null, 1));
