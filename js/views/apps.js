// Tela de Apps minimalista do Lida Launcher:
// - Carregamento instantâneo (cache em localStorage + cache WebP em disco no Android)
// - Ícones grandes (4.1rem), pastas com pop-up centralizado e blur
// - Modo alternativo somente texto (estilo Niagara) com renomeação livre
import {
  loadAppsConfig,
  saveAppsConfig,
  setDisplayMode,
  addPinnedApp,
  removePinnedApp,
  renameAppAlias,
  createFolder,
  renameFolder,
  deleteFolder,
  moveAppToFolder,
  groupedApps,
  displayAppName,
  listInstalledApps,
  getAppIcons,
  launchApp,
  openAppInfo,
} from '../core/launcher-apps.js';
import { getUsageStats, formatDuration, loadWellbeingRules } from '../core/wellbeing.js';
import { esc, norm } from '../lib/util.js';
import { icon, sheet, promptDialog, confirmDialog, toast, empty } from '../ui/ui.js';
import { onLongPress } from './tasks.js';
import { isNative } from '../native.js';

const iconMem = new Map();
let usageMap = new Map();
let installedCache = null;

function appIconHtml(app, size = 'xl') {
  const src = iconMem.get(app.packageName);
  if (src) return `<img class="la-icon ${size}" src="data:image/webp;base64,${src}" alt="">`;
  const ch = displayAppName(app).slice(0, 1).toUpperCase();
  return `<span class="la-icon la-fallback ${size}" aria-hidden="true">${esc(ch)}</span>`;
}

async function fetchMissingIcons(pkgs) {
  const missing = [...new Set(pkgs)].filter((p) => p && !iconMem.has(p));
  if (!missing.length || !isNative()) return false;
  const loaded = await getAppIcons(missing);
  let got = false;
  for (const [k, v] of Object.entries(loaded || {})) {
    if (v) { iconMem.set(k, v); got = true; }
  }
  return got;
}

function usageBadge(pkg, ruleMap) {
  const u = usageMap.get(pkg);
  const r = ruleMap.get(pkg);
  if (!u && !r) return '';
  const usedSec = Math.floor((u?.totalMs || 0) / 1000);
  if (r?.dailyLimitMin > 0) {
    const leftSec = Math.max(0, r.dailyLimitMin * 60 - usedSec);
    return `<small class="la-usage${leftSec <= 120 ? ' warn' : ''}">${leftSec > 0 ? `${formatDuration(leftSec)} rest.` : 'limite'}</small>`;
  }
  return usedSec >= 60 ? `<small class="la-usage">${formatDuration(usedSec)}</small>` : '';
}

export const appsView = {
  title: 'Apps',
  sub: () => 'Minimalista',
  async render(el) {
    let cfg = loadAppsConfig();
    const rules = loadWellbeingRules();
    const ruleMap = new Map(rules.filter((r) => r.enabled !== false).map((r) => [r.packageName, r]));

    const paint = () => {
      const { loose, folders } = groupedApps(cfg);
      const isText = cfg.displayMode === 'text';
      const hasAny = loose.length > 0 || folders.length > 0;
      el.innerHTML = `
        <div class="la-head">
          <div>
            <h2>Aplicativos</h2>
            <p class="hint">${isText ? 'Modo texto minimalista' : 'Apenas seus apps essenciais'}</p>
          </div>
          <div class="la-actions">
            <button type="button" class="icon-btn" data-toggle-mode title="${isText ? 'Mostrar ícones' : 'Somente texto'}" aria-label="Alternar modo de exibição">${icon(isText ? 'grid' : 'az')}</button>
            <button type="button" class="icon-btn" data-add-folder title="Nova pasta" aria-label="Nova pasta">${icon('folder')}</button>
            <button type="button" class="icon-btn la-add-btn" data-add-app title="Adicionar app" aria-label="Adicionar app">${icon('plus')}</button>
          </div>
        </div>
        ${!hasAny
          ? empty({
              ic: 'apps',
              title: 'Espaço limpo',
              text: 'Adicione apenas os aplicativos que você escolhe usar com intenção.',
            }) + '<div class="la-empty-cta"><button type="button" class="btn primary" data-add-app-cta>Adicionar primeiro app</button></div>'
          : isText
            ? renderTextMode(loose, folders, ruleMap)
            : renderIconMode(loose, folders, ruleMap)
        }
        <div class="la-foot">
          <button type="button" class="btn ghost small" data-open-wellbeing>${icon('shieldLock')}<span>Limites e uso</span></button>
        </div>`;
      bindApps(el, cfg, ruleMap, (next) => {
        cfg = saveAppsConfig(next);
        paint();
      });
    };

    paint();
    if (isNative()) {
      const pinnedPkgs = cfg.pinned.map((a) => a.packageName);
      const [gotIcons, st] = await Promise.all([
        fetchMissingIcons(pinnedPkgs),
        getUsageStats({ days: 1 }),
      ]);
      usageMap = new Map((st?.apps || []).map((a) => [a.packageName, a]));
      if (el.isConnected && (gotIcons || usageMap.size > 0)) paint();
    }
  },
};

function renderIconMode(loose, folders, ruleMap) {
  const folderCards = folders
    .map((f) => {
      const mini = f.apps.slice(0, 4).map((a) => appIconHtml(a, 'sm')).join('');
      return `<button type="button" class="la-folder-card" data-folder="${esc(f.id)}">
        <div class="la-folder-grid">${mini || `<span class="la-folder-empty">${icon('folder', 'sm')}</span>`}</div>
        <span class="la-label">${esc(f.name)}</span>
        <small>${f.apps.length}</small>
      </button>`;
    })
    .join('');

  const looseCards = loose
    .map(
      (a) => `<button type="button" class="la-app-card" data-pkg="${esc(a.packageName)}">
        ${appIconHtml(a, 'xl')}
        <span class="la-label">${esc(displayAppName(a))}</span>
        ${usageBadge(a.packageName, ruleMap)}
      </button>`,
    )
    .join('');

  return `${folders.length ? `<section class="la-section"><div class="la-folder-list">${folderCards}</div></section>` : ''}
    ${loose.length ? `<section class="la-section"><div class="la-app-grid">${looseCards}</div></section>` : ''}`;
}

function renderTextMode(loose, folders, ruleMap) {
  const folderRows = folders
    .map(
      (f) => `<button type="button" class="la-text-row la-text-folder" data-folder="${esc(f.id)}">
        <span class="la-text-name">${esc(f.name)}</span>
        <span class="la-text-meta">${f.apps.length} ${icon('right', 'sm')}</span>
      </button>`,
    )
    .join('');
  const appRows = loose
    .map(
      (a) => `<button type="button" class="la-text-row" data-pkg="${esc(a.packageName)}">
        <span class="la-text-name">${esc(displayAppName(a))}</span>
        ${usageBadge(a.packageName, ruleMap)}
      </button>`,
    )
    .join('');
  return `<div class="la-text-list">${appRows}${folderRows}</div>`;
}

function bindApps(el, cfg, ruleMap, updateCfg) {
  el.querySelector('[data-toggle-mode]')?.addEventListener('click', () => {
    updateCfg(setDisplayMode(cfg, cfg.displayMode === 'text' ? 'icons' : 'text'));
  });
  el.querySelector('[data-add-folder]')?.addEventListener('click', async () => {
    const name = await promptDialog('Nova pasta', { label: 'Nome da pasta' });
    if (name) updateCfg(createFolder(cfg, name));
  });
  el.querySelector('[data-add-app]')?.addEventListener('click', () => openAddAppSheet(cfg, updateCfg));
  el.querySelector('[data-add-app-cta]')?.addEventListener('click', () => openAddAppSheet(cfg, updateCfg));
  el.querySelector('[data-open-wellbeing]')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('lida:close-apps'));
    location.hash = 'ajustes-bemestar';
  });

  el.querySelectorAll('[data-pkg]').forEach((btn) => {
    const pkg = btn.dataset.pkg;
    const item = cfg.pinned.find((a) => a.packageName === pkg);
    btn.onclick = () => tryLaunch(pkg, displayAppName(item), btn);
    onLongPress(btn, () => openAppOptionsSheet(cfg, item, updateCfg));
  });

  el.querySelectorAll('[data-folder]').forEach((btn) => {
    const fid = btn.dataset.folder;
    const folder = cfg.folders.find((f) => f.id === fid);
    if (!folder) return;
    btn.onclick = () => openFolderPopup(cfg, folder, ruleMap, updateCfg);
    onLongPress(btn, () => openFolderOptionsSheet(cfg, folder, updateCfg));
  });
}

async function tryLaunch(pkg, name, sourceEl = null) {
  if (!isNative()) return toast(`Abrir "${name}" (disponível no APK).`);
  const lnRoot = document.querySelector('.ln-root');
  if (sourceEl) sourceEl.classList.add('is-launching');
  if (lnRoot) lnRoot.classList.add('anim-app-launch');

  let rect = null;
  try {
    const target = sourceEl?.querySelector?.('.la-icon') || sourceEl;
    const r = target?.getBoundingClientRect?.();
    if (r && r.width > 0 && r.height > 0) {
      const dpr = window.devicePixelRatio || 1;
      rect = {
        x: Math.round(r.left * dpr),
        y: Math.round(r.top * dpr),
        w: Math.round(r.width * dpr),
        h: Math.round(r.height * dpr),
      };
    }
  } catch { /* ignora */ }

  const res = await launchApp(pkg, rect);
  setTimeout(() => {
    sourceEl?.classList.remove('is-launching');
    lnRoot?.classList.remove('anim-app-launch');
  }, 220);

  if (res && res.ok === false) {
    if (res.reason === 'blocked') {
      toast(`${name} está bloqueado agora${res.cooldownLeftSec ? ` (${formatDuration(res.cooldownLeftSec)})` : ''}.`);
    } else toast(`Não foi possível abrir ${name}.`);
  } else {
    setTimeout(() => window.dispatchEvent(new CustomEvent('lida:close-apps')), 180);
  }
}

/* ---------- Pop-up centralizado de Pasta com Blur ---------- */
function openFolderPopup(cfg, folder, ruleMap, updateCfg) {
  const apps = groupedApps(cfg).folders.find((f) => f.id === folder.id)?.apps || [];
  const wrap = document.createElement('div');
  wrap.className = 'la-folder-popup-wrap';
  wrap.innerHTML = `<div class="la-folder-popup" role="dialog" aria-modal="true" aria-label="${esc(folder.name)}">
    <div class="la-fp-head">
      <button type="button" class="la-fp-title" data-fp-ren>${esc(folder.name)}</button>
      <div class="la-actions">
        <button type="button" class="icon-btn" data-fp-add aria-label="Adicionar app">${icon('plus', 'sm')}</button>
        <button type="button" class="icon-btn" data-fp-opt aria-label="Opções">${icon('sliders', 'sm')}</button>
      </div>
    </div>
    ${!apps.length
      ? '<p class="hint" style="text-align:center;padding:1.5rem 0">Pasta vazia.</p>'
      : `<div class="la-fp-grid">${apps
          .map(
            (a) => `<button type="button" class="la-app-card" data-fpkg="${esc(a.packageName)}">
              ${appIconHtml(a, 'xl')}
              <span class="la-label">${esc(displayAppName(a))}</span>
              ${usageBadge(a.packageName, ruleMap)}
            </button>`,
          )
          .join('')}</div>`
    }
  </div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));

  const close = () => {
    wrap.classList.remove('open');
    setTimeout(() => wrap.remove(), 220);
  };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.querySelector('[data-fp-ren]').onclick = async () => {
    close();
    const name = await promptDialog('Renomear pasta', { value: folder.name });
    if (name) updateCfg(renameFolder(cfg, folder.id, name));
  };
  wrap.querySelector('[data-fp-add]').onclick = () => {
    close();
    openAddAppSheet(cfg, updateCfg, folder.id);
  };
  wrap.querySelector('[data-fp-opt]').onclick = () => {
    close();
    openFolderOptionsSheet(cfg, folder, updateCfg);
  };
  wrap.querySelectorAll('[data-fpkg]').forEach((b) => {
    const pkg = b.dataset.fpkg;
    const item = cfg.pinned.find((a) => a.packageName === pkg);
    b.onclick = () => {
      tryLaunch(pkg, displayAppName(item), b);
      setTimeout(close, 160);
    };
    onLongPress(b, () => { close(); openAppOptionsSheet(cfg, item, updateCfg); });
  });
}

function openFolderOptionsSheet(cfg, folder, updateCfg) {
  sheet({
    title: folder.name,
    body: `<div class="set-list">
      <button type="button" class="set-row" data-ren>${icon('edit')}<span class="grow">Renomear pasta</span></button>
      <button type="button" class="set-row danger-text" data-del>${icon('trash')}<span class="grow">Excluir pasta</span></button>
    </div>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-ren]').onclick = async () => {
        close();
        const name = await promptDialog('Renomear pasta', { value: folder.name });
        if (name) updateCfg(renameFolder(cfg, folder.id, name));
      };
      sEl.querySelector('[data-del]').onclick = async () => {
        close();
        const ok = await confirmDialog(`Os apps de "${folder.name}" continuarão na sua lista.`, { title: 'Excluir pasta?', danger: true, ok: 'Excluir' });
        if (ok) updateCfg(deleteFolder(cfg, folder.id));
      };
    },
  });
}

function openAppOptionsSheet(cfg, item, updateCfg) {
  if (!item) return;
  sheet({
    title: displayAppName(item),
    body: `<p class="hint" style="margin-bottom:.75rem">${esc(item.label)}</p>
      <div class="set-list">
        <button type="button" class="set-row" data-ren>${icon('edit')}<span class="grow">Alterar nome exibido<small>Ex.: WhatsApp → Comunicação</small></span></button>
        <button type="button" class="set-row" data-move>${icon('folder')}<span class="grow">Mover para pasta</span></button>
        <button type="button" class="set-row" data-limit>${icon('shieldLock')}<span class="grow">Limites e escurecimento</span></button>
        ${isNative() ? `<button type="button" class="set-row" data-info>${icon('info')}<span class="grow">Informações do app</span></button>` : ''}
        <button type="button" class="set-row danger-text" data-rem>${icon('trash')}<span class="grow">Remover da lista</span></button>
      </div>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-ren]').onclick = async () => {
        close();
        const alias = await promptDialog('Nome exibido', { label: 'Deixe vazio para voltar ao original', value: item.alias || '' });
        if (alias !== null) updateCfg(renameAppAlias(cfg, item.packageName, alias));
      };
      sEl.querySelector('[data-move]').onclick = () => {
        close();
        sheet({
          title: displayAppName(item),
          body: `<div class="set-list">
            <button type="button" class="set-row" data-dest="">${icon('apps')}<span class="grow">Sem pasta</span>${!item.folderId ? icon('check', 'sm') : ''}</button>
            ${cfg.folders.map((f) => `<button type="button" class="set-row" data-dest="${esc(f.id)}">${icon('folder')}<span class="grow">${esc(f.name)}</span>${item.folderId === f.id ? icon('check', 'sm') : ''}</button>`).join('')}
          </div>`,
          onMount(mEl, mClose) {
            mEl.querySelectorAll('[data-dest]').forEach((b) => {
              b.onclick = () => { updateCfg(moveAppToFolder(cfg, item.packageName, b.dataset.dest || null)); mClose(); };
            });
          },
        });
      };
      sEl.querySelector('[data-limit]').onclick = () => { close(); location.hash = 'ajustes-bemestar'; };
      sEl.querySelector('[data-info]')?.addEventListener('click', () => { close(); openAppInfo(item.packageName); });
      sEl.querySelector('[data-rem]').onclick = () => {
        close();
        updateCfg(removePinnedApp(cfg, item.packageName));
        toast(`${displayAppName(item)} removido.`);
      };
    },
  });
}

export async function openAddAppSheet(cfg, updateCfg, targetFolderId = null) {
  let all = installedCache || [];
  if (isNative() && !all.length) {
    all = await listInstalledApps({ includeIcons: false });
    installedCache = all;
  } else if (!isNative() && !all.length) {
    all = [
      { packageName: 'com.whatsapp', label: 'WhatsApp' },
      { packageName: 'com.amazon.kindle', label: 'Kindle' },
      { packageName: 'com.spotify.music', label: 'Spotify' },
      { packageName: 'com.google.android.gm', label: 'Gmail' },
      { packageName: 'com.android.chrome', label: 'Chrome' },
    ];
  }
  const pinnedSet = new Set(cfg.pinned.map((a) => a.packageName));
  sheet({
    title: 'Adicionar aplicativo',
    wide: true,
    body: `<input type="search" class="la-search" data-q placeholder="Buscar aplicativo…" autocomplete="off">
      <div class="la-picker" data-list></div>`,
    onMount(sEl) {
      const listEl = sEl.querySelector('[data-list]');
      const qEl = sEl.querySelector('[data-q]');
      const draw = async () => {
        const q = norm(qEl.value);
        const filtered = all.filter((a) => !q || norm(a.label).includes(q) || norm(a.packageName).includes(q)).slice(0, 60);
        listEl.innerHTML = filtered.length
          ? filtered
              .map((a) => {
                const already = pinnedSet.has(a.packageName);
                return `<button type="button" class="la-pick-row${already ? ' added' : ''}" data-add="${esc(a.packageName)}">
                  ${appIconHtml(a, 'sm')}
                  <span class="grow">${esc(a.label)}<small>${esc(a.packageName)}</small></span>
                  ${already ? icon('check', 'sm') : icon('plus', 'sm')}
                </button>`;
              })
              .join('')
          : '<p class="hint">Nenhum app encontrado.</p>';
        listEl.querySelectorAll('[data-add]').forEach((b) => {
          b.onclick = () => {
            const app = all.find((x) => x.packageName === b.dataset.add);
            if (!app) return;
            cfg = addPinnedApp(cfg, app, { folderId: targetFolderId });
            updateCfg(cfg);
            pinnedSet.add(app.packageName);
            toast(`${app.label} adicionado.`);
            draw();
          };
        });
        if (isNative()) {
          const got = await fetchMissingIcons(filtered.slice(0, 24).map((x) => x.packageName));
          if (got && listEl.isConnected) {
            for (const a of filtered.slice(0, 24)) {
              const btn = listEl.querySelector(`[data-add="${CSS.escape(a.packageName)}"] .la-fallback`);
              const b64 = iconMem.get(a.packageName);
              if (btn && b64) btn.outerHTML = `<img class="la-icon sm" src="data:image/webp;base64,${b64}" alt="">`;
            }
          }
        }
      };
      qEl.oninput = draw;
      draw();
      setTimeout(() => qEl.focus(), 100);
    },
  });
}
