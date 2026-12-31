// «مكالمة سارة»: the sound of a call in the browser, as RADD's own page does it — the microphone resampled to 24 kHz
// mono PCM16 in an AudioWorklet (served by chat-call.ts), and the voice model's PCM16 played back to back.
export const CALL_RATE = 24000;

/** The worklet: the microphone's samples, resampled to CALL_RATE, posted every 40 ms. */
export const MIC_WORKLET = `class P extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/${CALL_RATE};this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0]&&i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=${Math.round(CALL_RATE * 0.04)}){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("zc-mic",P)`;

/** Float samples → base64 PCM16 (little-endian). */
export function pcm64(x: Float32Array): string {
  const b = new Uint8Array(x.length * 2), v = new DataView(b.buffer);
  for (let i = 0; i < x.length; i++) v.setInt16(2 * i, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}
/** Base64 PCM16 → float samples. */
export function unpcm64(str: string): Float32Array<ArrayBuffer> {
  const bin = atob(str), n = bin.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); out[i] = (v >= 32768 ? v - 65536 : v) / 32768; }
  return out;
}
