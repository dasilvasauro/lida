// Monta a pasta www/ que vai dentro do APK ou do GitHub Pages: os mesmos arquivos da versão web, sem etapa de build.
// Uso: node scripts/build-www.mjs
// Na variante Libre, troca js/core/cloud.js por um módulo vazio (sem SDK do Firebase) e não inclui firebase-config.js.
// Na variante Launcher, usa launcher.html como index.html e preserva todos os helpers de js/flavor.js.
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudStub } from './flavor.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'www');
const ITEMS = ['index.html', 'alarm.html', 'launcher.html', 'manifest.webmanifest', 'css', 'js', 'fonts', 'icons', 'sounds'];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
for (const it of ITEMS) {
  const src = join(ROOT, it);
  if (!existsSync(src)) throw new Error(`Falta ${it}`);
  cpSync(src, join(OUT, it), { recursive: true });
}

const flavorOf = () => {
  try {
    const m = /^flavor=(\w+)/m.exec(readFileSync(join(ROOT, 'android/flavor.properties'), 'utf8'));
    if (m) return m[1];
  } catch {
    /* sem arquivo: usa a variável */
  }
  return process.env.LIDA_FLAVOR || 'google';
};
const flavor = flavorOf();
const libre = flavor === 'libre' || flavor === 'fdroid';
const launcher = flavor === 'launcher';
if (libre) {
  writeFileSync(join(OUT, 'js/core/cloud.js'), cloudStub(readFileSync(join(ROOT, 'js/core/cloud.js'), 'utf8')));
  rmSync(join(OUT, 'js/firebase-config.js'), { force: true });
}
if (launcher) {
  cpSync(join(ROOT, 'launcher.html'), join(OUT, 'index.html'));
}
const flavorSrc = readFileSync(join(ROOT, 'js/flavor.js'), 'utf8');
const outFlavor = flavorSrc.replace(/export const FLAVOR = '[^']+';/, `export const FLAVOR = '${libre ? 'libre' : launcher ? 'launcher' : 'google'}';`);
writeFileSync(join(OUT, 'js/flavor.js'), outFlavor);
console.log(`www/ pronta (${ITEMS.join(', ')}) · variante ${libre ? 'libre' : launcher ? 'launcher' : 'google'}`);
