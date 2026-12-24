// Logica de „live”: adună sunetul, hotărăște când se transcrie și ce versuri sunt definitive.
import { SAMPLE_RATE as SR } from './engine.js';

const MIN = 4 * SR;    // sub atât, Whisper ghicește
const HOP = 2 * SR;    // sunet nou necesar între două treceri
const MAX = 12 * SR;   // peste atât, versul curent e trimis chiar dacă nu s-a încheiat
const LIMIT = 24 * SR; // peste atât, calculatorul nu ține pasul și sărim înainte
const SILENCE = 0.002;

// Ce „aude” Whisper când e doar muzică.
const JUNK = [
  /^\W*$/u,
  /^[[(*♪].*[\])*♪]$/u,
  /^(music|musik|musique|música|musica|muzică|applause|instrumental)[.!]*$/iu,
  /^(thank you|thanks for watching|thank you for watching|thanks|you|bye|bye[ -]bye|i'm sorry)[.!]*$/iu,
  /subtitles? by|amara\.org|sous-titr|subt[ií]tulos|untertitel|sottotitoli|legendas|субтитр|字幕|자막|altyaz/iu,
  /subscribe|abonnez-vous|suscr[ií]b|подпис|ご視聴|시청해/iu,
];

/** Elimină halucinațiile și strânge repetițiile fără sfârșit. Întoarce '' dacă nu rămâne nimic. */
export function clean(text) {
  text = text.replace(/[♪♫]/gu, '').replace(/\s+/g, ' ').trim();
  if (JUNK.some((r) => r.test(text))) return '';
  // aceeași expresie de peste 4 ori la rând → o păstrăm de 3 ori
  return text.replace(/(.{1,60}?)\1{4,}/gu, (m, p) => (p.trim() ? p.repeat(3) : m)).trim();
}

/** Ține minte limba cântecului, ca un vers neclar să nu o schimbe. */
export class LanguagePicker {
  constructor(forced = null) { this.forced = forced; this.reset(); }
  reset() { this.current = null; this.rival = null; }
  pick(probs) {
    const [top, p] = Object.entries(probs).sort((a, b) => b[1] - a[1])[0];
    if (this.forced) return p >= 0.35 || probs[this.forced] >= 0.2 ? this.forced : null;
    if (!this.current) {
      if (p < 0.5) return null; // probabil doar instrumente
      return (this.current = top);
    }
    if (top !== this.current && p >= 0.7) {
      if (this.rival === top) { this.current = top; this.rival = null; return top; }
      this.rival = top;
    } else this.rival = null;
    return p < 0.5 && probs[this.current] < 0.2 ? null : this.current;
  }
}

export class LiveStream {
  /**
   * @param transcribe (Float32Array) => Promise<{lang, segments}>
   * @param emit ({type:'line'|'partial'|'gap', ...}) => void
   */
  constructor(transcribe, emit) {
    this.transcribe = transcribe;
    this.emit = emit;
    this.buf = new Float32Array(0);
    this.t0 = 0;      // poziția în flux a primei mostre din buf
    this.fresh = 0;   // mostre sosite după ultima trecere
    this.busy = false;
    this.ended = false;
  }

  push(chunk) {
    const b = new Float32Array(this.buf.length + chunk.length);
    b.set(this.buf);
    b.set(chunk, this.buf.length);
    this.buf = b;
    this.fresh += chunk.length;
    return this.pump();
  }

  /** Transcrie ce a mai rămas. */
  end() { this.ended = true; return this.pump(); }

  drop(n) {
    n = Math.max(0, Math.min(this.buf.length, Math.round(n)));
    this.buf = this.buf.slice(n);
    this.t0 += n;
  }

  ready() {
    if (this.ended) return this.buf.length > SR / 2;
    return this.buf.length >= MIN && this.fresh >= HOP;
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.ready()) await this.step();
    } finally { this.busy = false; }
  }

  async step() {
    if (this.buf.length > LIMIT && !this.ended) {
      const skip = this.buf.length - MAX;
      this.drop(skip);
      this.emit({ type: 'gap', seconds: skip / SR });
    }
    // Un calculator lent poate avea mai mult de MAX în așteptare; luăm bucăți egale.
    const audio = this.buf.slice(0, MAX);
    const last = this.ended && audio.length === this.buf.length;
    const full = audio.length === MAX || last;
    this.fresh = 0;

    if (rms(audio) < SILENCE) {
      this.emit({ type: 'partial', text: '' });
      return this.drop(last ? audio.length : audio.length - SR / 2);
    }

    const { lang, segments } = await this.transcribe(audio);
    const dur = audio.length / SR;
    if (!segments.length) {
      this.emit({ type: 'partial', text: '' });
      if (last) this.drop(audio.length);
      else if (dur >= 7) this.drop(audio.length - 3 * SR);
      return;
    }

    // Ultimul vers poate fi tăiat la mijloc: îl ținem pentru trecerea următoare.
    let done = segments;
    const tail = segments.at(-1);
    const open = !last && (!tail.closed || tail.end > dur - 1);
    if (open && (segments.length > 1 || !full)) done = segments.slice(0, -1);

    for (const s of done) {
      const text = clean(s.text);
      if (text) this.emit({ type: 'line', text, lang, start: this.t0 / SR + s.start, end: this.t0 / SR + s.end });
    }
    const held = done.length < segments.length;
    this.emit({ type: 'partial', text: held ? clean(tail.text) : '' });

    if (last) return this.drop(audio.length);
    let cut = held ? (done.at(-1)?.end ?? 0) : tail.end;
    // Cu fereastra plină trebuie să avansăm mereu, altfel am relua la nesfârșit același sunet.
    if (full) cut = Math.max(cut, 1);
    this.drop(cut * SR);
  }
}

function rms(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return Math.sqrt(s / a.length);
}
