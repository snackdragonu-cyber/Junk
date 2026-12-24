# Versuri live în română

Aplicație web care ascultă o melodie, recunoaște limba (32 de limbi) și afișează versurile traduse în română pe măsură ce se cântă. Totul rulează în browser: fără cont, fără cheie API, fără costuri, iar sunetul nu pleacă de pe dispozitiv.

## Pornire

```
python3 porneste.py
```

Se deschide `http://localhost:8080`. Recomandat: Chrome sau Edge pe un calculator cu placă grafică.

## Pe GitHub Pages

În repo: **Settings → Pages → Deploy from a branch**, alege ramura și `/ (root)`, apoi **Save**. Aplicația apare la `https://<utilizator>.github.io/<repo>/versuri-live/`.

Pentru telefon, folderul trebuie pus pe orice găzduire statică cu **https** (GitHub Pages, Netlify, Cloudflare Pages), fiindcă browserele permit microfonul doar pe https sau localhost.

## Surse de sunet

- **Microfon**: muzica se aude în cameră.
- **Filă din browser**: YouTube, Spotify Web etc. (doar pe calculator, Chrome/Edge). Bifează „Partajează și sunetul filei”.
- **Fișier audio**: MP3, WAV, M4A.

## Calitate

| Variantă | Recunoaștere | Traducere | Descărcare |
|---|---|---|---|
| Rapid | Whisper base | OPUS-MT, prin engleză | ≈ 300 MB |
| Echilibrat | Whisper small | NLLB-200 600M, direct | ≈ 1,4 GB |
| Precis (cere WebGPU) | Whisper large-v3-turbo | NLLB-200 600M, direct | ≈ 1,9 GB |

Dacă NLLB rămâne în urma melodiei, versurile în așteptare sunt traduse cu OPUS-MT.

Modelele se descarcă o singură dată, de pe Hugging Face.

## Limite

- Versurile apar cu câteva secunde după ce sunt cântate: un vers trebuie auzit ca să poată fi tradus.
- Vocile acoperite de instrumente, rapul foarte rapid și argoul se aud sau se traduc greșit uneori. Dacă limba e ghicită greșit, alege-o manual.
- Traducerea e automată, vers cu vers, deci metaforele pot ieși literale.
- NLLB-200 are licență CC-BY-NC 4.0: **doar uz necomercial**. Varianta Rapid nu îl folosește.

## Cod

- `engine.js`: Whisper și traducerea
- `stream.js`: logica live (ferestre de sunet, versuri definitive, limbă, filtrarea halucinațiilor)
- `asr-worker.js`, `mt-worker.js`: rulează modelele în paralel, fără să blocheze pagina
- `capture-worklet.js`: aduce sunetul la 16 kHz
- `npm test`: testele logicii live
