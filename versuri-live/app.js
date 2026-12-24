import { LANGS } from './engine.js';

const $ = (id) => document.getElementById(id);
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* mod privat */ } },
};

let gpu = false;
let engine = null;   // { preset, asr, mt, ready }
let run = null;      // sesiunea de ascultare curentă
let runs = 0;
let lineKey = 0;
const rows = new Map(); // key → { orig, ro, el }

multithread();
init();

// Fără aceste antete modelele folosesc un singur nucleu. Reîncărcăm pagina o dată, la prima vizită.
async function multithread() {
  if (crossOriginIsolated || !navigator.serviceWorker) return;
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (sessionStorage.getItem('sw') || run) return;
    sessionStorage.setItem('sw', '1');
    location.reload();
  } catch { /* merge și fără, doar mai lent */ }
}

async function init() {
  for (const [code, [name]] of Object.entries(LANGS)) $('lang').add(new Option(name, code));
  try { gpu = !!(await navigator.gpu?.requestAdapter()); } catch { gpu = false; }
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  if (!gpu) $('preset').querySelector('[value=precis]').disabled = true;
  const saved = store.get('preset');
  const usable = saved && !$('preset').querySelector(`[value="${CSS.escape(saved)}"]`)?.disabled;
  $('preset').value = usable ? saved : mobile || !gpu ? 'rapid' : 'precis';
  if (!$('preset').value) $('preset').value = 'rapid';
  $('presetNote').textContent = gpu
    ? 'Varianta precisă aude mult mai bine vocile cântate. Dacă rămâne în urmă, alege una mai mică.'
    : 'Browserul nu oferă accelerare grafică (WebGPU), așa că merge cel mai bine varianta rapidă. Încearcă Chrome sau Edge pe calculator pentru rezultate mai bune.';
  if (!navigator.mediaDevices?.getDisplayMedia || mobile) document.querySelector('[data-source=tab]').hidden = true;
  setSize(Number(store.get('size')) || 1);
}

$('preset').onchange = () => store.set('preset', $('preset').value);
$('smaller').onclick = () => setSize(size - 0.15);
$('bigger').onclick = () => setSize(size + 0.15);
$('stop').onclick = () => (run ? stop() : home());
$('save').onclick = save;
$('lang').onchange = () => run && engine.asr.postMessage({ type: 'lang', id: run.id, lang: $('lang').value || null });
$('file').onchange = () => {
  const f = $('file').files[0];
  $('file').value = '';
  if (f) start('file', f);
};
for (const b of document.querySelectorAll('[data-source]')) {
  b.onclick = () => (b.dataset.source === 'file' ? $('file').click() : start(b.dataset.source));
}

let size = 1;
function setSize(s) {
  size = Math.min(1.9, Math.max(0.55, s));
  document.documentElement.style.setProperty('--size', size);
  store.set('size', size);
}

// ---------- pornire / oprire ----------

async function start(kind, file) {
  if (run) return;
  $('message').hidden = true;
  const me = (run = { id: ++runs, kind, cleanup: [] });
  try {
    // Permisiunea se cere imediat, cât timp clicul e încă „proaspăt” pentru browser.
    const ctx = new AudioContext();
    me.cleanup.push(() => ctx.close());
    ctx.resume();
    const source = await openSource(me, ctx, kind, file);
    if (run !== me) return;

    rows.clear();
    $('lines').replaceChildren();
    $('save').disabled = true;
    showLive(true);
    $('stop').textContent = 'Oprește';
    status('Pregătesc modelele…');
    await loadEngine($('preset').value);
    if (run !== me) return;
    $('loading').hidden = true;
    $('waiting').hidden = false;

    engine.asr.postMessage({ type: 'begin', id: me.id, lang: $('lang').value || null });
    await listen(me, ctx, source);
    if (run !== me) return;
    status('Ascult…');
    keepAwake(me);
    if (kind === 'file') await $('player').play().catch(() => status('Apasă play ca să înceapă melodia.'));
  } catch (e) {
    if (run === me) { stop(); home(); }
    say(explain(e, kind));
  }
}

async function openSource(me, ctx, kind, file) {
  if (kind === 'file') {
    const player = $('player');
    const url = URL.createObjectURL(file);
    // Un element <audio> poate fi legat o singură dată la un AudioContext, deci folosim unul nou.
    const fresh = player.cloneNode();
    player.replaceWith(fresh);
    fresh.src = url;
    fresh.hidden = false;
    fresh.onended = () => run === me && engine.asr.postMessage({ type: 'end', id: me.id });
    me.cleanup.push(() => { fresh.pause(); fresh.hidden = true; fresh.removeAttribute('src'); URL.revokeObjectURL(url); });
    await new Promise((ok, bad) => { fresh.onloadedmetadata = ok; fresh.onerror = () => bad(new Error('format')); });
    const node = ctx.createMediaElementSource(fresh);
    node.connect(ctx.destination);
    return node;
  }
  // Filtrele pentru voce ale browserului strică muzica, așa că le oprim.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const media = navigator.mediaDevices;
  if (!media) throw new Error('insecure');
  const stream = kind === 'mic'
    ? await media.getUserMedia({ audio })
    : await media.getDisplayMedia({ video: true, audio: { ...audio, suppressLocalAudioPlayback: false } });
  me.cleanup.push(() => stream.getTracks().forEach((t) => t.stop()));
  const [track] = stream.getAudioTracks();
  if (!track) throw new Error('noaudio');
  track.onended = () => run === me && stop();
  return ctx.createMediaStreamSource(new MediaStream([track]));
}

async function listen(me, ctx, source) {
  await ctx.audioWorklet.addModule('capture-worklet.js');
  const node = new AudioWorkletNode(ctx, 'capture', { numberOfOutputs: 0 });
  let tail = source;
  for (const Q of [0.54, 1.31]) { // Butterworth de ordinul 4, sub limita de 8 kHz
    const f = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 7000, Q: 20 * Math.log10(Q) });
    tail.connect(f);
    tail = f;
  }
  tail.connect(node);
  const bar = $('meter').firstElementChild;
  node.port.onmessage = ({ data }) => {
    if (run !== me) return;
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(peak))})`;
    if (me.kind === 'file' && $('player').paused) return;
    engine.asr.postMessage({ type: 'audio', id: me.id, audio: data }, [data.buffer]);
  };
  me.cleanup.push(() => { node.port.onmessage = null; bar.style.transform = ''; });
}

function stop() {
  const me = run;
  if (!me) return;
  if (engine?.ready) engine.asr.postMessage({ type: 'end', id: me.id }); // ultimele versuri
  run = null;
  me.cleanup.forEach((f) => f());
  status('Oprit');
  $('stop').textContent = 'Altă melodie';
  if (!rows.size) home();
}

function home() { showLive(false); }

function showLive(on) {
  $('start').hidden = on;
  $('live').hidden = $('bar').hidden = !on;
  $('loading').hidden = !on;
  $('partial').hidden = $('waiting').hidden = true;
}

async function keepAwake(me) {
  const ask = async () => {
    try {
      if (run === me && document.visibilityState === 'visible') me.lock = await navigator.wakeLock?.request('screen');
    } catch { /* opțional */ }
  };
  document.addEventListener('visibilitychange', ask);
  me.cleanup.push(() => { document.removeEventListener('visibilitychange', ask); me.lock?.release(); });
  await ask();
}

// ---------- modele ----------

function loadEngine(preset) {
  if (engine?.preset === preset) return engine.loading;
  engine?.asr.terminate();
  engine?.mt.terminate();
  const asr = new Worker('asr-worker.js', { type: 'module' });
  const mt = new Worker('mt-worker.js', { type: 'module' });
  const me = (engine = { preset, asr, mt, ready: false });
  const part = new Map();
  const load = (w, msg) => new Promise((ok, bad) => {
    w.onerror = (e) => bad(new Error(e.message || 'worker'));
    w.onmessage = ({ data: m }) => {
      if (engine !== me) return;
      if (m.type === 'ready') ok();
      else if (m.type === 'progress') { part.set(w, m); showProgress([...part.values()]); }
      else if (m.type === 'error' && !me.ready) bad(new Error(m.message));
      else handle(m);
    };
    w.postMessage({ type: 'load', preset, ...msg });
  });
  $('loadBar').value = 0;
  me.loading = Promise.all([load(asr, { device: gpu ? 'webgpu' : 'wasm' }), load(mt, {})]).then(
    () => { me.ready = true; },
    (e) => {
      asr.terminate();
      mt.terminate();
      if (engine === me) engine = null; // o nouă încercare pornește de la zero
      throw e;
    },
  );
  return me.loading;
}

function showProgress(parts) {
  const loaded = parts.reduce((a, p) => a + p.loaded, 0);
  const total = parts.reduce((a, p) => a + p.total, 0);
  $('loadBar').value = loaded / total;
  const mb = (n) => Math.round(n / 1e6);
  $('loadText').textContent = loaded < total
    ? `Descarc modelele: ${mb(loaded)} din ${mb(total)} MB`
    : 'Pornesc modelele…';
}

// ---------- versuri ----------

function handle(m) {
  if (m.type === 'translated') return translated(m.key, m.text);
  if (m.type === 'error') {
    if (m.key != null) return translated(m.key, null);
    return status('Eroare la recunoaștere: ' + m.message);
  }
  if (m.id !== runs) return; // rezultate dintr-o sesiune veche
  if (m.type === 'line') addLine(m);
  else if (m.type === 'gap') addGap(m.seconds);
  else if (m.type === 'partial') {
    $('partial').textContent = m.text;
    $('partial').hidden = !m.text || !run;
    if (m.text) $('waiting').hidden = true;
    follow();
  } else if (m.type === 'lang' && run) {
    status(m.lang ? `Ascult: ${LANGS[m.lang][0]}` : 'Ascult… (doar instrumente)');
  }
}

function addLine({ text, lang }) {
  if ($('live').hidden) return;
  const key = ++lineKey;
  const el = document.createElement('li');
  const ro = document.createElement('div');
  const orig = document.createElement('div');
  ro.className = 'ro';
  orig.className = 'orig';
  orig.lang = lang;
  orig.textContent = text;
  el.append(ro, orig);
  rows.set(key, { orig: text, el, roEl: ro });
  $('lines').append(el);
  $('waiting').hidden = true;
  $('save').disabled = false;
  engine.mt.postMessage({ type: 'translate', key, text, lang });
  follow();
}

function translated(key, text) {
  const row = rows.get(key);
  if (!row) return;
  row.ro = text ?? '(netradus)';
  row.roEl.textContent = row.ro;
  $('lines').querySelector('.now')?.classList.remove('now');
  row.el.classList.add('now');
  follow();
}

function addGap(seconds) {
  if ($('live').hidden) return;
  const el = document.createElement('li');
  el.className = 'gap';
  el.textContent = `Am sărit ${Math.round(seconds)} s: dispozitivul nu ține pasul. Alege o calitate mai mică.`;
  $('lines').append(el);
  $('waiting').hidden = true;
  follow();
}

// Derulează doar dacă utilizatorul nu a urcat să recitească.
const stage = $('stage');
let pinned = true;
stage.addEventListener('scroll', () => {
  pinned = stage.scrollHeight - stage.scrollTop - stage.clientHeight < 120;
});
function follow() { if (pinned) stage.scrollTop = stage.scrollHeight; }

function save() {
  const text = [...rows.values()].map((r) => `${r.ro ?? ''}\n    ${r.orig}`).join('\n\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }));
  a.download = 'versuri-in-romana.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- mesaje ----------

function status(t) { $('statusText').textContent = t; }
function say(t) { $('message').textContent = t; $('message').hidden = false; }

function explain(e, kind) {
  if (e.name === 'NotAllowedError') {
    return kind === 'mic'
      ? 'Browserul nu are voie să folosească microfonul. Permite accesul din bara de adresă și încearcă din nou.'
      : 'Nu ai ales nicio filă. Încearcă din nou și alege fila în care cântă muzica.';
  }
  if (e.name === 'NotFoundError') return 'Nu am găsit niciun microfon pe acest dispozitiv.';
  if (e.name === 'NotSupportedError' && kind === 'tab') return 'Acest browser nu poate asculta o filă. Folosește Chrome sau Edge, ori microfonul.';
  if (e.message === 'noaudio') return 'Fila aleasă nu trimite sunet. Încearcă din nou și bifează „Partajează și sunetul filei”.';
  if (e.message === 'insecure') return 'Microfonul merge doar pe o adresă https:// sau pe localhost.';
  if (e.message === 'format') return 'Browserul nu poate reda acest fișier. Încearcă un MP3 sau WAV.';
  return `Nu am putut porni modelele. Verifică conexiunea și spațiul liber, apoi încearcă din nou sau alege varianta rapidă. (${e.message})`;
}
