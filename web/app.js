// TinyASR Studio — Frontend logic (100% local CPU WASM + PyWebView desktop bridge)

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

const MODEL_CATALOG = [
  { file: "id-ms.tzf", name: "Indonesian & Malay", langs: ["id", "ms"], mb: 31.3 },
  { file: "en-ru-uk.tzf", name: "English, Russian, Ukrainian", langs: ["en", "ru", "uk"], mb: 33.4 },
  { file: "ja.tzf", name: "Japanese", langs: ["ja"], mb: 38.8 },
  { file: "ko.tzf", name: "Korean", langs: ["ko"], mb: 37.8 },
  { file: "zh.tzf", name: "Chinese (Simplified / Trad.)", langs: ["zh-Hans", "zh-Hant"], mb: 37.2 },
  { file: "ar.tzf", name: "Arabic", langs: ["ar"], mb: 31.3 },
  { file: "fr-de.tzf", name: "French & German", langs: ["fr", "de"], mb: 32.3 },
  { file: "en-es-it-pt.tzf", name: "Spanish, Italian, Portuguese", langs: ["es", "it", "pt"], mb: 32.2 },
  { file: "vi.tzf", name: "Vietnamese", langs: ["vi"], mb: 36.8 },
  { file: "th-lo.tzf", name: "Thai & Lao", langs: ["th", "lo"], mb: 36.8 },
];

const LANG_LABELS = {
  id: "Indonesian",
  ms: "Malay",
  en: "English",
  ru: "Russian",
  uk: "Ukrainian",
  ja: "Japanese",
  ko: "Korean",
  "zh-Hans": "Chinese (Simplified)",
  "zh-Hant": "Chinese (Traditional)",
  zh: "Chinese",
  ar: "Arabic",
  fr: "French",
  de: "German",
  es: "Spanish",
  it: "Italian",
  pt: "Portuguese",
  vi: "Vietnamese",
  th: "Thai",
  lo: "Lao",
};

const MODEL_OF_LANG = {};
MODEL_CATALOG.forEach((m, idx) => {
  m.langs.forEach(l => {
    MODEL_OF_LANG[l] = idx;
    MODEL_OF_LANG[l.split("-")[0]] = idx;
  });
});

// State
let state = {
  ready: false,
  recording: null,
  fileMode: false,
  busy: false,
  threads: 1,
  onTop: true,
  mini: false,
  opacity: 100,
  hotkey: true,
  autoPaste: false,
  showTs: false,
  micDeviceId: "",
  selectedLang: "id",
  localModels: new Set(),
  loadedModels: {},
  loadingModels: {},
  history: [],
  recStartMs: 0,
  timerInterval: null,
  audioLevel: 0,
  meterLevels: new Array(24).fill(0.04),
  miniLevels: new Array(14).fill(0.08),
  meterRaf: null,
};

let worker = null;
let lid = null, lidLangs = null, lidSeq = 0;
const lidWait = {};
let recAudio = [];
let paras = [[]], paraSrc = [null], paraMeta = [null];
let openW = [], tail = [];
let followScroll = true;

const api = () => window.pywebview && window.pywebview.api ? window.pywebview.api : null;

// Toast
let toastTimer = null;
function toast(msg, ms = 1900) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

// Status helpers
function setStatus(text, kind = "ready") {
  $("statusText").textContent = text;
  const chip = $("statusChip");
  chip.className = "status-chip " + kind;
  $("miniStatus").textContent = text;
}

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function fmtSrtTime(sec) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(Math.min(999, ms)).padStart(3, "0")}`;
}

// ==================== CONFIG & LOCAL API ====================
async function loadConfig() {
  try {
    const r = await fetch("/api/config");
    if (!r.ok) return;
    const cfg = await r.json();
    state.onTop = cfg.on_top !== false;
    state.mini = !!cfg.mini;
    state.opacity = Math.max(65, Math.min(100, Number(cfg.opacity) || 100));
    state.hotkey = cfg.hotkey !== false;
    state.autoPaste = !!cfg.auto_paste;
    state.showTs = !!cfg.show_ts;
    state.selectedLang = cfg.lang || "id";
    state.micDeviceId = cfg.mic_device_id || "";
    applyUiPrefs();
  } catch {}
}

async function saveConfig(patch) {
  try {
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  } catch {}
}

function applyUiPrefs() {
  document.body.classList.toggle("is-pinned", state.onTop);
  $("pinBtn").classList.toggle("active", state.onTop);
  $("miniPinBtn").classList.toggle("active", state.onTop);
  $("pinLabel").textContent = state.onTop ? "Floating" : "Normal";
  $("swOnTop").classList.toggle("on", state.onTop);

  document.body.classList.toggle("mode-mini", state.mini);
  $("swMini").classList.toggle("on", state.mini);

  $("opacityRange").value = String(state.opacity);
  $("opacityVal").textContent = `${state.opacity}%`;

  $("swHotkey").classList.toggle("on", state.hotkey);
  $("hotkeyHint").textContent = state.hotkey ? "Ctrl+Alt+Space" : "Hotkey off";

  $("swAutoPaste").classList.toggle("on", state.autoPaste);
  $("autoPasteBtn").classList.toggle("active", state.autoPaste);

  $("tsBtn").classList.toggle("active", state.showTs);
}

async function refreshLocalModels() {
  try {
    const r = await fetch("/api/models");
    if (!r.ok) return;
    const data = await r.json();
    state.localModels = new Set(data.cached || []);
    populateLangSelect();
    renderModelManager();
  } catch {}
}

function populateLangSelect() {
  const sel = $("langSelect");
  const prev = state.selectedLang;
  const opts = [];
  for (const m of MODEL_CATALOG) {
    if (state.localModels.has(m.file)) {
      for (const l of m.langs) {
        opts.push(`<option value="${esc(l)}">${esc(LANG_LABELS[l] || l)} (Local)</option>`);
      }
    }
  }
  // Also allow picking Indonesian or English even on a brand-new standalone EXE (downloads on demand)
  if (!state.localModels.has("en-ru-uk.tzf")) {
    opts.push(`<option value="en">English (Download 33 MB)</option>`);
  }
  if (!state.localModels.has("id-ms.tzf")) {
    opts.push(`<option value="id">Indonesian (Download 31 MB)</option>`);
  }
  opts.push(`<option value="auto">Auto-detect (tinylid)</option>`);
  sel.innerHTML = opts.join("");
  if ([...sel.options].some(o => o.value === prev)) {
    sel.value = prev;
  } else {
    sel.value = [...sel.options].some(o => o.value === "id")
      ? "id"
      : [...sel.options].some(o => o.value === "en")
        ? "en"
        : sel.options[0]?.value || "auto";
    state.selectedLang = sel.value;
  }
}

async function loadHistory() {
  try {
    const r = await fetch("/api/history");
    if (!r.ok) return;
    const data = await r.json();
    state.history = Array.isArray(data) ? data : [];
    renderHistory();
  } catch {}
}

async function addHistoryEntry(text, lang, durationSec, source = "mic") {
  const clean = (text || "").trim();
  if (!clean) return;
  try {
    const r = await fetch("/api/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: clean, lang, duration: Math.round(durationSec || 0), source }),
    });
    if (r.ok) {
      state.history = await r.json();
      renderHistory();
    }
  } catch {}
}

// ==================== WASM ENGINE BOOT ====================
const getBuf = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.arrayBuffer(); });

async function fetchModelFile(name) {
  let r = await fetch(name + ".gz");
  if (r.ok) return r;
  r = await fetch(name);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r;
}

async function ensureHelperFile(filename, label, optional = false) {
  if (state.localModels.has(filename)) return true;
  const banner = $("dlBanner");
  const dlText = $("dlText");
  const dlFill = $("dlFill");
  try {
    banner.hidden = false;
    dlText.textContent = `First run: downloading ${label}…`;
    dlFill.style.width = "10%";
    await downloadModelViaApi(filename, pct => {
      dlFill.style.width = `${Math.max(5, Math.min(100, pct))}%`;
      dlText.textContent = `Downloading ${label}… ${Math.round(pct)}%`;
    });
    state.localModels.add(filename);
    return true;
  } catch (err) {
    if (!optional) throw err;
    console.warn("Optional helper download failed:", filename, err);
    return false;
  } finally {
    banner.hidden = true;
  }
}

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

const pickWasm = name =>
  getBuf(`wasm/${name}-relaxed.wasm`)
    .catch(() => null)
    .then(b => b && WebAssembly.validate(b) ? b : getBuf(`wasm/${name}.wasm`));

function createEngineWorker(srcText) {
  const blob = new Blob([window.TINYASR_THREADS_SRC, srcText], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  const w = new Worker(url);
  const release = () => URL.revokeObjectURL(url);
  w.addEventListener("message", release, { once: true });
  w.addEventListener("error", release, { once: true });
  return w;
}

const maxThreads = (self.crossOriginIsolated && typeof SharedArrayBuffer === "function")
  ? Math.min(4, navigator.hardwareConcurrency || 1)
  : 1;

async function boot() {
  await loadConfig();
  await refreshLocalModels();
  loadHistory();
  refreshMicDevices();

  setStatus("Loading WASM…", "busy");
  try {
    // Automatically fetch small runtime helpers on a fresh portable EXE launch (~6.5 MB total)
    await ensureHelperFile("silero_vad.onnx", "Silero VAD (1.9 MB)", false);
    await ensureHelperFile("tinypar.tpar", "Paragraph model (0.7 MB)", true);
    await ensureHelperFile("tinylid.bin", "Language ID (3.9 MB)", true);

    const [wasm, vad, para, mt] = await Promise.all([
      pickWasm("tinyasr"),
      fetchModelFile("/models/silero_vad.onnx").then(r => r.arrayBuffer()).then(gunzip),
      fetchModelFile("/models/tinypar.tpar").then(r => r.arrayBuffer()).then(gunzip).catch(() => null),
      maxThreads > 1 ? pickWasm("tinyasr-mt").catch(() => null) : null,
    ]);

    worker = createEngineWorker(window.TINYASR_WORKER_SRC);
    worker.onmessage = onWorker;
    worker.postMessage(
      { type: "init", wasm, vad, para, mt, threads: maxThreads, helper: window.TINYASR_HELPER_SRC },
      [wasm, vad].concat(para ? [para] : []).concat(mt ? [mt] : [])
    );

    if (state.localModels.has("tinylid.bin")) {
      bootLid().catch(err => console.warn("tinylid:", err));
    }
  } catch (err) {
    setStatus("Engine failed to load: " + err.message, "live");
  }
}

async function bootLid() {
  const [wasm, model, mt] = await Promise.all([
    pickWasm("tinyasr"),
    fetchModelFile("/models/tinylid.bin").then(r => r.arrayBuffer()).then(gunzip),
    maxThreads > 1 ? pickWasm("tinyasr-mt").catch(() => null) : null,
  ]);
  lid = createEngineWorker(window.TINYASR_LID_SRC);
  lid.onmessage = ev => {
    const m = ev.data;
    if (m.type === "ready") lidLangs = m.langs;
    else if (m.type === "probs") { lidWait[m.id]?.(m.probs); delete lidWait[m.id]; }
  };
  lid.postMessage(
    { type: "init", wasm, model, mt, threads: maxThreads, helper: window.TINYASR_HELPER_SRC },
    [wasm, model].concat(mt ? [mt] : [])
  );
}

function getModel(mi) {
  const M = MODEL_CATALOG[mi];
  if (!M) return Promise.reject(new Error("Unknown model"));
  if (state.loadedModels[M.file]) return Promise.resolve();
  if (state.loadingModels[M.file]) return state.loadingModels[M.file].p;

  let done;
  const p = new Promise((res, rej) => { done = { res, rej }; });
  state.loadingModels[M.file] = { p, done };

  (async () => {
    const banner = $("dlBanner");
    const dlText = $("dlText");
    const dlFill = $("dlFill");
    try {
      if (!state.localModels.has(M.file)) {
        banner.hidden = false;
        dlText.textContent = `Downloading ${M.name} (${M.mb} MB)…`;
        dlFill.style.width = "10%";
        await downloadModelViaApi(M.file, pct => {
          dlFill.style.width = `${Math.max(5, Math.min(100, pct))}%`;
          dlText.textContent = `Downloading ${M.name}… ${Math.round(pct)}%`;
        });
        state.localModels.add(M.file);
        populateLangSelect();
        renderModelManager();
      }
      banner.hidden = false;
      dlText.textContent = `Loading ${M.name} into memory…`;
      dlFill.style.width = "95%";

      const r = await fetchModelFile("/models/" + M.file);
      const buf = await gunzip(await r.arrayBuffer());
      worker.postMessage({ type: "model", file: M.file, buf }, [buf]);
    } catch (err) {
      banner.hidden = true;
      delete state.loadingModels[M.file];
      done.rej(err);
      setStatus("Failed to load model: " + err.message, "live");
    }
  })();

  return p;
}

async function downloadModelViaApi(file, onProgress) {
  const r = await fetch("/api/models/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file }),
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    throw new Error(d.error || "Download failed");
  }
  while (true) {
    await new Promise(res => setTimeout(res, 350));
    const pr = await fetch(`/api/models/progress?file=${encodeURIComponent(file)}`);
    if (!pr.ok) continue;
    const p = await pr.json();
    if (p.status === "done") { onProgress?.(100); return; }
    if (p.status === "error") throw new Error(p.error || "Download failed");
    onProgress?.(p.pct || 0);
  }
}

// ==================== WORKER EVENTS ====================
function onWorker(ev) {
  const m = ev.data;
  if (m.type === "ready") {
    state.ready = true;
    state.threads = m.threads || 1;
    $("micBtn").disabled = false;
    $("miniRecBtn").disabled = false;
    $("langSelect").disabled = false;
    $("fileBtn").disabled = false;
    const thTxt = state.threads > 1 ? `Ready · ${state.threads} CPU threads` : "Ready · 1 CPU thread";
    setStatus(thTxt, "ready");
    $("perfLabel").textContent = `${state.threads > 1 ? state.threads + " CPU threads (WASM)" : "1 CPU thread (WASM)"} · offline`;
    // Preload selected local model so first Record is instant
    const preMi = state.selectedLang in MODEL_OF_LANG ? MODEL_OF_LANG[state.selectedLang] : 0;
    const preModel = MODEL_CATALOG[preMi];
    if (preModel && state.localModels.has(preModel.file)) {
      getModel(preMi).then(() => {
        if (!state.recording && !state.busy) setStatus(`${thTxt} · Local`, "ready");
      }).catch(() => {});
    }
  } else if (m.type === "loaded") {
    state.loadedModels[m.file] = true;
    $("dlBanner").hidden = true;
    if (state.loadingModels[m.file]) {
      state.loadingModels[m.file].done.res();
      delete state.loadingModels[m.file];
    }
    const sec = (m.ms / 1000).toFixed(1);
    $("perfLabel").textContent = `Loaded in ${sec}s · ${state.threads} CPU threads`;
  } else if (m.type === "error") {
    setStatus("Error: " + m.text.split("\n")[0], "live");
    setBusy(false);
  } else if (m.type === "events") {
    if (m.reset) {
      paras[paras.length - 1].length = 0;
      openW = [];
      tail = [];
      renderTranscript();
    }
    for (const e of m.ev) {
      if (e.type === "commit") {
        paras[paras.length - 1].push(...e.words);
        openW = [];
        tail = [];
      } else if (e.type === "replace") {
        const cur = paras[paras.length - 1];
        cur.splice(0, cur.length, ...e.words);
        openW = [];
        tail = [];
      } else if (e.type === "partial") {
        openW = e.open || [];
        tail = e.tail || [];
      }
    }
    renderTranscript();
  } else if (m.type === "progress") {
    const pct = Math.round(100 * m.done);
    setStatus(`Transcribing file… ${pct}%`, "busy");
    $("dlBanner").hidden = false;
    $("dlText").textContent = `Transcribing local file… ${pct}%`;
    $("dlFill").style.width = `${pct}%`;
  } else if (m.type === "filedone") {
    $("dlBanner").hidden = true;
    const speed = m.rtf > 0 ? (1 / m.rtf).toFixed(1) : "?";
    const ln = LANG_LABELS[m.lang] || m.lang;
    setStatus(`Done (${ln}) · ${speed}× realtime`, "ready");
    $("perfLabel").textContent = `${speed}× faster than realtime · ${ln}`;
    setBusy(false);
    const full = getPlainText();
    if (full) addHistoryEntry(full, m.lang || state.selectedLang, m.sec || 0, "file");
    toast(`File transcribed (${speed}× realtime)`);
  } else if (m.type === "stopped") {
    if (state._pendingAutoAction) {
      const fn = state._pendingAutoAction;
      state._pendingAutoAction = null;
      fn();
    }
  }
}

function setBusy(b) {
  state.busy = b;
  $("micBtn").disabled = b || !state.ready;
  $("miniRecBtn").disabled = b || !state.ready;
  $("langSelect").disabled = b || !state.ready;
  $("fileBtn").disabled = b || !state.ready;
}

// ==================== TRANSCRIPT RENDERING ====================
function joinWords(ws) {
  let s = "";
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (w.text === "\n" || w.text === "\n\n") { s += w.text; continue; }
    if (i > 0 && !w.join && s && !s.endsWith("\n") && !s.endsWith(" ")) s += " ";
    s += w.text;
  }
  return s;
}

function getPlainText() {
  const parts = paras.map(p => joinWords(p).trim()).filter(Boolean);
  const live = [joinWords(openW).trim(), joinWords(tail).trim()].filter(Boolean).join(" ");
  if (live) parts.push(live);
  return parts.join("\n\n").trim();
}

function getParaText(pi) {
  return joinWords(paras[pi] || []).trim();
}

function wordSpans(ws, pi) {
  const clickable = pi !== undefined && paraSrc[pi];
  let out = "";
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (w.text === "\n" || w.text === "\n\n") { out += w.text; continue; }
    if (i > 0 && !w.join) out += " ";
    if (clickable && typeof w.start === "number") {
      out += `<span class="w click" data-t="${w.start.toFixed(2)}" data-p="${pi}">${esc(w.text)}</span>`;
    } else {
      out += esc(w.text);
    }
  }
  return out;
}

function renderTranscript() {
  const out = $("out");
  const hasAny = paras.some(p => p.length > 0) || openW.length > 0 || tail.length > 0;
  const hasAudio = recAudio.length > 0 || paraSrc.some(Boolean);

  if (!hasAny) {
    out.innerHTML = "";
    out.appendChild($("emptyState") || createEmptyState());
    $("copyBtn").disabled = true;
    $("miniCopyBtn").disabled = true;
    $("exportBtn").disabled = true;
    $("clearBtn").disabled = !hasAudio && !state.recording;
    $("miniClearBtn").disabled = !hasAudio && !state.recording;
    $("statsLabel").textContent = "0 words · 0 paragraphs";
    $("miniPreview").textContent = state.recording ? "Listening…" : "Click Record or press Ctrl+Alt+Space";
    $("miniPreview").classList.add("empty");
    return;
  }

  const blocks = [];
  paras.forEach((p, i) => {
    if (!p.length) return;
    let prefix = "";
    if (state.showTs && paraMeta[i]?.ts) {
      prefix = `<span class="ts-mark">${esc(paraMeta[i].ts)}</span>`;
    }
    blocks.push(`<div class="para">${prefix}${wordSpans(p, i)}</div>`);
  });

  if (openW.length || tail.length) {
    const liveHtml =
      (openW.length ? `<span class="open-w">${wordSpans(openW)}</span>` : "") +
      (openW.length && tail.length && !tail[0].join ? " " : "") +
      (tail.length ? `<span class="tail">${wordSpans(tail)}</span>` : "");
    blocks.push(`<div class="para">${liveHtml}</div>`);
  }

  out.innerHTML = blocks.join("<div style='height:10px'></div>");
  if (followScroll) out.scrollTop = out.scrollHeight;

  const plain = getPlainText();
  const wc = plain ? plain.split(/\s+/).filter(Boolean).length : 0;
  const pc = paras.filter(p => p.length).length + (openW.length || tail.length ? 1 : 0);
  $("statsLabel").textContent = `${wc} ${wc === 1 ? "word" : "words"} · ${pc} ${pc === 1 ? "paragraph" : "paragraphs"}`;

  $("copyBtn").disabled = false;
  $("miniCopyBtn").disabled = false;
  $("exportBtn").disabled = false;
  $("clearBtn").disabled = false;
  $("miniClearBtn").disabled = false;

  const oneLine = plain.replace(/\s+/g, " ").trim();
  const preview = oneLine.length > 58 ? "…" + oneLine.slice(-57) : oneLine;
  $("miniPreview").textContent = preview;
  $("miniPreview").classList.remove("empty");
}

function createEmptyState() {
  const d = document.createElement("div");
  d.className = "empty-state";
  d.id = "emptyState";
  d.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
      <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
      <line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>
    </svg>
    <div class="lead">Ready to record or transcribe</div>
    <div class="hint">Click <b>Record</b> or press <b>Ctrl+Alt+Space</b> from any app. You can also drag and drop audio or video files here.</div>`;
  return d;
}

$("out").addEventListener("scroll", () => {
  const o = $("out");
  followScroll = o.scrollTop + o.clientHeight >= o.scrollHeight - 40;
});

$("out").addEventListener("click", ev => {
  const w = ev.target.closest(".w.click");
  if (!w) return;
  const pl = $("player");
  const t = +w.dataset.t;
  const p = +w.dataset.p;
  if (pl.dataset.p !== String(p) && paraSrc[p]) {
    pl.src = paraSrc[p];
    pl.dataset.p = String(p);
    $("playerWrap").hidden = false;
    pl.addEventListener("loadedmetadata", () => { pl.currentTime = t; pl.play(); }, { once: true });
  } else {
    pl.currentTime = t;
    pl.play();
  }
});

$("player").addEventListener("timeupdate", () => {
  const pl = $("player"), t = pl.currentTime;
  let cur = null;
  document.querySelectorAll(".w.click").forEach(w => {
    w.classList.remove("now");
    if (w.dataset.p === pl.dataset.p && +w.dataset.t <= t) cur = w;
  });
  if (cur) cur.classList.add("now");
});

// ==================== LANGUAGE ID (tinylid) ====================
function detectLid(x) {
  if (!lid || !lidLangs) return Promise.resolve(null);
  const id = ++lidSeq;
  return new Promise(res => {
    lidWait[id] = probs => {
      if (!probs) return res(null);
      const top = [...probs].map((p, i) => ({ lang: lidLangs[i], p })).sort((a, b) => b.p - a.p).slice(0, 4);
      res({ lang: top[0].lang, p: top[0].p, top });
    };
    lid.postMessage({ type: "predict", id, x }, [x.buffer]);
  });
}

function speechOnly(a) {
  const hop = 480, nf = Math.floor(a.length / hop);
  if (!nf) return a.subarray(0, 0);
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const floor = [...db].sort((x, y) => x - y)[Math.floor(nf * 0.1)];
  const thr = Math.max(floor + 12, -55), pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) {
    if (db[f] > thr) {
      for (let g = Math.max(0, f - pad); g <= Math.min(nf - 1, f + pad); g++) keep[g] = 1;
    }
  }
  const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * hop);
  let o = 0;
  for (let f = 0; f < nf; f++) if (keep[f]) { out.set(a.subarray(f * hop, (f + 1) * hop), o); o += hop; }
  return out;
}

const LID_AT = [[1.2, 0.82], [2.5, 0.72], [5, 0.6]];

function autoStep(rec) {
  if (rec.busy || rec.done || rec.step >= LID_AT.length) return;
  const [sec, minP] = LID_AT[rec.step];
  const n = recAudio.reduce((a, c) => a + c.length, 0);
  if (n < sec * 16000) return;
  rec.busy = true;
  const x = new Float32Array(n);
  let k = 0; for (const c of recAudio) { x.set(c, k); k += c.length; }
  const sp = speechOnly(x);
  if (sp.length < sec * 16000) { rec.busy = false; return; }
  detectLid(sp.slice(0, sec * 16000)).then(async r => {
    rec.busy = false;
    rec.step++;
    if (!r) return;
    $("lidBadge").textContent = r.top.slice(0, 3).map(t => `${t.lang} ${Math.round(t.p * 100)}%`).join(" · ");
    if (r.p < minP || r.lang === "other") return;
    if (!(r.lang in MODEL_OF_LANG)) return;
    if (r.lang === rec.lang) { rec.confirmed = true; return; }
    const mi = MODEL_OF_LANG[r.lang];
    const M = MODEL_CATALOG[mi];
    if (!state.localModels.has(M.file)) return;
    rec.confirmed = true;
    rec.lang = r.lang;
    rec.file = M.file;
    await getModel(mi);
    if (state.recording?.rec !== rec || rec.done) return;
    worker.postMessage({ type: "replay", file: rec.file, lang: pickModelCode(M, r.lang), chunks: recAudio.map(c => c.slice()), finish: false });
    setStatus(`Listening (${LANG_LABELS[r.lang] || r.lang})…`, "live");
  });
}

function pickModelCode(M, lang) {
  if (M.langs.includes(lang)) return lang;
  const base = lang.split("-")[0];
  return M.langs.find(t => t.split("-")[0] === base) || M.langs[0];
}

// ==================== MICROPHONE & AUDIO METER ====================
async function refreshMicDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const inputs = devs.filter(d => d.kind === "audioinput");
    const sel = $("micDeviceSel");
    const prev = state.micDeviceId;
    sel.innerHTML = `<option value="">System default microphone</option>` +
      inputs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Microphone ${i + 1}`)}</option>`).join("");
    if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  } catch {}
}

async function openMic(raw, onChunk) {
  const audioOpt = raw
    ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    : true;
  const constraints = {
    audio: state.micDeviceId
      ? (typeof audioOpt === "object" ? { ...audioOpt, deviceId: { ideal: state.micDeviceId } } : { deviceId: { ideal: state.micDeviceId } })
      : audioOpt,
  };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const ctx = new AudioContext();
  const proc = `class P extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/16000;this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=640){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("p",P)`;
  const modUrl = URL.createObjectURL(new Blob([proc], { type: "text/javascript" }));
  await ctx.audioWorklet.addModule(modUrl);
  URL.revokeObjectURL(modUrl);
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "p");
  node.port.onmessage = ev => onChunk(ev.data);
  src.connect(node);
  if (ctx.state === "suspended") await ctx.resume();
  refreshMicDevices();
  return { stream, ctx };
}

function closeMic(m) {
  m.stream?.getTracks().forEach(t => t.stop());
  m.ctx?.close().catch(() => {});
}

function drawMeters() {
  const level = state.recording ? state.audioLevel : 0;
  state.audioLevel *= 0.78;

  state.meterLevels.shift();
  state.meterLevels.push(Math.max(0.05, Math.min(1, level * 2.4)));
  state.miniLevels.shift();
  state.miniLevels.push(Math.max(0.1, Math.min(1, level * 2.6)));

  const drawCanvas = (id, bars, activeColor, idleColor) => {
    const c = $(id);
    if (!c) return;
    const ctx = c.getContext("2d");
    const w = c.width, h = c.height;
    ctx.clearRect(0, 0, w, h);
    const gap = Math.max(2, w * 0.015);
    const bw = (w - gap * (bars.length - 1)) / bars.length;
    ctx.fillStyle = state.recording ? activeColor : idleColor;
    for (let i = 0; i < bars.length; i++) {
      const bh = Math.max(3, bars[i] * (h - 2));
      const x = i * (bw + gap);
      const y = (h - bh) / 2;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, bw, bh, bw / 2) : ctx.rect(x, y, bw, bh);
      ctx.fill();
    }
  };

  drawCanvas("meterCanvas", state.meterLevels, "#ef4444", "rgba(147,155,176,0.28)");
  drawCanvas("miniMeter", state.miniLevels, "#ef4444", "rgba(147,155,176,0.32)");

  if (state.recording || state.meterLevels.some(v => v > 0.06)) {
    state.meterRaf = requestAnimationFrame(drawMeters);
  } else {
    state.meterRaf = null;
  }
}

function kickMeter() {
  if (!state.meterRaf) state.meterRaf = requestAnimationFrame(drawMeters);
}

// ==================== RECORD / STOP ====================
function newPara() {
  const now = new Date();
  const ts = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
  if (paras[paras.length - 1].length) {
    paras.push([]);
    paraSrc.push(null);
    paraMeta.push({ ts });
  } else if (!paraMeta[paraMeta.length - 1]) {
    paraMeta[paraMeta.length - 1] = { ts };
  }
}

async function startMic() {
  if (!state.ready || state.recording) return;
  state.fileMode = false;
  $("playerWrap").hidden = true;
  $("lidBadge").textContent = "";

  const isAuto = state.selectedLang === "auto";
  const targetLang = isAuto ? (state.localModels.has("id-ms.tzf") ? "id" : "en") : state.selectedLang;
  const mi = targetLang in MODEL_OF_LANG ? MODEL_OF_LANG[targetLang] : 0;
  const M = MODEL_CATALOG[mi];

  setBusy(true);
  setStatus(`Preparing ${LANG_LABELS[targetLang] || targetLang}…`, "busy");
  try {
    await getModel(mi);
    recAudio = [];
    newPara();
    const paraIndex = paras.length - 1;
    const rec = { lang: targetLang, file: M.file, step: 0, busy: false, done: false, paraIndex };
    let raw = true, heard = 0, peak = 0;

    const onChunk = x => {
      let sum = 0;
      for (let i = 0; i < x.length; i++) {
        const a = Math.abs(x[i]);
        if (a > peak) peak = a;
        sum += x[i] * x[i];
      }
      const rms = Math.sqrt(sum / x.length);
      state.audioLevel = Math.max(state.audioLevel, rms * 1.4);
      heard += x.length;

      if (heard >= 2 * 16000 && peak < 0.001 && state.recording?.rec === rec) {
        if (raw) {
          raw = false; heard = 0;
          closeMic(state.recording);
          openMic(false, onChunk).then(m => {
            if (state.recording?.rec === rec) Object.assign(state.recording, m);
            else closeMic(m);
          }).catch(err => setStatus("Microphone: " + err.message, "live"));
        } else if (heard < 2 * 16000 + x.length) {
          setStatus("No audio from microphone (check mute/input)", "live");
        }
      }

      recAudio.push(x.slice());
      worker.postMessage({ type: "audio", x }, [x.buffer]);
      if (isAuto) autoStep(rec);
    };

    const { stream, ctx } = await openMic(true, onChunk);
    worker.postMessage({ type: "start", file: M.file, lang: pickModelCode(M, targetLang) });
    state.recording = { stream, ctx, rec };

    document.body.classList.add("is-recording");
    $("micBtn").classList.add("on");
    $("micBtn").disabled = false;
    $("micLabel").textContent = "Stop";
    $("miniRecBtn").classList.add("on");
    $("miniRecBtn").disabled = false;
    $("miniRecIcon").innerHTML = `<rect x="6" y="6" width="12" height="12" rx="2"/>`;
    $("clearBtn").disabled = false;
    $("miniClearBtn").disabled = false;
    $("langSelect").disabled = true;
    $("fileBtn").disabled = true;

    state.recStartMs = Date.now();
    $("recTimer").textContent = "00:00";
    clearInterval(state.timerInterval);
    state.timerInterval = setInterval(() => {
      const elapsed = (Date.now() - state.recStartMs) / 1000;
      $("recTimer").textContent = fmtTime(elapsed);
      if (state.mini) $("miniStatus").textContent = `Recording ${fmtTime(elapsed)}`;
    }, 250);

    setStatus(isAuto ? "Listening (auto)…" : `Listening (${LANG_LABELS[targetLang] || targetLang})…`, "live");
    kickMeter();
  } catch (err) {
    setBusy(false);
    setStatus("Microphone error: " + err.message, "live");
    toast("Could not open microphone: " + err.message, 3200);
  }
}

function stopMic(discard = false) {
  const r = state.recording;
  if (!r) return;
  state.recording = null;
  if (r.rec) r.rec.done = true;
  closeMic(r);
  clearInterval(state.timerInterval);
  const elapsed = (Date.now() - state.recStartMs) / 1000;

  document.body.classList.remove("is-recording");
  $("micBtn").classList.remove("on");
  $("micLabel").textContent = "Record";
  $("miniRecBtn").classList.remove("on");
  $("miniRecIcon").innerHTML = `<path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a1 1 0 1 0-2 0 3 3 0 0 1-6 0 1 1 0 1 0-2 0 5 5 0 0 0 4 4.9V19H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.1A5 5 0 0 0 17 11z"/>`;
  setBusy(false);

  if (discard) {
    state._pendingAutoAction = () => {
      resetTranscriptState();
      setStatus(`Cleared · ${state.threads} CPU threads`, "ready");
    };
    worker.postMessage({ type: "stop" });
    return;
  }

  const pi = r.rec?.paraIndex ?? -1;
  if (recAudio.length && pi >= 0) {
    const blob = makeWavBlob(recAudio);
    paraSrc[pi] = URL.createObjectURL(blob);
    const pl = $("player");
    pl.src = paraSrc[pi];
    pl.dataset.p = String(pi);
    $("playerWrap").hidden = false;
    $("expWav").disabled = false;
  }

  state._pendingAutoAction = () => {
    const paraText = pi >= 0 ? getParaText(pi) : getPlainText();
    if (paraText) {
      addHistoryEntry(paraText, r.rec?.lang || state.selectedLang, elapsed, "mic");
      if (state.autoPaste) {
        pasteTextToPreviousApp(paraText);
      }
    }
    setStatus(`Ready · ${state.threads} CPU threads`, "ready");
    renderTranscript();
  };

  setStatus("Finalizing transcript…", "busy");
  worker.postMessage({ type: "stop" });
}

function toggleMic() {
  if (state.recording) stopMic(false);
  else startMic();
}

window.__hotkeyToggle = () => {
  if (state.ready) toggleMic();
};

// ==================== WAV & EXPORT ====================
function makeWavBlob(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const buf = new ArrayBuffer(44 + 2 * n);
  const b = new DataView(buf);
  const wStr = (o, t) => [...t].forEach((ch, i) => b.setUint8(o + i, ch.charCodeAt(0)));
  wStr(0, "RIFF"); b.setUint32(4, 36 + 2 * n, true); wStr(8, "WAVEfmt "); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 16000, true); b.setUint32(28, 32000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); wStr(36, "data"); b.setUint32(40, 2 * n, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      b.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true);
      o += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

function downloadBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function buildSrt() {
  const all = paras.flat().filter(w => w && w.text && w.text !== "\n" && w.text !== "\n\n");
  if (!all.length) return "";
  const cues = [];
  let cur = [], start = null, end = 0;
  for (const w of all) {
    if (start === null) start = w.start || 0;
    cur.push(w);
    end = Math.max(end, w.end || (w.start || start) + 0.35);
    const dur = end - start;
    const isEnd = /[.!?]$/.test(w.text);
    if ((isEnd && cur.length >= 4) || cur.length >= 12 || dur >= 4.2) {
      cues.push({ start, end, text: joinWords(cur).trim() });
      cur = []; start = null;
    }
  }
  if (cur.length) cues.push({ start: start || 0, end: Math.max(end, (start || 0) + 0.5), text: joinWords(cur).trim() });
  return cues.map((c, i) => `${i + 1}\n${fmtSrtTime(c.start)} --> ${fmtSrtTime(c.end)}\n${c.text}\n`).join("\n");
}

// ==================== FILE TRANSCRIPTION ====================
async function transcribeFile(f) {
  if (!state.ready) return;
  if (state.recording) stopMic(false);
  resetTranscriptState();
  state.fileMode = true;
  const pl = $("player");
  const url = URL.createObjectURL(f);
  pl.src = url;
  pl.dataset.p = "0";
  paraSrc[0] = url;
  $("playerWrap").hidden = false;
  $("expWav").disabled = true;

  setBusy(true);
  setStatus(`Decoding ${f.name}…`, "busy");
  try {
    const tmp = new AudioContext();
    const dec = await tmp.decodeAudioData(await f.arrayBuffer());
    tmp.close().catch(() => {});
    const off = new OfflineAudioContext(1, Math.ceil(dec.duration * 16000), 16000);
    const s = off.createBufferSource();
    s.buffer = dec; s.connect(off.destination); s.start();
    const x = (await off.startRendering()).getChannelData(0).slice();

    let targetLang = state.selectedLang === "auto" ? (state.localModels.has("id-ms.tzf") ? "id" : "en") : state.selectedLang;
    if (state.selectedLang === "auto" && lid && lidLangs) {
      const sp = speechOnly(x);
      if (sp.length >= 16000) {
        const r = await detectLid(sp.slice(0, Math.min(sp.length, 30 * 16000)));
        if (r) {
          $("lidBadge").textContent = r.top.slice(0, 3).map(t => `${t.lang} ${Math.round(t.p * 100)}%`).join(" · ");
          if (r.lang in MODEL_OF_LANG && state.localModels.has(MODEL_CATALOG[MODEL_OF_LANG[r.lang]].file)) {
            targetLang = r.lang;
          }
        }
      }
    }
    const mi = targetLang in MODEL_OF_LANG ? MODEL_OF_LANG[targetLang] : 0;
    const M = MODEL_CATALOG[mi];
    await getModel(mi);
    setStatus("Transcribing file…", "busy");
    worker.postMessage({ type: "file", file: M.file, x, lang: pickModelCode(M, targetLang) }, [x.buffer]);
  } catch (err) {
    setBusy(false);
    setStatus("Failed to decode file: " + err.message, "live");
    toast("Could not open audio/video file", 2800);
  }
}

function resetTranscriptState() {
  paraSrc.forEach(u => { if (u && u.startsWith("blob:")) URL.revokeObjectURL(u); });
  const pl = $("player");
  pl.pause();
  pl.removeAttribute("src");
  pl.load();
  recAudio = [];
  paras = [[]]; paraSrc = [null]; paraMeta = [null];
  openW = []; tail = [];
  $("playerWrap").hidden = true;
  $("expWav").disabled = true;
  $("recTimer").textContent = "00:00";
  $("lidBadge").textContent = "";
  renderTranscript();
}

function clearTranscript() {
  if (state.recording) {
    stopMic(true);
    toast("Recording cleared — ready to record again");
    return;
  }
  resetTranscriptState();
  if (state.ready) {
    setStatus(state.threads > 1 ? `Ready · ${state.threads} CPU threads` : "Ready · 1 CPU thread", "ready");
  }
  toast("Cleared — ready to record again");
}

// ==================== CLIPBOARD & AUTO-PASTE ====================
async function copyText(text) {
  const clean = (text || "").trim();
  if (!clean) return;
  try {
    let copied = false;
    if (api()?.copy_text) {
      try {
        await api().copy_text(clean);
        copied = true;
      } catch (e) {
        console.warn("Native copy failed, falling back to browser clipboard:", e);
      }
    }
    if (!copied) {
      await navigator.clipboard.writeText(clean);
    }
    toast("✓ Copied to clipboard");
    $("copyBtn").classList.add("ok");
    $("copyLabel").textContent = "Copied";
    setTimeout(() => {
      $("copyBtn").classList.remove("ok");
      $("copyLabel").textContent = "Copy";
    }, 1400);
  } catch (err) {
    toast("Copy failed: " + err.message);
  }
}

async function pasteTextToPreviousApp(text) {
  const clean = (text || "").trim();
  if (!clean) return;
  if (api()?.auto_paste) {
    const res = await api().auto_paste(clean);
    if (res?.ok) toast("✓ Pasted to previous app");
    else toast("✓ Copied (click target app & press Ctrl+V)");
  } else {
    await copyText(clean);
  }
}

// ==================== HISTORY & MODEL MANAGER UI ====================
function renderHistory() {
  const q = ($("histSearch").value || "").toLowerCase().trim();
  const list = $("histList");
  const filtered = q ? state.history.filter(h => (h.text || "").toLowerCase().includes(q)) : state.history;
  if (!filtered.length) {
    list.innerHTML = `<div style="padding:24px 8px;text-align:center;color:var(--faint);font-size:12.5px;">No transcript history yet.</div>`;
    return;
  }
  list.innerHTML = filtered.map(h => `
    <div class="hist-item" data-id="${esc(h.id)}">
      <div class="hist-meta">
        <span>${esc(h.time || "")} · ${esc(LANG_LABELS[h.lang] || h.lang || "id")}</span>
        <span>${h.source === "file" ? "File" : fmtTime(h.duration || 0)}</span>
      </div>
      <div class="hist-text">${esc(h.text || "")}</div>
      <div class="hist-actions">
        <button class="mini-chip" data-act="copy">Copy</button>
        <button class="mini-chip" data-act="load">Load</button>
        <button class="mini-chip del" data-act="del">Delete</button>
      </div>
    </div>
  `).join("");
}

function renderModelManager() {
  const list = $("modelList");
  list.innerHTML = MODEL_CATALOG.map(m => {
    const cached = state.localModels.has(m.file);
    return `
      <div class="model-row">
        <div class="model-info">
          <div class="model-name">${esc(m.name)}</div>
          <div class="model-meta">${esc(m.file)} · ${m.mb} MB</div>
        </div>
        ${cached
          ? `<span class="badge-ok">Cached</span>`
          : `<button class="mini-chip" data-dl="${esc(m.file)}" style="background:var(--accent-soft);color:#82b7ff;">Download</button>`}
      </div>`;
  }).join("");
}

// ==================== NATIVE WINDOW CONTROLS ====================
async function setOnTop(val) {
  state.onTop = !!val;
  applyUiPrefs();
  if (api()?.set_on_top) await api().set_on_top(state.onTop);
  saveConfig({ on_top: state.onTop });
  toast(state.onTop ? "Floating (always on top)" : "Normal desktop mode");
}

async function setMiniMode(val) {
  state.mini = !!val;
  applyUiPrefs();
  if (api()?.set_mode) await api().set_mode(state.mini ? "mini" : "full");
  saveConfig({ mini: state.mini });
}

async function setOpacity(val) {
  state.opacity = Math.max(65, Math.min(100, Number(val) || 100));
  $("opacityVal").textContent = `${state.opacity}%`;
  if (api()?.set_opacity) await api().set_opacity(state.opacity / 100);
  saveConfig({ opacity: state.opacity });
}

async function setHotkey(val) {
  state.hotkey = !!val;
  applyUiPrefs();
  if (api()?.set_hotkey) await api().set_hotkey(state.hotkey);
  saveConfig({ hotkey: state.hotkey });
  toast(state.hotkey ? "Global hotkey Ctrl+Alt+Space enabled" : "Global hotkey disabled");
}

// Smooth native window drag on [data-drag]
document.addEventListener("mousedown", ev => {
  if (ev.button !== 0) return;
  if (ev.target.closest("button, select, input, a, .resize-grip")) return;
  if (!ev.target.closest("[data-drag]")) return;
  if (api()?.start_drag) {
    ev.preventDefault();
    api().start_drag();
  }
});

// Double-click mini bar expands to full studio
$("miniBar").addEventListener("dblclick", ev => {
  if (ev.target.closest("button")) return;
  setMiniMode(false);
});

// Native resize grip
$("resizeGrip").addEventListener("mousedown", ev => {
  if (ev.button !== 0) return;
  if (api()?.start_resize) {
    ev.preventDefault();
    api().start_resize();
  }
});

// ==================== EVENT WIRING ====================
$("micBtn").onclick = toggleMic;
$("miniRecBtn").onclick = toggleMic;
$("pinBtn").onclick = () => setOnTop(!state.onTop);
$("miniPinBtn").onclick = () => setOnTop(!state.onTop);
$("miniModeBtn").onclick = () => setMiniMode(true);
$("miniExpandBtn").onclick = () => setMiniMode(false);
$("minWinBtn").onclick = () => api()?.minimize_window();
$("closeWinBtn").onclick = () => api()?.close_window();
$("miniCloseBtn").onclick = () => api()?.close_window();

$("copyBtn").onclick = () => copyText(getPlainText());
$("miniCopyBtn").onclick = () => copyText(getPlainText());
$("clearBtn").onclick = clearTranscript;
$("miniClearBtn").onclick = clearTranscript;
$("fileBtn").onclick = () => $("fileInput").click();
$("fileInput").onchange = () => {
  const f = $("fileInput").files?.[0];
  if (f) transcribeFile(f);
  $("fileInput").value = "";
};

$("langSelect").onchange = () => {
  state.selectedLang = $("langSelect").value;
  saveConfig({ lang: state.selectedLang });
  if (state.selectedLang !== "auto") {
    const mi = MODEL_OF_LANG[state.selectedLang];
    if (mi !== undefined && !state.loadedModels[MODEL_CATALOG[mi].file]) {
      getModel(mi).catch(() => {});
    }
  }
};

$("micDeviceSel").onchange = () => {
  state.micDeviceId = $("micDeviceSel").value;
  saveConfig({ mic_device_id: state.micDeviceId });
  toast("Microphone updated");
};

$("autoPasteBtn").onclick = () => {
  state.autoPaste = !state.autoPaste;
  applyUiPrefs();
  saveConfig({ auto_paste: state.autoPaste });
  toast(state.autoPaste ? "Auto-Paste enabled" : "Auto-Paste disabled");
};
$("swAutoPaste").onclick = () => $("autoPasteBtn").click();

$("tsBtn").onclick = () => {
  state.showTs = !state.showTs;
  applyUiPrefs();
  saveConfig({ show_ts: state.showTs });
  renderTranscript();
};

$("swOnTop").onclick = () => setOnTop(!state.onTop);
$("swMini").onclick = () => setMiniMode(!state.mini);
$("swHotkey").onclick = () => setHotkey(!state.hotkey);
$("opacityRange").oninput = e => setOpacity(e.target.value);

// Popovers
function closePopovers(except) {
  ["exportPop", "settingsPop"].forEach(id => {
    if (id !== except) $(id).hidden = true;
  });
}
$("exportBtn").onclick = ev => {
  ev.stopPropagation();
  const open = $("exportPop").hidden;
  closePopovers("exportPop");
  $("exportPop").hidden = !open;
};
$("settingsBtn").onclick = ev => {
  ev.stopPropagation();
  const open = $("settingsPop").hidden;
  closePopovers("settingsPop");
  $("settingsPop").hidden = !open;
};
document.addEventListener("click", ev => {
  if (!ev.target.closest(".menu-wrap")) closePopovers();
});

$("expTxt").onclick = () => {
  closePopovers();
  const d = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  downloadBlob(new Blob([getPlainText()], { type: "text/plain;charset=utf-8" }), `tinyasr-${d}.txt`);
  toast("Saved TXT file");
};
$("expSrt").onclick = () => {
  closePopovers();
  const d = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  downloadBlob(new Blob([buildSrt()], { type: "text/plain;charset=utf-8" }), `tinyasr-${d}.srt`);
  toast("Saved SRT file");
};
$("expWav").onclick = () => {
  closePopovers();
  if (!recAudio.length) return;
  const d = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  downloadBlob(makeWavBlob(recAudio), `tinyasr-${d}.wav`);
  toast("Saved WAV file");
};

// History Drawer
$("historyBtn").onclick = () => { closePopovers(); $("historyDrawer").hidden = false; loadHistory(); };
$("closeHistoryBtn").onclick = () => { $("historyDrawer").hidden = true; };
$("historyDrawer").onclick = ev => { if (ev.target === $("historyDrawer")) $("historyDrawer").hidden = true; };
$("histSearch").oninput = renderHistory;
$("clearHistoryBtn").onclick = async () => {
  await fetch("/api/history", { method: "DELETE" });
  state.history = [];
  renderHistory();
  toast("History cleared");
};
$("histList").onclick = async ev => {
  const btn = ev.target.closest("[data-act]");
  if (!btn) return;
  const item = btn.closest(".hist-item");
  const id = item?.dataset.id;
  const entry = state.history.find(h => h.id === id);
  if (!entry) return;
  const act = btn.dataset.act;
  if (act === "copy") copyText(entry.text);
  else if (act === "load") {
    resetTranscriptState();
    paras = [[{ text: entry.text, start: 0, end: 0 }]];
    paraMeta = [{ ts: entry.time || "" }];
    renderTranscript();
    $("historyDrawer").hidden = true;
    toast("Transcript loaded");
  } else if (act === "del") {
    const r = await fetch(`/api/history?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (r.ok) { state.history = await r.json(); renderHistory(); }
  }
};

// Models Drawer
$("openModelsBtn").onclick = () => { closePopovers(); $("modelsDrawer").hidden = false; renderModelManager(); };
$("closeModelsBtn").onclick = () => { $("modelsDrawer").hidden = true; };
$("modelsDrawer").onclick = ev => { if (ev.target === $("modelsDrawer")) $("modelsDrawer").hidden = true; };
$("modelList").onclick = async ev => {
  const btn = ev.target.closest("[data-dl]");
  if (!btn) return;
  const file = btn.dataset.dl;
  btn.disabled = true;
  btn.textContent = "Downloading…";
  try {
    await downloadModelViaApi(file, pct => { btn.textContent = `${Math.round(pct)}%`; });
    state.localModels.add(file);
    populateLangSelect();
    renderModelManager();
    toast(`${file} ready offline`);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Retry";
    toast("Download failed: " + err.message, 3000);
  }
};

// Drag & Drop Audio/Video
let dragDepth = 0;
document.addEventListener("dragenter", ev => {
  if (state.mini) return;
  if (ev.dataTransfer?.types?.includes("Files")) {
    dragDepth++;
    document.body.classList.add("drag-over");
  }
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) document.body.classList.remove("drag-over");
});
document.addEventListener("dragover", ev => ev.preventDefault());
document.addEventListener("drop", ev => {
  ev.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("drag-over");
  const f = ev.dataTransfer?.files?.[0];
  if (f && !state.mini) transcribeFile(f);
});

// Keyboard shortcuts inside window
document.addEventListener("keydown", ev => {
  if (ev.key === "Escape") {
    closePopovers();
    $("historyDrawer").hidden = true;
    $("modelsDrawer").hidden = true;
  } else if (ev.ctrlKey && ev.altKey && ev.code === "Space") {
    ev.preventDefault();
    toggleMic();
  }
});

window.addEventListener("pywebviewready", () => {
  if (api()?.set_opacity && state.opacity < 100) {
    api().set_opacity(state.opacity / 100);
  }
});

boot();
