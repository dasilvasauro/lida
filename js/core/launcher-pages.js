// Ordenação e visibilidade das páginas do Lida Launcher.
const KEY = 'lida.launcher.pages.v1';

export const ALL_PAGES = [
  { id: 'widgets', label: 'Widgets', ic: 'widgets', required: false },
  { id: 'apps', label: 'Apps', ic: 'apps', required: false },
  { id: 'hoje', label: 'Início', ic: 'home', required: true },
  { id: 'toolkit', label: 'Toolkit', ic: 'toolkit', required: false },
  { id: 'planejar', label: 'Planejar', ic: 'upcoming', required: false },
  { id: 'habitos', label: 'Hábitos', ic: 'habit', required: false },
  { id: 'loja', label: 'Loja', ic: 'shop', required: false },
  { id: 'hub', label: 'Hub', ic: 'book', required: false },
  { id: 'eu', label: 'Eu', ic: 'user', required: false },
];

export function defaultPagesConfig() {
  return {
    order: ALL_PAGES.map((p) => p.id),
    hidden: [],
    homeId: 'hoje',
  };
}

export function loadPagesConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw) return defaultPagesConfig();
    const known = new Set(ALL_PAGES.map((p) => p.id));
    const order = (Array.isArray(raw.order) ? raw.order : []).filter((id) => known.has(id));
    for (const p of ALL_PAGES) if (!order.includes(p.id)) order.push(p.id);
    const hidden = (Array.isArray(raw.hidden) ? raw.hidden : []).filter((id) => id !== 'hoje' && known.has(id));
    const homeId = known.has(raw.homeId) && !hidden.includes(raw.homeId) ? raw.homeId : 'hoje';
    return { order, hidden, homeId };
  } catch {
    return defaultPagesConfig();
  }
}

export function savePagesConfig(cfg) {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* ignora */ }
  return cfg;
}

export function activePagesList(cfg = loadPagesConfig()) {
  const byId = Object.fromEntries(ALL_PAGES.map((p) => [p.id, p]));
  return cfg.order.filter((id) => byId[id] && !cfg.hidden.includes(id)).map((id) => byId[id]);
}

export function movePage(cfg, id, dir) {
  const order = [...cfg.order];
  const idx = order.indexOf(id);
  const to = idx + dir;
  if (idx < 0 || to < 0 || to >= order.length) return cfg;
  [order[idx], order[to]] = [order[to], order[idx]];
  return { ...cfg, order };
}

export function togglePageHidden(cfg, id) {
  if (id === 'hoje') return cfg;
  const hidden = new Set(cfg.hidden);
  if (hidden.has(id)) hidden.delete(id);
  else hidden.add(id);
  const next = { ...cfg, hidden: [...hidden] };
  if (next.hidden.includes(next.homeId)) next.homeId = 'hoje';
  return next;
}
