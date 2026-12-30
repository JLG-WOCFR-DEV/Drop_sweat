// Lot 6.3c : lance la copie locale de Raider (unreal/target/Raider) en -game, hors écran, avec un script Python en jeu.
// Usage : node tools/raider-trial/lancer.mjs <out> [--mode temoin|decouverte|captures|perf|abri|vitre|pierre|meteo|sol|installe|film|eclair|pont|voile|boue|tenue|lieux|tissu] [--res 2560x1440]
//         [--place 0] [--timeout 1500] [--env CLE=VAL ...] [--arg -Option ...]
// Le script en jeu (essai.py) lit ESSAI_MODE, ESSAI_OUT et ESSAI_PONT, pilote le jeu par le pont QA de ADemoVisit
// (-DemoQA) et écrit <out>/essai.json et <out>/captures/*.png. Rien n'est écrit hors de unreal/target/Raider et <out>.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, createWriteStream } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ici = dirname(fileURLToPath(import.meta.url));
const racine = resolve(ici, '../..');
const copie = join(racine, 'unreal/target/Raider');
const moteur = process.env.DROPSWEAT_UE ?? 'H:/Unreal_Engine_5.8/UE_5.9/Engine';
const editeur = join(moteur, 'Binaries/Win64/UnrealEditor.exe');
const carte = '/Game/Kerguehennec_UnifieeV14/L_Unifiee_V14';

const argv = process.argv.slice(2);
if (!argv[0] || argv[0].startsWith('--')) {
  console.error('usage : node tools/raider-trial/lancer.mjs <out> [--mode …] [--res LxH] [--place N] [--timeout s] [--env K=V] [--arg -X]');
  process.exit(2);
}
const out = resolve(argv[0]);
const o = { mode: 'temoin', res: '2560x1440', place: '0', timeout: '1500', env: [], arg: [] };
for (let i = 1; i < argv.length; i++) {
  const k = argv[i].replace(/^--/, '');
  if (k === 'env' || k === 'arg') o[k].push(argv[++i]);
  else o[k] = argv[++i];
}
if (!existsSync(join(copie, 'Project/KergDemo.uproject'))) throw new Error('copie absente : ' + copie);
const unreals = () => execFileSync('powershell', ['-NoProfile', '-Command',
  "Get-CimInstance Win32_Process -Filter \"Name like 'UnrealEditor%'\" | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8' })
  .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
if (unreals().some((l) => l.includes('target\\Raider') || l.includes('target/Raider'))) {
  console.error('refus : un Unreal tourne déjà sur la copie');
  process.exit(2);
}
// GPU partagé : attendre qu'aucun autre Unreal ne tourne (autre projet, mesures en cours), 15 min au plus
{
  const fin = Date.now() + 15 * 60e3;
  let dit = false;
  while (unreals().length && Date.now() < fin) {
    if (!dit) { console.log('attente : un autre Unreal tourne'); dit = true; }
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (unreals().length) console.log('autre Unreal encore présent après 15 min : lancement quand même (mesures de temps non fiables)');
}

mkdirSync(join(out, 'captures'), { recursive: true });
const pont = join(out, 'visit');
writeFileSync(pont + '.command.json', JSON.stringify({ seq: 0, action: 'noop' }));
const [rx, ry] = o.res.split('x');
const args = [
  join(copie, 'Project/KergDemo.uproject'), carte, '-game',
  `-ResX=${rx}`, `-ResY=${ry}`, '-ForceRes', '-nosplash', '-Multiprocess', '-MultiprocessSaveConfig',
  '-RenderOffscreen', '-unattended', '-nosound', '-nop4', '-DisablePlugins=FSR', '-RaiderNoDLSS5',
  '-ini:Engine:[SystemSettings]:r.RDG.AsyncCompute=0', `-DemoPlace=${o.place}`,
  `-UserDir=${join(copie, 'UserDataQA')}`,
  '-DDC=(InstalledProjectPak,InstalledEnginePak,Local)', `-LocalDataCachePath=${join(copie, 'DerivedDataCache')}`,
  `-DemoQA=${pont.replaceAll('\\', '/')}`,
  `-ExecCmds=py ${join(ici, 'essai.py').replaceAll('\\', '/')}`,
  `-abslog=${join(out, 'game.log')}`, ...o.arg,
];
const env = {
  ...process.env, TEMP: join(copie, 'Temp'), TMP: join(copie, 'Temp'),
  'UE-LocalDataCachePath': join(copie, 'DerivedDataCache'), PYTHONUTF8: '1',
  ESSAI_MODE: o.mode, ESSAI_OUT: out, ESSAI_PONT: pont, ESSAI_TIMEOUT: o.timeout,
};
for (const kv of o.env) { const i = kv.indexOf('='); env[kv.slice(0, i)] = kv.slice(i + 1); }
mkdirSync(env.TEMP, { recursive: true });
writeFileSync(join(out, 'lancement.json'), JSON.stringify({ editeur, args, mode: o.mode, debut: new Date().toISOString() }, null, 1));

const t0 = Date.now();
const log = createWriteStream(join(out, 'console.log'));
const p = spawn(editeur, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
p.stdout.pipe(log); p.stderr.pipe(log);
const delai = setTimeout(() => { console.error('délai dépassé : arrêt du jeu'); p.kill(); }, (Number(o.timeout) + 300) * 1000);
p.on('exit', (code) => {
  clearTimeout(delai);
  const s = ((Date.now() - t0) / 1000).toFixed(0);
  let r = null;
  try { r = JSON.parse(readFileSync(join(out, 'essai.json'), 'utf8')); } catch { /* absent */ }
  console.log(`jeu terminé : code ${code}, ${s} s, essai.json ${r ? (r.passed ? 'réussi' : 'incomplet') : 'absent'}`);
  if (r?.error) console.log(r.error.split('\n').slice(-6).join('\n'));
  process.exit(r?.passed ? 0 : 1);
});
