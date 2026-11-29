import { Index, tokens, comparisonParts, splitSentences } from './search-core.js';

let index = null;
let meta = null;
const shards = new Map();

async function bin(name, Type) {
  const r = await fetch('data/' + name);
  if (!r.ok) throw new Error(name + ' ' + r.status);
  const buf = await r.arrayBuffer();
  return Type === Uint8Array ? new Uint8Array(buf) : new Type(buf);
}

async function json(name) {
  const r = await fetch('data/' + name);
  if (!r.ok) throw new Error(name + ' ' + r.status);
  return r.json();
}

async function init() {
  if (index) return meta;
  const t0 = performance.now();
  meta = await json('meta.json');
  const [terms, df, offsets, postings, lens, pdoc, docs] = await Promise.all([
    json('terms.json'), bin('df.bin', Uint32Array), bin('off.bin', Uint32Array), bin('post.bin', Uint8Array),
    bin('len.bin', Uint16Array), bin('pdoc.bin', Uint16Array), json('docs.json'),
  ]);
  index = new Index({ terms, df, offsets, postings, lens, pdoc, docs });
  meta.loadMs = Math.round(performance.now() - t0);
  return meta;
}

async function shard(s) {
  if (shards.has(s)) return shards.get(s);
  const p = json(`p/${String(s).padStart(3, '0')}.json`);
  shards.set(s, p);
  if (shards.size > 24) shards.delete(shards.keys().next().value);
  return p;
}

async function passage(pid) {
  const items = await shard(Math.floor(pid / meta.shard));
  const [section, text] = items[pid % meta.shard];
  const d = index.pdoc[pid];
  return { pid, doc: d, title: index.docs.titles[d], src: index.docs.src[d], section, text };
}

function merge(lists, k) {
  const out = [];
  const seen = new Set();
  for (let i = 0; out.length < k && lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const h = l[i];
      if (h && !seen.has(h.pid)) { seen.add(h.pid); out.push(h); }
      if (out.length >= k) break;
    }
  }
  return out;
}

async function search(q, k = 6) {
  await init();
  const t0 = performance.now();
  const parts = comparisonParts(q);
  let hits;
  let mode = 'single';
  if (parts) {
    mode = 'compare';
    const per = Math.ceil(k / 2);
    hits = merge([index.search(parts[0], { k: per, perDoc: 2 }), index.search(parts[1], { k: per, perDoc: 2 }), index.search(q, { k })], k);
  } else {
    hits = index.search(q, { k, perDoc: 2 });
  }
  const out = await Promise.all(hits.map(async (h) => ({ ...(await passage(h.pid)), score: h.score })));
  return { mode, parts, hits: out, ms: Math.round(performance.now() - t0) };
}

// Pick the sentences that carry most of the question's rare words.
function extract(q, hits, n = 4) {
  const qt = [...new Set(tokens(q))];
  const w = new Map(qt.map((t) => [t, index.idf(t)]));
  const cands = [];
  hits.forEach((h, i) => {
    splitSentences(h.text).forEach((s, j) => {
      const st = new Set(tokens(s));
      let sc = 0;
      for (const t of qt) if (st.has(t)) sc += w.get(t);
      if (sc <= 0) return;
      sc *= 1 / (1 + i * 0.15) * (j === 0 ? 1.15 : 1);
      if (s.length > 400) sc *= 0.7;
      cands.push({ s, cite: i + 1, sc });
    });
  });
  cands.sort((a, b) => b.sc - a.sc);
  const picked = [];
  const used = new Map();
  for (const c of cands) {
    if ((used.get(c.cite) || 0) >= 2) continue;
    used.set(c.cite, (used.get(c.cite) || 0) + 1);
    picked.push(c);
    if (picked.length >= n) break;
  }
  return picked;
}

async function doc(d) {
  await init();
  const first = index.docs.first[d];
  const count = index.docs.count[d];
  const ps = [];
  for (let i = 0; i < count; i++) ps.push(await passage(first + i));
  return { doc: d, title: index.docs.titles[d], src: index.docs.src[d], rev: index.docs.rev[d], passages: ps };
}

function inGroup(d, group) {
  if (group == null) return true;
  const phrase = /phrasebook$/i.test(index.docs.titles[d]);
  if (group === 'p') return phrase;
  return index.docs.src[d] === Number(group) && !phrase;
}

function titles(prefix, group, limit = 80) {
  const p = prefix.trim().toLowerCase();
  const out = [];
  const T = index.docs.titles;
  for (let d = 0; d < T.length && out.length < limit; d++) {
    if (!inGroup(d, group)) continue;
    if (!p || T[d].toLowerCase().startsWith(p)) out.push([d, T[d]]);
  }
  if (p && out.length < limit) {
    for (let d = 0; d < T.length && out.length < limit; d++) {
      if (!inGroup(d, group)) continue;
      const t = T[d].toLowerCase();
      if (!t.startsWith(p) && t.includes(p)) out.push([d, T[d]]);
    }
  }
  return out;
}

self.onmessage = async (e) => {
  const { id, op, args } = e.data;
  try {
    let result;
    if (op === 'init') result = await init();
    else if (op === 'search') result = await search(args.q, args.k);
    else if (op === 'extract') { await init(); result = extract(args.q, args.hits, args.n); }
    else if (op === 'doc') result = await doc(args.d);
    else if (op === 'titles') { await init(); result = titles(args.prefix, args.src, args.limit); }
    else if (op === 'random') { await init(); const d = Math.floor(Math.random() * index.docs.titles.length); result = [d, index.docs.titles[d]]; }
    else if (op === 'find') { await init(); const t = args.title.toLowerCase(); result = index.docs.titles.findIndex((x) => x.toLowerCase() === t); }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
