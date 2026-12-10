// Compile crates/drop-sweat-sim en WebAssembly et copie le module dans packages/sim-wasm/wasm (fichier versionné :
// le dépôt reste utilisable sans Rust). Usage : pnpm build:wasm
import { execFileSync } from 'node:child_process';
import { copyFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const crate = root + 'crates/drop-sweat-sim';
execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown'], { cwd: crate, stdio: 'inherit' });
const src = crate + '/target/wasm32-unknown-unknown/release/drop_sweat_sim.wasm';
const dst = root + 'packages/sim-wasm/wasm/drop_sweat_sim.wasm';
copyFileSync(src, dst);
console.log(`${dst} : ${(statSync(dst).size / 1024).toFixed(1)} Ko`);
