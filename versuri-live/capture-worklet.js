// Amestecă în mono, coboară la 16 kHz și trimite bucăți de 0,25 s.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.pos = 0;
    this.prev = 0;
    this.out = new Float32Array(4000);
    this.n = 0;
  }
  process([input]) {
    const len = input[0]?.length ?? 0;
    for (let i = 0; i < len; i++) {
      let x = 0;
      for (const ch of input) x += ch[i];
      x /= input.length;
      // interpolare liniară; filtrul trece-jos e pus înainte, în graful audio
      while (this.pos <= 1) {
        this.out[this.n++] = this.prev + (x - this.prev) * this.pos;
        if (this.n === this.out.length) {
          this.port.postMessage(this.out, [this.out.buffer]);
          this.out = new Float32Array(4000);
          this.n = 0;
        }
        this.pos += this.step;
      }
      this.pos -= 1;
      this.prev = x;
    }
    return true;
  }
}
registerProcessor('capture', Capture);
