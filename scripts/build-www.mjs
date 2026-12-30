// Monta a pasta www/ que vai dentro do APK ou do GitHub Pages: os mesmos arquivos da versão web, sem etapa de build.
// Uso:
//   node scripts/build-www.mjs              (web / APK Lida padrão; inclui essential.html e launcher.html)
//   node scripts/build-www.mjs --essential  (APK Lida Essential: index.html já abre em modo Essential)
//   node scripts/build-www.mjs --launcher   (APK Lida Launcher: index.html já abre em modo Launcher)
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'www');
const essentialOnly = process.argv.includes('--essential') || process.env.LIDA_EDITION === 'essential';
const launcherOnly = process.argv.includes('--launcher') || process.env.LIDA_LAUNCHER === '1';
const ITEMS = ['css', 'js', 'fonts', 'icons', 'sounds'];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);

if (essentialOnly) {
  cpSync(join(ROOT, 'essential.html'), join(OUT, 'index.html'));
  cpSync(join(ROOT, 'manifest-essential.webmanifest'), join(OUT, 'manifest.webmanifest'));
} else if (launcherOnly) {
  cpSync(join(ROOT, 'launcher.html'), join(OUT, 'index.html'));
  cpSync(join(ROOT, 'manifest.webmanifest'), join(OUT, 'manifest.webmanifest'));
} else {
  for (const f of ['index.html', 'essential.html', 'launcher.html', 'manifest.webmanifest', 'manifest-essential.webmanifest']) {
    if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(OUT, f));
  }
}

for (const it of ITEMS) {
  const src = join(ROOT, it);
  if (!existsSync(src)) throw new Error(`Falta ${it}`);
  cpSync(src, join(OUT, it), { recursive: true });
}
console.log(`www/ pronta (${essentialOnly ? 'Lida Essential' : launcherOnly ? 'Lida Launcher' : 'Lida + Essential + Launcher'})`);
