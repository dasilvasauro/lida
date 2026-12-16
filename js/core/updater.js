// Verificação e aplicação de atualizações dentro do Lida Essential (todas as plataformas):
// - Windows (Desktop .exe): consulta GitHub Releases, baixa o .zip, substitui os binários via script e reabre o app.
// - Android (APK): consulta GitHub Releases e baixa o novo Lida-Essential-*.apk para instalar por cima.
// - Web (PWA): força atualização do Service Worker e consulta a última Release.
// - Linux (Desktop): consulta a última Release e oferece abrir a página de download/instalação.
import { app } from '../state.js';
import { isEssential } from '../edition.js';
import { isDesktop, desktopUpdateCheck, desktopUpdateApply } from '../desktop.js';
import { isNative } from '../native.js';

const REPO = 'dasilvasauro/lida';
const RELEASES_URL = `https://api.github.com/repos/${REPO}/releases?per_page=12`;
const STAGE_RANK = { dev: 0, alpha: 1, alfa: 1, beta: 2, rc: 3, '': 4 };

export function parseVersion(v) {
  const m = String(v || '')
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z]+)[.-]?(\d+))?/);
  if (!m) return [0, 0, 0, -1, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3]), STAGE_RANK[(m[4] || '').toLowerCase()] ?? 0, Number(m[5] || 0)];
}

export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < pa.length; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(remote, current = app.version) {
  return compareVersions(remote, current) > 0;
}

export function selectLatestRelease(releases) {
  const valid = (Array.isArray(releases) ? releases : []).filter((r) => r && !r.draft && r.tag_name);
  if (!valid.length) return null;
  const essentialOnly = valid.filter((r) => (Array.isArray(r.assets) ? r.assets : []).some((a) => /^lida-essential/i.test(String(a?.name || ''))));
  const pool = essentialOnly.length ? essentialOnly : valid;
  pool.sort((a, b) => compareVersions(b.tag_name, a.tag_name));
  return pool[0];
}

export function findEssentialApk(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  return (
    assets.find((a) => /^lida-essential.*\.apk$/i.test(String(a?.name || '')) && a?.browser_download_url) ||
    null
  );
}

export async function checkEssentialUpdate() {
  if (!isEssential()) return { ok: false, error: 'Atualização interna disponível apenas no Lida Essential.' };

  // Desktop (Windows / Linux): consulta direto pelo backend Python (evita CORS/limites do WebView).
  if (isDesktop()) {
    return desktopUpdateCheck();
  }

  // Web PWA: tenta atualizar o Service Worker antes de consultar a Release.
  let swUpdated = false;
  if (!isNative() && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update();
        if (reg.waiting || reg.installing) swUpdated = true;
      }
    } catch {
      /* ignora */
    }
  }

  try {
    const res = await fetch(RELEASES_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!res.ok) return { ok: false, error: `GitHub respondeu HTTP ${res.status}.` };
    const releases = await res.json();
    const rel = selectLatestRelease(releases);
    if (!rel) {
      return { ok: true, current: app.version, latest: app.version, hasUpdate: swUpdated, swUpdated, platform: isNative() ? 'android' : 'web' };
    }
    const tag = String(rel.tag_name || '');
    const latest = tag.replace(/^v/i, '');
    const apk = isNative() ? findEssentialApk(rel) : null;
    const hasUpdate = isNewerVersion(latest, app.version) || swUpdated;
    return {
      ok: true,
      current: app.version,
      latest,
      tag,
      hasUpdate,
      swUpdated,
      notes: String(rel.body || '').trim().slice(0, 1200),
      releaseUrl: String(rel.html_url || `https://github.com/${REPO}/releases`),
      assetName: apk?.name || '',
      assetUrl: apk?.browser_download_url || '',
      assetSize: Number(apk?.size || 0),
      canInstall: isNative() ? !!apk : swUpdated,
      platform: isNative() ? 'android' : 'web',
    };
  } catch (e) {
    return { ok: false, error: `Não foi possível verificar atualizações agora (${e?.message || e}).` };
  }
}

export async function applyEssentialUpdate(info) {
  if (!isEssential()) return { ok: false, error: 'Disponível apenas no Lida Essential.' };
  if (isDesktop()) {
    if (info?.canInstall && info?.assetUrl) {
      return desktopUpdateApply(info.assetUrl);
    }
    if (info?.releaseUrl) {
      window.open(info.releaseUrl, '_blank', 'noopener');
      return { ok: true, opened: true };
    }
    return { ok: false, error: 'Pacote de atualização indisponível.' };
  }
  if (isNative()) {
    const url = info?.assetUrl || info?.releaseUrl;
    if (!url) return { ok: false, error: 'Link do APK não encontrado nesta versão.' };
    window.open(url, '_blank', 'noopener');
    return { ok: true, opened: true };
  }
  // Web PWA: ativa o Service Worker em espera ou recarrega.
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.getRegistration().catch(() => null);
    if (reg?.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
  location.reload();
  return { ok: true, reloaded: true };
}
