// Variante do app: 'google' (com conta Google e Firestore), 'libre' (sem nada do Google)
// ou 'launcher' (Lida como tela inicial do Android, com todos os recursos do Lida normal).
// O scripts/build-www.mjs reescreve FLAVOR no www/ do APK conforme a variante.
export const FLAVOR = 'google';

let forcedLauncher = null;
export function setLauncherForTest(val) {
  forcedLauncher = val;
}

function detectLauncher() {
  if (FLAVOR === 'launcher') return true;
  try {
    if (typeof window !== 'undefined') {
      if (window.__LIDA_LAUNCHER__ === true) return true;
      if (typeof document !== 'undefined' && document.documentElement?.dataset?.launcher === '1') return true;
      if (new URLSearchParams(window.location?.search || '').get('launcher') === '1') return true;
    }
    if (typeof process !== 'undefined' && process.env?.LIDA_LAUNCHER === '1') return true;
  } catch {
    /* ambiente sem DOM */
  }
  return false;
}

export const isLauncher = () => (forcedLauncher !== null ? forcedLauncher : detectLauncher());
