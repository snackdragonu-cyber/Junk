import { T, progress } from './lib.js';
import { Asr, PRESETS } from './engine.js';
import { LiveStream, LanguagePicker } from './stream.js';

const asr = new Asr(T);
let picker, stream, session;

function begin(id, lang) {
  session = id;
  picker = new LanguagePicker(lang);
  stream = new LiveStream(
    async (audio) => {
      const r = await asr.transcribe(audio, (p) => picker.pick(p));
      if (id === session) postMessage({ type: 'lang', id, lang: r.lang });
      return r;
    },
    (e) => { if (id === session) postMessage({ ...e, id }); },
  );
}

onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      await asr.load(PRESETS[m.preset].asr, m.device, progress((p) => postMessage({ type: 'progress', ...p })));
      postMessage({ type: 'ready' });
    } else if (m.type === 'begin') begin(m.id, m.lang);
    else if (m.id !== session) return;
    else if (m.type === 'lang') { picker.forced = m.lang; picker.reset(); }
    else if (m.type === 'audio') await stream.push(m.audio);
    else if (m.type === 'end') { await stream.end(); }
  } catch (e) {
    postMessage({ type: 'error', message: String(e?.message ?? e) });
  }
};
