import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveStream, LanguagePicker, clean } from '../stream.js';

const SR = 16000;
const sound = (s) => new Float32Array(s * SR).fill(0.1);

// Whisper simulat: „cântecul” are un vers la fiecare 3 s; în fereastră se văd doar porțiunile acoperite.
function fakeSong(stream, { line = 3, zero = false } = {}) {
  return async (audio) => {
    const from = stream().t0 / SR, to = from + audio.length / SR;
    const segments = [];
    for (let i = Math.floor(from / line + 1e-6); i * line < to - 0.01; i++) {
      const start = Math.max(0, i * line - from), end = zero ? 0 : Math.min(to, (i + 1) * line) - from;
      segments.push({ start, end, text: `vers ${i}`, closed: true });
    }
    return { lang: 'en', segments };
  };
}

async function play(seconds, opts, chunk = 1) {
  const out = [];
  let s;
  s = new LiveStream(fakeSong(() => s, opts), (e) => out.push(e));
  for (let t = 0; t < seconds; t += chunk) await s.push(sound(chunk));
  await s.end();
  return { out, lines: out.filter((e) => e.type === 'line').map((e) => e.text), s };
}

test('fiecare vers apare o singură dată, în ordine', async () => {
  const { lines } = await play(30);
  assert.deepEqual(lines, Array.from({ length: 10 }, (_, i) => `vers ${i}`));
});

test('un vers mai lung decât fereastra nu blochează fluxul', async () => {
  const { s, lines } = await play(60, { line: 40 });
  assert.equal(s.buf.length, 0);
  assert.ok(lines.length > 0);
});

test('segmente cu durată zero nu produc buclă infinită', async () => {
  const { s } = await play(40, { zero: true });
  assert.equal(s.buf.length, 0);
});

test('liniștea nu ajunge la Whisper', async () => {
  let calls = 0;
  const s = new LiveStream(async () => (calls++, { segments: [] }), () => {});
  for (let i = 0; i < 20; i++) await s.push(new Float32Array(SR));
  assert.equal(calls, 0);
  assert.ok(s.buf.length < 5 * SR);
});

test('când calculatorul nu ține pasul, sare înainte și anunță', async () => {
  const out = [];
  let release;
  const s = new LiveStream(() => new Promise((r) => { release = () => r({ segments: [] }); }), (e) => out.push(e));
  const first = s.push(sound(5));
  for (let i = 0; i < 30; i++) s.push(sound(1));
  release();
  await new Promise((r) => setImmediate(r));
  assert.ok(out.some((e) => e.type === 'gap' && e.seconds > 10));
  release();
  s.buf = new Float32Array(0);
  await first;
});

test('limba: ignoră părțile instrumentale și schimbă doar dacă noua limbă persistă', () => {
  const p = new LanguagePicker();
  assert.equal(p.pick({ en: 0.4, ja: 0.2 }), null);
  assert.equal(p.pick({ es: 0.9, en: 0.05 }), 'es');
  assert.equal(p.pick({ es: 0.28, en: 0.3 }), 'es');
  assert.equal(p.pick({ en: 0.8, es: 0.1 }), 'es');
  assert.equal(p.pick({ en: 0.8, es: 0.1 }), 'en');
  assert.equal(new LanguagePicker('fr').pick({ en: 0.6, fr: 0.1 }), 'fr');
});

test('clean elimină halucinațiile și scurtează repetițiile', () => {
  for (const t of ['[Music]', '♪♪', 'Thank you.', 'Subtítulos por la comunidad de Amara.org', '...']) assert.equal(clean(t), '');
  assert.equal(clean('la la la la la la la la la'), 'la la la la');
  assert.equal(clean('♪ Baila conmigo ♪'), 'Baila conmigo');
  assert.equal(clean('Thank you for the music'), 'Thank you for the music');
});
