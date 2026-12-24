// O singură sursă pentru versiunea bibliotecii, folosită de ambii workeri.
import * as T from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
T.env.allowLocalModels = false;
export { T };

/** Adună progresul mai multor fișiere într-un singur raport {loaded, total}. */
export function progress(report) {
  const files = new Map();
  return (e) => {
    if (e.status !== 'progress' || !e.total) return;
    files.set(e.name + '/' + e.file, [e.loaded, e.total]);
    let loaded = 0, total = 0;
    for (const [l, t] of files.values()) { loaded += l; total += t; }
    report({ loaded, total });
  };
}
