// Recunoaștere vocală (Whisper) + traducere în română. Rulează în browser și în Node.
// Biblioteca transformers.js e dată din afară, ca același cod să poată fi testat în Node.

export const SAMPLE_RATE = 16000;

// Limbile pe care le recunoaște Whisper și le poate traduce NLLB.
export const LANGS = {
  en: ['engleză', 'eng_Latn'], es: ['spaniolă', 'spa_Latn'], fr: ['franceză', 'fra_Latn'],
  it: ['italiană', 'ita_Latn'], de: ['germană', 'deu_Latn'], pt: ['portugheză', 'por_Latn'],
  ko: ['coreeană', 'kor_Hang'], ja: ['japoneză', 'jpn_Jpan'], zh: ['chineză', 'zho_Hans'],
  ru: ['rusă', 'rus_Cyrl'], uk: ['ucraineană', 'ukr_Cyrl'], tr: ['turcă', 'tur_Latn'],
  ar: ['arabă', 'arb_Arab'], el: ['greacă', 'ell_Grek'], hu: ['maghiară', 'hun_Latn'],
  bg: ['bulgară', 'bul_Cyrl'], sr: ['sârbă', 'srp_Cyrl'], hr: ['croată', 'hrv_Latn'],
  pl: ['poloneză', 'pol_Latn'], cs: ['cehă', 'ces_Latn'], sk: ['slovacă', 'slk_Latn'],
  nl: ['olandeză', 'nld_Latn'], sv: ['suedeză', 'swe_Latn'], no: ['norvegiană', 'nob_Latn'],
  da: ['daneză', 'dan_Latn'], fi: ['finlandeză', 'fin_Latn'], sq: ['albaneză', 'als_Latn'],
  he: ['ebraică', 'heb_Hebr'], fa: ['persană', 'pes_Arab'], hi: ['hindi', 'hin_Deva'],
  ca: ['catalană', 'cat_Latn'], ro: ['română', 'ron_Latn'],
};

const NLLB = 'Xenova/nllb-200-distilled-600M';

export const PRESETS = {
  rapid: { asr: 'onnx-community/whisper-base', mt: 'opus' },
  echilibrat: { asr: 'onnx-community/whisper-small', mt: 'nllb' },
  precis: { asr: 'onnx-community/whisper-large-v3-turbo', mt: 'nllb' }, // doar cu WebGPU
};

/** Whisper: audio → text în limba originală, cu marcaje de timp. */
export class Asr {
  /** @param T modulul transformers.js */
  constructor(T) { this.T = T; }

  async load(id, device, progress_callback) {
    const { AutoProcessor, WhisperForConditionalGeneration } = this.T;
    this.processor = await AutoProcessor.from_pretrained(id, { progress_callback });
    this.asr = await WhisperForConditionalGeneration.from_pretrained(id, {
      device,
      dtype: device === 'webgpu' ? 'q4' : 'q8',
      progress_callback,
    });
    const g = this.asr.generation_config;
    this.langIds = Object.entries(g.lang_to_id)
      .map(([t, i]) => [t.slice(2, -2), i])
      .filter(([l]) => LANGS[l]);
    this.tsBegin = g.no_timestamps_token_id + 1;
    this.sot = g.decoder_start_token_id;
    this.eot = [g.eos_token_id].flat()[0];
  }

  /** Probabilitatea fiecărei limbi pentru encoder_outputs dat. */
  async detect(encoder_outputs) {
    const { Tensor } = this.T;
    const out = await this.asr.forward({
      encoder_outputs,
      decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(this.sot)]), [1, 1]),
    });
    const logits = out.logits.data;
    const max = Math.max(...this.langIds.map(([, i]) => logits[i]));
    const p = this.langIds.map(([l, i]) => [l, Math.exp(logits[i] - max)]);
    const sum = p.reduce((a, [, v]) => a + v, 0);
    return Object.fromEntries(p.map(([l, v]) => [l, v / sum]));
  }

  /**
   * Transcrie cel mult 30 s de audio la 16 kHz.
   * pickLang primește probabilitățile și alege limba (sau null = nu transcrie).
   */
  async transcribe(audio, pickLang) {
    const { input_features } = await this.processor(audio);
    const enc = await this.asr.sessions.model.run({
      [this.asr.sessions.model.inputNames[0]]: input_features.ort_tensor,
    });
    const encoder_outputs = new this.T.Tensor(enc.last_hidden_state);
    const probs = await this.detect(encoder_outputs);
    const lang = pickLang(probs);
    if (!lang) return { lang: null, probs, segments: [] };
    const seconds = audio.length / SAMPLE_RATE;
    const prefix = 3;
    const out = await this.asr.generate({
      inputs: input_features,
      encoder_outputs,
      language: lang,
      task: 'transcribe',
      return_timestamps: true,
      max_new_tokens: Math.min(220, Math.ceil(24 + seconds * 12)),
    });
    const ids = out[0].tolist().map(Number).slice(prefix);
    return { lang, probs, segments: this.split(ids, seconds) };
  }

  /** Împarte tokenii după marcajele de timp ale lui Whisper. */
  split(ids, seconds) {
    const segments = [];
    let start = 0, text = [];
    const push = (end, closed) => {
      const t = this.processor.tokenizer.decode(text, { skip_special_tokens: true }).trim();
      if (t) segments.push({ start, end: Math.min(end, seconds), text: t, closed });
      text = [];
    };
    for (const id of ids) {
      if (id >= this.tsBegin) {
        const t = (id - this.tsBegin) * 0.02;
        if (text.length) push(t, true);
        start = t;
      } else if (id < this.eot) text.push(id);
    }
    if (text.length) push(seconds, false);
    return segments;
  }
}

/** Text în orice limbă → română. */
export class Translator {
  constructor(T) { this.T = T; this.cache = new Map(); }

  async load(kind, device, progress_callback) {
    const mt = (m) => this.T.pipeline('translation', m, { device, dtype: 'q8', progress_callback });
    // Modelul rapid se încarcă mereu: preia versurile când NLLB rămâne în urmă.
    [this.toEn, this.enRo, this.nllb] = await Promise.all([
      mt('Xenova/opus-mt-mul-en'),
      mt('Xenova/opus-mt-en-ro'),
      kind === 'nllb' ? mt(NLLB) : null,
    ]);
  }

  async translate(text, lang, hurry = false) {
    if (lang === 'ro') return text;
    const key = lang + '|' + text.toLowerCase().replace(/[\s.,!?…]+$/u, '');
    const hit = this.cache.get(key); // refrenele se repetă
    if (hit) return hit;
    const opts = { max_new_tokens: 96, no_repeat_ngram_size: 4 };
    let ro;
    if (this.nllb && !hurry) {
      ro = (await this.nllb(text, { src_lang: LANGS[lang][1], tgt_lang: 'ron_Latn', ...opts }))[0].translation_text;
    } else {
      const en = lang === 'en' ? text : (await this.toEn(text, opts))[0].translation_text;
      ro = (await this.enRo(en, opts))[0].translation_text;
    }
    ro = ro.replace(/ş/g, 'ș').replace(/ţ/g, 'ț').replace(/Ş/g, 'Ș').replace(/Ţ/g, 'Ț').trim();
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, ro);
    return ro;
  }
}
