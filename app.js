import * as engine from './engine.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : Math.round(b / 1e6) + ' MB');
const store = {
  get(k, d) { try { const v = localStorage.getItem('satchel.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('satchel.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};

const EXAMPLES = [
  ['Difference between heat exhaustion and heat stroke', 'comparison, first aid'],
  ['How long should water boil to be safe to drink, and does altitude change that?', 'synthesis across articles'],
  ['How did the printing press change Europe?', 'history, explanation'],
  ['Compare the Roman Republic and the Roman Empire', 'comparison'],
  ['What should I know before travelling around Japan by train?', 'travel guide'],
  ['How do I ask for water in Spanish?', 'phrasebook'],
  ['Why do vaccines need booster doses?', 'medicine, reasoning'],
  ['What causes the seasons on Earth?', 'science, explanation'],
];
const FIRST_AID = /\b(bleed|bleeding|burn|choking|cpr|resuscitat|unconscious|bite|sting|poison|overdose|seizure|stroke|heart attack|fracture|broken bone|hypotherm|frostbite|heat ?stroke|heat exhaustion|anaphyla|drown|shock|wound|sprain|concussion|first aid|snake)\b/i;

// ---------- worker ----------
const worker = new Worker('worker.js', { type: 'module' });
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => {
  const p = pending.get(e.data.id);
  if (!p) return;
  pending.delete(e.data.id);
  e.data.error ? p.reject(new Error(e.data.error)) : p.resolve(e.data.result);
};
const call = (op, args = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  worker.postMessage({ id, op, args });
});

// ---------- service worker and isolation ----------
async function setupSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!self.crossOriginIsolated && !sessionStorage.getItem('satchel-reloaded')) {
      sessionStorage.setItem('satchel-reloaded', '1');
      location.reload();
    }
  } catch (e) { console.warn('service worker', e); }
}

// ---------- library status ----------
let meta = null;
let vendor = [];
const libCache = () => 'satchel-library-' + (meta ? meta.version : 'x');

async function loadMeta() {
  try {
    const r = await fetch('data/meta.json', { cache: 'no-cache' });
    meta = await r.json();
  } catch (e) {
    const hit = await caches.match('data/meta.json', { ignoreSearch: true }).catch(() => null);
    meta = hit ? await hit.json() : null;
  }
  await loadVendor();
}

// The list of model runtime files. Without it the library would be saved
// with no runtime, so a failed fetch is retried and then read from storage.
async function loadVendor() {
  for (let i = 0; i < 3 && !vendor.length; i++) {
    try {
      const r = await fetch('vendor/files.json', { cache: 'no-cache' });
      if (r.ok) { vendor = await r.json(); break; }
    } catch (e) { /* tried below */ }
    const hit = await caches.match('vendor/files.json', { ignoreSearch: true }).catch(() => null);
    if (hit) vendor = await hit.json().catch(() => []);
    if (!vendor.length) await new Promise((ok) => setTimeout(ok, 400));
  }
}

function libraryFiles() {
  const data = Object.entries(meta.files).map(([f, b]) => ['data/' + f, b]);
  return [['data/meta.json', 2000], ['vendor/files.json', 500], ...data, ...vendor.map((v) => ['vendor/' + v[0], v[1]])];
}

async function librarySaved() {
  if (!meta || !vendor.length || !('caches' in self)) return false;
  const c = await caches.open(libCache());
  const keys = new Set((await c.keys()).map((r) => r.url));
  return libraryFiles().every(([f]) => keys.has(new URL(f, location.href).href));
}

async function saveLibrary() {
  const btn = $('#lib-save');
  btn.disabled = true;
  if (!vendor.length) await loadVendor();
  if (!vendor.length) {
    $('#lib-progress').textContent = 'Stopped: could not read the list of runtime files. Tap Save library to try again.';
    btn.disabled = false;
    return;
  }
  const files = libraryFiles();
  const total = files.reduce((a, [, b]) => a + b, 0);
  let done = 0;
  $('#lib-meter').hidden = false;
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch (e) { /* not granted */ }
  const c = await caches.open(libCache());
  const queue = files.slice();
  const run = async () => {
    while (queue.length) {
      const [f, b] = queue.shift();
      const hit = await c.match(f);
      if (!hit) {
        const r = await fetch(f, { cache: 'no-cache' });
        if (!r.ok) throw new Error(f + ' ' + r.status);
        await c.put(f, r);
      }
      done += b;
      $('#lib-meter span').style.width = Math.min(100, (100 * done) / total) + '%';
      $('#lib-progress').textContent = `${mb(done)} of ${mb(total)}`;
    }
  };
  try {
    await Promise.all([run(), run(), run()]);
    for (const k of await caches.keys()) if (k.startsWith('satchel-library-') && k !== libCache()) await caches.delete(k);
    $('#lib-progress').textContent = 'Saved. The library now opens with no signal.';
  } catch (e) {
    $('#lib-progress').textContent = 'Stopped: ' + e.message + '. Tap Save library to continue where it left off.';
  }
  btn.disabled = false;
  await refreshSetup();
}

// ---------- setup view ----------
let cached = {};
let chosen = store.get('model', 'light');

async function refreshSetup() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  $('#step-home').classList.toggle('done', standalone);
  if (standalone) $('#home-text').textContent = 'Running from the Home Screen.';
  const saved = await librarySaved();
  if (meta) {
    $('#lib-text').innerHTML = `${meta.docs.toLocaleString('en')} articles in ${meta.passages.toLocaleString('en')} passages: ` +
      `${meta.wikipedia.toLocaleString('en')} from Wikipedia (the Level 4 vital articles plus practical topics such as first aid and water purification) and ` +
      `${meta.wikivoyage.toLocaleString('en')} Wikivoyage travel guides and phrasebooks. ${mb(libraryFiles().reduce((a, [, b]) => a + b, 0))} including the search index and the model runtime. Text as of ${meta.built.slice(0, 10)}.`;
  } else {
    $('#lib-text').textContent = 'Library details are not available offline until the library has been saved once.';
  }
  $('#step-library').classList.toggle('done', saved);
  $('#lib-save').textContent = saved ? 'Saved' : 'Save library';
  $('#lib-save').disabled = saved || !meta;
  cached = await engine.cachedModels();
  if (chosen !== 'none' && !cached[chosen] && Object.keys(cached).length) chosen = Object.keys(cached)[0];
  $('#step-model').classList.toggle('done', chosen === 'none' || !!cached[chosen]);
  renderModels();
  renderState(saved);
  renderFacts(saved);
}

function renderModels() {
  const rows = [['none', 'Sources only', 0, 'No download. Shows the best sentences from the library with their sources.']]
    .concat(Object.values(engine.MODELS).map((m) => [m.id, m.name, m.bytes, m.note]));
  $('#models').innerHTML = rows.map(([id, name, bytes, note]) => {
    const have = id === 'none' || cached[id];
    const act = id === 'none' ? '' : have
      ? `<button type="button" class="link" data-remove="${id}">Remove</button>`
      : `<button type="button" class="go quiet" data-download="${id}">Download</button>`;
    return `<li><label><input type="radio" name="model" value="${id}" ${chosen === id ? 'checked' : ''} ${have ? '' : 'disabled'}> <span>${esc(name)}</span></label>
      <span class="act">${bytes ? `<span class="size">${mb(bytes)}</span>` : ''}${act}</span><span class="note">${esc(note)}</span></li>`;
  }).join('');
  $('#writer-label').textContent = chosen === 'none' || !cached[chosen] ? 'Sources only' : 'Writer: ' + engine.MODELS[chosen].name;
}

async function downloadModel(id) {
  const spec = engine.MODELS[id];
  $('#model-meter').hidden = false;
  $('#model-progress').textContent = 'Starting download of ' + spec.name;
  document.querySelectorAll('[data-download]').forEach((b) => { b.disabled = true; });
  try {
    try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch (e) { /* ignore */ }
    await engine.download(id, ({ loaded, total }) => {
      $('#model-meter span').style.width = (100 * loaded) / (total || spec.bytes) + '%';
      $('#model-progress').textContent = `${spec.name}: ${mb(loaded)} of ${mb(total || spec.bytes)}`;
    });
    chosen = id;
    store.set('model', id);
    $('#model-progress').textContent = spec.name + ' saved on this phone.';
  } catch (e) {
    $('#model-progress').textContent = 'Download stopped: ' + e.message;
  }
  await refreshSetup();
}

function renderState(saved) {
  const s = $('#state');
  const writer = chosen !== 'none' && cached[chosen];
  s.dataset.ok = saved ? '1' : '0';
  s.textContent = saved ? (writer ? 'Offline ready' : 'Library saved') : 'Not saved for offline';
}

async function renderFacts(saved) {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => null);
  const rows = [
    ['Library', saved ? 'saved, version ' + meta.version : 'not saved'],
    ['Writer', chosen === 'none' || !cached[chosen] ? 'none' : engine.MODELS[chosen].name],
    ['Storage used', est ? `${mb(est.usage || 0)} of ${mb(est.quota || 0)} allowed` : 'unknown'],
    ['Kept by the system', persisted == null ? 'unknown' : persisted ? 'yes' : 'not yet'],
    ['WebGPU', 'gpu' in navigator ? 'available' : 'not available, uses the CPU'],
    ['Threads', self.crossOriginIsolated ? `${navigator.hardwareConcurrency || '?'} (isolated)` : '1 (not isolated)'],
    ['Network', navigator.onLine ? 'online' : 'offline'],
  ];
  $('#facts').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
}

// ---------- ask ----------
let current = null;
let abort = null;

function citeHtml(text, n) {
  return text.replace(/\[(\d+(?:\s*[,;-]\s*\d+)*)\]/g, (m, inner) => {
    const nums = inner.split(/[,;-]/).map((x) => parseInt(x, 10)).filter((x) => x >= 1 && x <= n);
    if (!nums.length) return '';
    return nums.map((x) => `<sup class="cite"><button type="button" data-cite="${x}" aria-label="Source ${x}">${x}</button></sup>`).join('');
  });
}

function renderText(text, n) {
  const lines = esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').split(/\n+/);
  let html = '';
  let list = null;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const ul = l.match(/^[-*•]\s+(.*)/);
    const ol = l.match(/^\d+[.)]\s+(.*)/);
    const kind = ul ? 'ul' : ol ? 'ol' : null;
    if (kind !== list) { if (list) html += `</${list}>`; if (kind) html += `<${kind}>`; list = kind; }
    const body = citeHtml((ul || ol) ? (ul || ol)[1] : l.replace(/^#+\s*/, ''), n);
    html += kind ? `<li>${body}</li>` : `<p>${body}</p>`;
  }
  if (list) html += `</${list}>`;
  return html;
}

function renderSources(hits) {
  $('#answer-sources').innerHTML = hits.map((h, i) => `<li data-i="${i}"><button type="button" data-open="${h.doc}:${h.pid}">
    <b>${esc(h.title)}</b><span class="where">${h.src ? 'Wikivoyage' : 'Wikipedia'}${h.section ? ' &middot; ' + esc(h.section) : ''}</span>
    <span class="snip">${esc(h.text.slice(0, 220))}</span></button></li>`).join('');
}

async function ask(q) {
  q = q.trim();
  if (!q) return;
  abort?.abort();
  go('ask', false);
  history.replaceState(null, '', '#q=' + encodeURIComponent(q));
  $('#try').hidden = true;
  $('#answer').hidden = false;
  $('#answer-q').textContent = q;
  $('#answer-kind').textContent = 'Searching the library';
  $('#answer-text').innerHTML = '';
  $('#answer-run').textContent = '';
  $('#write-again').hidden = true;
  $('#answer-sources').innerHTML = '';
  let res;
  try {
    res = await call('search', { q, k: 6 });
  } catch (e) {
    $('#answer-kind').textContent = 'Library not available';
    $('#answer-text').innerHTML = `<p>${esc(meta ? 'Could not read the library: ' + e.message : 'Open Setup and save the library first.')}</p>`;
    return;
  }
  const hits = res.hits;
  current = { q, hits, text: '', kind: 'sources', at: Date.now() };
  renderSources(hits);
  const notice = FIRST_AID.test(q) ? '<p class="notice">If someone is in danger, call the local emergency number first. This is reference text, not a medical assessment.</p>' : '';
  if (!hits.length) {
    $('#answer-kind').textContent = 'Nothing found';
    $('#answer-text').innerHTML = '<p>The saved library has no passage that matches these words. Try other words or a broader topic.</p>';
    return;
  }
  const picks = await call('extract', { q, hits, n: 4 });
  const quick = picks.map((p) => `${p.s} [${p.cite}]`).join('\n');
  current.text = quick;
  $('#answer-kind').textContent = 'From the sources';
  $('#answer-text').innerHTML = notice + renderText(quick || 'The best matching passages are listed below.', hits.length);
  $('#answer-run').textContent = `${hits.length} passages found in ${res.ms} ms${res.mode === 'compare' ? `, searched "${res.parts[0]}" and "${res.parts[1]}" separately` : ''}`;
  if (chosen !== 'none' && cached[chosen]) await write(q, hits, notice);
}

async function write(q, hits, notice = '') {
  const spec = engine.MODELS[chosen];
  abort = new AbortController();
  const quickHtml = $('#answer-text').innerHTML;
  $('#stop').hidden = false;
  $('#write-again').hidden = true;
  $('#answer-kind').textContent = 'Writing on this phone';
  $('#answer-text').innerHTML = notice + '<p class="pending">Reading the passages</p>' + quickHtml.replace(notice, '');
  try {
    await engine.ensure(chosen, (s) => { $('#answer-text').querySelector('.pending').textContent = s; });
    $('#answer-text').querySelector('.pending').textContent = 'Reading ' + Math.min(hits.length, spec.passages) + ' passages';
    const r = await engine.answer(chosen, q, hits, {
      signal: abort.signal,
      onToken: (t) => { $('#answer-text').innerHTML = notice + renderText(t, Math.min(hits.length, spec.passages)); },
    });
    current.text = r.text;
    current.kind = spec.name;
    $('#answer-kind').textContent = 'Written on this phone by ' + spec.name;
    $('#answer-text').innerHTML = notice + renderText(r.text, Math.min(hits.length, spec.passages));
    const i = engine.info();
    $('#answer-run').textContent = `${(r.totalMs / 1000).toFixed(1)} s, first words after ${(r.firstTokenMs / 1000).toFixed(1)} s, ${r.tokPerSec} tokens/s, ${i && i.webgpu ? 'WebGPU' : 'CPU'}, no network`;
  } catch (e) {
    if (e.name === 'AbortError' || /abort/i.test(e.message)) {
      $('#answer-kind').textContent = 'Stopped';
    } else {
      $('#answer-kind').textContent = 'From the sources (the model could not run: ' + e.message + ')';
      $('#answer-text').innerHTML = quickHtml;
    }
    $('#write-again').hidden = false;
  }
  $('#stop').hidden = true;
}

// ---------- library and reader ----------
let libSrc = '0';
async function renderLibrary() {
  if (!meta) { $('#lib-count').textContent = 'Save the library in Setup to browse it.'; return; }
  try {
    const list = await call('titles', { prefix: $('#lib-filter').value, src: libSrc, limit: 150 });
    $('#lib-count').textContent = list.length >= 150 ? 'First 150 matches. Type to narrow.' : `${list.length} articles`;
    $('#lib-list').innerHTML = list.map(([d, t]) => `<li><button type="button" data-open="${d}:-1">${esc(t)}</button></li>`).join('');
  } catch (e) {
    $('#lib-count').textContent = 'Could not read the library: ' + e.message;
  }
}

let readerFrom = 'ask';
async function openReader(d, pid) {
  readerFrom = currentView === 'reader' ? readerFrom : currentView;
  go('reader', false);
  history.replaceState(null, '', `#read/${d}/${pid}`);
  $('#reader').innerHTML = '<p class="fine">Opening</p>';
  const r = await call('doc', { d });
  const site = r.src ? 'en.wikivoyage.org' : 'en.wikipedia.org';
  const url = `https://${site}/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}` + (r.rev ? `?oldid=${r.rev}` : '');
  let html = `<h2>${esc(r.title)}</h2><p class="byline">${r.src ? 'Wikivoyage' : 'Wikipedia'} &middot; saved text, revision ${r.rev || 'n/a'} &middot; CC BY-SA 4.0 &middot; <a href="${url}" rel="noopener">original</a></p>`;
  let sec = null;
  for (const p of r.passages) {
    if (p.section !== sec) { sec = p.section; if (sec) html += `<h3>${esc(sec)}</h3>`; }
    html += p.text.split('\n').map((t, j) => `<p ${p.pid === pid && j === 0 ? 'class="hit" id="hit"' : p.pid === pid ? 'class="hit"' : ''}>${esc(t)}</p>`).join('');
  }
  $('#reader').innerHTML = html;
  const hit = $('#hit');
  if (hit) hit.scrollIntoView({ block: 'center' }); else scrollTo(0, 0);
}

// ---------- saved ----------
function renderSaved() {
  const s = store.get('saved', []);
  $('#saved-empty').hidden = s.length > 0;
  $('#saved-list').innerHTML = s.map((a, i) => `<li><button type="button" class="open" data-saved="${i}">${esc(a.q)}</button>
    <div class="when">${new Date(a.at).toLocaleString()} &middot; ${esc(a.kind === 'sources' ? 'from the sources' : a.kind)} &middot;
    <button type="button" class="link" data-unsave="${i}">Delete</button></div></li>`).join('');
}

function showSaved(i) {
  const a = store.get('saved', [])[i];
  if (!a) return;
  go('ask', false);
  $('#try').hidden = true;
  $('#answer').hidden = false;
  $('#answer-q').textContent = a.q;
  $('#answer-kind').textContent = 'Saved ' + new Date(a.at).toLocaleDateString() + (a.kind === 'sources' ? ', from the sources' : ', written by ' + a.kind);
  $('#answer-text').innerHTML = renderText(a.text, a.hits.length);
  $('#answer-run').textContent = '';
  renderSources(a.hits);
  current = a;
}

// ---------- navigation ----------
let currentView = 'ask';
function go(view, push = true) {
  currentView = view;
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.dataset.view !== view; });
  document.querySelectorAll('.tabs button').forEach((b) => {
    if (b.dataset.go === view || (view === 'reader' && b.dataset.go === readerFrom)) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (push) history.replaceState(null, '', '#' + view);
  if (view === 'library') renderLibrary();
  if (view === 'saved') renderSaved();
  if (view === 'setup') refreshSetup();
  if (view !== 'reader') scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('button, a');
  if (!t) return;
  if (t.dataset.go) { if (t.dataset.go === 'ask' && currentView === 'ask') { $('#answer').hidden = true; $('#try').hidden = false; $('#q').focus(); } go(t.dataset.go); }
  else if (t.dataset.cite) {
    const li = document.querySelector(`#answer-sources li[data-i="${t.dataset.cite - 1}"]`);
    document.querySelectorAll('#answer-sources li').forEach((x) => x.classList.toggle('hot', x === li));
    li?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } else if (t.dataset.open) { const [d, pid] = t.dataset.open.split(':').map(Number); openReader(d, pid); }
  else if (t.dataset.example) { $('#q').value = t.dataset.example; ask(t.dataset.example); }
  else if (t.dataset.download) downloadModel(t.dataset.download);
  else if (t.dataset.remove) engine.remove(t.dataset.remove).then(refreshSetup);
  else if (t.dataset.saved) showSaved(+t.dataset.saved);
  else if (t.dataset.unsave) { const s = store.get('saved', []); s.splice(+t.dataset.unsave, 1); store.set('saved', s); renderSaved(); }
  else if (t.id === 'reader-back') go(readerFrom);
  else if (t.id === 'lib-save') saveLibrary();
  else if (t.id === 'stop') abort?.abort();
  else if (t.id === 'write-again' && current) write(current.q, current.hits);
  else if (t.id === 'save-answer' && current) {
    const s = store.get('saved', []);
    s.unshift({ q: current.q, text: current.text, kind: current.kind, at: Date.now(), hits: current.hits.map(({ pid, doc, title, src, section, text }) => ({ pid, doc, title, src, section, text: text.slice(0, 600) })) });
    store.set('saved', s.slice(0, 200));
    t.textContent = 'Saved';
    setTimeout(() => { t.textContent = 'Save answer'; }, 1500);
  } else if (t.dataset.src != null) {
    libSrc = t.dataset.src;
    document.querySelectorAll('#lib-seg button').forEach((b) => b.setAttribute('aria-selected', String(b === t)));
    renderLibrary();
  }
});
document.addEventListener('change', (e) => {
  if (e.target.name === 'model') { chosen = e.target.value; store.set('model', chosen); refreshSetup(); }
});
$('#ask').addEventListener('submit', (e) => { e.preventDefault(); $('#q').blur(); ask($('#q').value); });
$('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#ask').requestSubmit(); } });
let filterTimer = 0;
$('#lib-filter').addEventListener('input', () => { clearTimeout(filterTimer); filterTimer = setTimeout(renderLibrary, 120); });
addEventListener('online', () => renderState(true));
addEventListener('offline', () => renderState(true));

$('#examples').innerHTML = EXAMPLES.map(([q, why]) => `<li><button type="button" data-example="${esc(q)}">${esc(q)}<span>${esc(why)}</span></button></li>`).join('');

async function start() {
  await setupSW();
  await loadMeta();
  await refreshSetup();
  call('init').catch(() => {});
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('q=')) { $('#q').value = h.slice(2); ask(h.slice(2)); }
  else if (h.startsWith('read/')) { const [, d, pid] = h.split('/'); openReader(+d, +pid); }
  else if (['library', 'saved', 'setup'].includes(h)) go(h, false);
  else if (!(await librarySaved())) go('setup', false);
}
start();
window.satchel = { ask, call, engine, refreshSetup, saveLibrary, downloadModel, state: () => ({ chosen, cached: Object.keys(cached), current, meta }) };
