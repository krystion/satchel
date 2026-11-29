// The on-device writer: llama.cpp compiled to WebAssembly (wllama), running a
// small Qwen3.5 model that is downloaded once and then read from storage.
export const MODELS = {
  light: {
    id: 'light',
    name: 'Qwen3.5 0.8B',
    file: 'Qwen3.5-0.8B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf',
    bytes: 532517120,
    note: 'Any iPhone with iOS 17 or later. On the test runner (4 cores, no GPU) a short answer takes about a minute.',
    passages: 5,
  },
  full: {
    id: 'full',
    name: 'Qwen3.5 2B',
    file: 'Qwen3.5-2B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf',
    bytes: 1281000000,
    note: 'iPhone 15 Pro, 16 or 17 (8 GB of memory). Better reasoning, about twice as slow.',
    passages: 6,
  },
};

const VENDOR = new URL('./vendor/', import.meta.url).href;
let lib = null;
let wllama = null;
let loaded = null;
let manager = null;

async function load() {
  if (!lib) lib = await import(VENDOR + 'wllama/index.js');
  return lib;
}

async function getManager() {
  const { ModelManager } = await load();
  if (!manager) manager = new ModelManager({ allowOffline: true, parallelDownloads: 3 });
  return manager;
}

export async function cachedModels() {
  try {
    const m = await getManager();
    const all = await m.getModels();
    const out = {};
    for (const spec of Object.values(MODELS)) {
      const hit = all.find((x) => x.url === spec.url);
      if (hit && hit.size > 0 && hit.validate() === 'valid') out[spec.id] = hit;
    }
    return out;
  } catch (e) {
    return {};
  }
}

export async function download(id, onProgress, signal) {
  const spec = MODELS[id];
  const m = await getManager();
  return m.downloadModel(spec.url, { progressCallback: onProgress, signal });
}

export async function remove(id) {
  const models = await cachedModels();
  if (models[id]) await models[id].remove();
  if (loaded === id) await unload();
}

export async function unload() {
  if (wllama) { try { await wllama.exit(); } catch (e) { /* already gone */ } }
  wllama = null;
  loaded = null;
}

export function info() {
  if (!wllama) return null;
  return {
    model: loaded,
    webgpu: (() => { try { return wllama.isSupportWebGPU(); } catch (e) { return false; } })(),
    threads: (() => { try { return wllama.getNumThreads?.(); } catch (e) { return null; } })(),
    isolated: self.crossOriginIsolated === true,
  };
}

export async function ensure(id, onStatus = () => {}) {
  if (loaded === id && wllama) return wllama;
  await unload();
  const { Wllama, LoggerWithoutDebug } = await load();
  const models = await cachedModels();
  const model = models[id];
  if (!model) throw new Error('model not downloaded');
  onStatus('Loading ' + MODELS[id].name + ' into memory');
  wllama = new Wllama({ default: VENDOR + 'wllama/wasm/wllama.wasm' }, {
    allowOffline: true, logger: LoggerWithoutDebug, suppressNativeLog: true, modelManager: await getManager(),
  });
  wllama.setCompat({ wasm: VENDOR + 'wllama-compat/wasm/wllama.wasm', worker: VENDOR + 'wllama-compat/wasm/wllama.js' });
  await wllama.loadModel(model, { n_ctx: 4096, n_batch: 512, reasoning: false, warmup: false });
  loaded = id;
  return wllama;
}

export const SYSTEM = `You are a research assistant working fully offline from a small saved library.
Answer the question using only the numbered sources. Write plain prose, 3 to 6 sentences, or a short list when steps are asked for.
Put the source number in square brackets after each claim, like [2]. Use only numbers that appear in the sources.
When comparing two things, say how they differ and what they share.
If the sources do not answer the question, say: "The saved library does not cover this." and stop.
For medical or first-aid questions, repeat only steps that appear in the sources, and say to get professional help when the sources say so.`;

export function buildPrompt(question, hits, maxChars = 650) {
  const src = hits.map((h, i) => {
    const t = h.text.length > maxChars ? h.text.slice(0, maxChars).replace(/\s+\S*$/, '') + ' ...' : h.text;
    return `[${i + 1}] ${h.title}${h.section ? ' - ' + h.section : ''}\n${t.replace(/\n+/g, ' ')}`;
  }).join('\n\n');
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Sources:\n\n${src}\n\nQuestion: ${question}` },
  ];
}

export async function answer(id, question, hits, { onToken, signal } = {}) {
  const w = await ensure(id);
  const spec = MODELS[id];
  const messages = buildPrompt(question, hits.slice(0, spec.passages));
  const t0 = performance.now();
  let first = 0;
  let text = '';
  let n = 0;
  const stream = await w.createChatCompletion({
    messages,
    max_tokens: 380,
    temperature: 0.2,
    top_p: 0.9,
    top_k: 40,
    stream: true,
    abortSignal: signal,
    chat_template_kwargs: { enable_thinking: false },
  });
  for await (const chunk of stream) {
    const d = chunk.choices?.[0]?.delta?.content || '';
    if (!d) continue;
    if (!first) first = performance.now();
    text += d;
    n++;
    onToken?.(text);
  }
  const t1 = performance.now();
  return {
    text: text.replace(/<think>[\s\S]*?<\/think>/g, '').trim(),
    firstTokenMs: Math.round((first || t1) - t0),
    totalMs: Math.round(t1 - t0),
    chunks: n,
    tokPerSec: n && first ? +(n / ((t1 - first) / 1000)).toFixed(1) : 0,
  };
}
