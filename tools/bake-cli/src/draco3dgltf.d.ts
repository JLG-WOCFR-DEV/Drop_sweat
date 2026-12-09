// Décodeur Draco de Google (module Emscripten, sans types publiés) : seule la fabrique du décodeur sert ici.
declare module 'draco3dgltf' {
  const draco3d: { createDecoderModule(opts?: object): Promise<unknown>; createEncoderModule(opts?: object): Promise<unknown> };
  export default draco3d;
}
