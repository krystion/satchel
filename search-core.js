// Tokenizer and BM25 search over the packed index. Used by the browser worker
// and by the Node build/eval scripts, so both always tokenize the same way.

const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in ' +
  'into is it its me my of on or our so than that the their them then there these they this those to was we were ' +
  'what when where which who whom why will with would you your about also any all more most other some such only ' +
  'own same very just should now over under again further once here both each few nor not too up down out off ' +
  'between through during before after above below s t don us vs versus compare comparison difference explain tell ' +
  'please much many way ways one get got like make made use used using').split(' '));

export function fold(s) {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function stem(w) {
  if (w.length <= 3 || /[0-9]/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('s') && !/(ss|us|is|ys)$/.test(w)) w = w.slice(0, -1);
  if ((w.endsWith('elling') && w.length >= 9) || (w.endsWith('elled') && w.length >= 8)) return w.replace(/l(?:ing|ed)$/, '');
  if (w.endsWith('ing') && w.length >= 7) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length >= 6 && !w.endsWith('eed')) return w.slice(0, -2);
  return w;
}

export function tokens(s) {
  const out = [];
  for (const m of fold(s).matchAll(/[a-z0-9]+/g)) {
    const w = m[0];
    if (w.length < 2 || w.length > 24 || STOP.has(w)) continue;
    if (/^[0-9]+$/.test(w) && w.length > 4) continue;
    out.push(stem(w));
  }
  return out;
}

export function writeVarint(arr, n) {
  while (n >= 128) { arr.push((n & 127) | 128); n = Math.floor(n / 128); }
  arr.push(n);
}

// Packed index: terms (sorted), df, offsets into postings, postings bytes,
// passage lengths, passage -> doc map, doc titles.
export class Index {
  constructor({ terms, df, offsets, postings, lens, pdoc, docs }) {
    this.terms = terms;
    this.df = df;
    this.offsets = offsets;
    this.postings = postings;
    this.lens = lens;
    this.pdoc = pdoc;
    this.docs = docs;
    this.N = lens.length;
    let sum = 0;
    for (let i = 0; i < lens.length; i++) sum += lens[i];
    this.avg = sum / this.N;
    this.scores = new Float32Array(this.N);
    this.titleTerms = new Map();
    docs.titles.forEach((t, d) => {
      const ts = new Set(tokens(t));
      for (const w of ts) {
        if (!this.titleTerms.has(w)) this.titleTerms.set(w, []);
        this.titleTerms.get(w).push(d);
      }
    });
    this.titleLen = docs.titles.map((t) => new Set(tokens(t)).size || 1);
    this.titleSet = new Set(docs.titles.map((t) => fold(t)));
  }

  // Words a reader means but articles title differently: "by train" is
  // "Rail travel in ...", "in Spanish" is the Spanish phrasebook.
  expand(query, q) {
    const extra = [];
    if (/\b(?:trains?|by train|train (?:station|ticket|pass|travel))\b/i.test(query) && !/\btraining\b/i.test(query)) extra.push('rail');
    for (const m of query.matchAll(/\bin ([A-Za-z][a-z]+(?: [A-Z][a-z]+)?)\b/g)) {
      if (this.titleSet.has(fold(m[1]) + ' phrasebook')) { extra.push('phrasebook'); break; }
    }
    return extra.length ? q.concat(extra.filter((w) => !q.includes(w))) : q;
  }

  termId(w) {
    let lo = 0, hi = this.terms.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = this.terms[mid];
      if (t === w) return mid;
      if (t < w) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  idf(w) {
    const id = this.termId(w);
    if (id < 0) return 0;
    const df = this.df[id];
    return Math.log(1 + (this.N - df + 0.5) / (df + 0.5));
  }

  // Docs whose title is covered by the query, with the share of the title matched.
  titleHits(qterms) {
    const hit = new Map();
    for (const w of new Set(qterms)) {
      for (const d of this.titleTerms.get(w) || []) hit.set(d, (hit.get(d) || 0) + 1);
    }
    const out = new Map();
    for (const [d, n] of hit) {
      const cover = n / this.titleLen[d];
      if (cover >= 0.999) out.set(d, 1);
      else if (cover >= 0.5 && n >= 2) out.set(d, 0.5);
    }
    return out;
  }

  search(query, { k = 8, perDoc = 2, docFilter = null } = {}) {
    const q0 = tokens(query);
    if (!q0.length) return [];
    const q = this.expand(query, q0);
    const counts = new Map();
    for (const w of q) counts.set(w, (counts.get(w) || 0) + 1);
    const k1 = 1.2, b = 0.72;
    const scores = this.scores;
    const touched = [];
    const P = this.postings;
    for (const [w, qtf] of counts) {
      const id = this.termId(w);
      if (id < 0) continue;
      const df = this.df[id];
      const idf = Math.log(1 + (this.N - df + 0.5) / (df + 0.5)) * (qtf > 1 ? 1.3 : 1);
      let pos = this.offsets[id];
      const end = this.offsets[id + 1];
      let pid = -1;
      while (pos < end) {
        let v = 0, mul = 1, byte;
        do { byte = P[pos++]; v += (byte & 127) * mul; mul *= 128; } while (byte & 128);
        pid += Math.floor(v / 4);
        const tf = (v & 3) + 1;
        if (scores[pid] === 0) touched.push(pid);
        scores[pid] += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * this.lens[pid] / this.avg));
      }
    }
    const titles = this.titleHits(q);
    const cands = [];
    for (const pid of touched) {
      const d = this.pdoc[pid];
      let s = scores[pid];
      scores[pid] = 0;
      if (docFilter && !docFilter(d)) continue;
      const th = titles.get(d);
      if (th) s *= 1 + 0.6 * th;
      cands.push([s, pid, d]);
    }
    cands.sort((a, b2) => b2[0] - a[0]);
    const per = new Map();
    const out = [];
    for (const [s, pid, d] of cands) {
      const n = per.get(d) || 0;
      if (n >= perDoc) continue;
      per.set(d, n + 1);
      out.push({ pid, doc: d, score: s });
      if (out.length >= k) break;
    }
    return out;
  }
}

// Split a question like "X vs Y" / "difference between X and Y" into its two subjects.
export function comparisonParts(query) {
  const q = query.trim().replace(/[?.!]+$/, '');
  let m = q.match(/^(?:what(?:'s| is| are)? the )?(?:main )?differences? between (.+?) and (.+)$/i)
    || q.match(/^compare (.+?) (?:and|with|to|vs\.?|versus) (.+)$/i)
    || q.match(/^(.+?) (?:vs\.?|versus|or|compared (?:to|with)) (.+)$/i)
    || q.match(/^how (?:does|do|is|are) (.+?) (?:differ from|compare (?:to|with)) (.+)$/i);
  if (!m) return null;
  const a = m[1].replace(/^(?:is|are|should i (?:use|choose|pick)|which is better,?)\s+/i, '').trim();
  const b = m[2].replace(/\b(?:better|worse)\b.*$/i, '').trim();
  if (a.length < 2 || b.length < 2 || a.split(' ').length > 6 || b.split(' ').length > 6) return null;
  return [a, b];
}

export function splitSentences(text) {
  return text.replace(/\s+/g, ' ').match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((s) => s.trim()).filter((s) => s.length > 20) || [];
}
