import { T, progress } from './lib.js';
import { Translator, PRESETS } from './engine.js';

const mt = new Translator(T);
let queue = Promise.resolve();
let waiting = 0;

onmessage = ({ data: m }) => {
  if (m.type === 'translate') waiting++;
  queue = queue.then(async () => {
    try {
      if (m.type === 'load') {
        await mt.load(PRESETS[m.preset].mt, 'wasm', progress((p) => postMessage({ type: 'progress', ...p })));
        postMessage({ type: 'ready' });
      } else {
        waiting--;
        const hurry = waiting >= 2; // versurile vin mai repede decât traduce modelul mare
        postMessage({ type: 'translated', key: m.key, text: await mt.translate(m.text, m.lang, hurry) });
      }
    } catch (e) {
      postMessage({ type: 'error', key: m.key, message: String(e?.message ?? e) });
    }
  });
};
