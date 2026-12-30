// Edição do aplicativo: 'standard' (Lida) ou 'essential' (Lida Essential).
//
// No Lida Essential:
// - Sem elementos de gamificação (XP, níveis, títulos, marcos, Loja, ouro, vouchers, impulsos,
//   power-ups, prêmio do dia, estilo de jogo, punições, limites de P0/P1, desafio do dia, desapego).
// - Mantém tarefas, projetos, etiquetas, sprints, tarefas com tempo, rotinas, hábitos (com sequência
//   individual), água, foco/Pomodoro, esvaziar a mente, IPL, humor, visão e reflexões.
// - Todos os temas e conjuntos de sons são liberados.
// - Bases local (IndexedDB / localStorage) e na nuvem (profiles/{uid}.essentialPersonal -> spaces/{sid})
//   totalmente separadas do Lida tradicional, mesmo usando o mesmo e-mail.
// - Login com conta Microsoft além da Google, com leitura opcional do Calendário Microsoft.

function detectEdition() {
  try {
    if (typeof window !== 'undefined') {
      if (window.__LIDA_EDITION__ === 'essential') return 'essential';
      if (window.__LIDA_DESKTOP__?.edition === 'essential') return 'essential';
      if (typeof document !== 'undefined' && document.documentElement?.dataset?.edition === 'essential') return 'essential';
      const q = new URLSearchParams(window.location?.search || '').get('edition');
      if (q === 'essential') return 'essential';
    }
    if (typeof process !== 'undefined' && process.env?.LIDA_EDITION === 'essential') return 'essential';
  } catch {
    /* ambiente sem DOM */
  }
  return 'standard';
}

function detectLauncher() {
  try {
    if (typeof window !== 'undefined') {
      if (window.__LIDA_LAUNCHER__ === true) return true;
      if (typeof document !== 'undefined' && document.documentElement?.dataset?.launcher === '1') return true;
      const q = new URLSearchParams(window.location?.search || '').get('launcher');
      if (q === '1') return true;
    }
    if (typeof process !== 'undefined' && process.env?.LIDA_LAUNCHER === '1') return true;
  } catch {
    /* ambiente sem DOM */
  }
  return false;
}

let forcedEdition = null;
let forcedLauncher = null;

export function setEditionForTest(ed) {
  forcedEdition = ed;
}

export function setLauncherForTest(val) {
  forcedLauncher = val;
}

export const getEdition = () => forcedEdition || detectEdition();
export const isEssential = () => getEdition() === 'essential';
export const isLauncher = () => (forcedLauncher !== null ? forcedLauncher : detectLauncher());

export const appName = () => (isLauncher() ? 'Lida Launcher' : isEssential() ? 'Lida Essential' : 'Lida');
export const appIcon = () => (isEssential() ? 'icons/essential-192x192.png' : 'icons/pwa-192x192.png');
export const brandHtml = () => (isLauncher() ? '<span>Lida</span><span class="edition-tag">Launcher</span>' : isEssential() ? '<span>Lida</span><span class="edition-tag">Essential</span>' : '<span>Lida</span>');
export const brandTitle = (section = '') => {
  const base = appName();
  return section ? `${section} · ${base}` : base;
};

// Bancos e chaves locais totalmente isolados entre Lida e Lida Essential.
export const dbName = (demo = false) => {
  const prefix = isEssential() ? 'lida3-essential' : 'lida3';
  return demo ? `${prefix}-demo` : prefix;
};
export const lsKey = (suffix) => `${isEssential() ? 'lida.essential.' : 'lida.'}${suffix}`;

// Campos no documento profiles/{uid} do Firestore:
// usar o mesmo e-mail no Lida e no Lida Essential abre espaços cifrados completamente independentes.
export const profilePersonalField = () => (isEssential() ? 'essentialPersonal' : 'personal');
export const profileSharedField = () => (isEssential() ? 'essentialShared' : 'shared');
