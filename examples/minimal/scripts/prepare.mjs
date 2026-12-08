// Avant `dev` et `build` : reconstruit @drop-sweat/three (l'exemple consomme dist/) et génère les ressources
// si elles manquent (public/ledge.glb, public/ledge-storm.dsweat ; `pnpm assets` les régénère).
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd) => execSync(cmd, { cwd: here, stdio: 'inherit' });
run('pnpm --filter @drop-sweat/three build');
if (!['ledge.glb', 'ledge-storm.dsweat'].every((f) => existsSync(join(here, 'public', f)))) run('pnpm assets');
