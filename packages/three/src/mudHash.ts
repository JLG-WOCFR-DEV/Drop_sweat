import * as TSLTyped from 'three/tsl';
// typages TSL désactivés comme dans wetness.ts
const TSL: any = TSLTyped;
const { Fn, float, uint } = TSL;

/** Même hachage entier que la buée (`dsMix32` de wetness.ts, `Mix` d'Unreal) : mêmes taches aux mêmes endroits. */
export const mix32: any = Fn(([p]: [any]) => {
  const v = p.toVar();
  v.assign(v.bitXor(v.shiftRight(uint(16))).mul(uint(0x85ebca6b)));
  v.assign(v.bitXor(v.shiftRight(uint(13))).mul(uint(0xc2b2ae35)));
  return v.bitXor(v.shiftRight(uint(16)));
}).setLayout({ name: 'dsMudMix', type: 'uint', inputs: [{ name: 'p', type: 'uint' }] });

export const unit = (h: any) => float(h.bitAnd(uint(0xffff))).div(65536);
