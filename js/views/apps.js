// Tela de Apps minimalista do Lida Launcher:
// - Apenas apps escolhidos pelo usuário (sem lista padrão de "todos os apps")
// - Pastas estilo iOS App Library
// - Modo alternativo somente texto (estilo Niagara) com renomeação livre (ex.: WhatsApp -> Comunicação)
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
  launchApp,
  openAppInfo,
} from '../core/launcher-apps.js';
import { getUsageStats, formatDuration, loadWellbeingRules } from '../core/wellbeing.js';
import { esc, norm } from '../lib/util.js';
import { icon, sheet, promptDialog, confirmDialog, toast, empty } from '../ui/ui.js';
import { onLongPress } from './tasks.js';
import { isNative } from '../native.js';

let iconCache = new Map();
let usageMap = new Map();
let installedCache = null;

async function ensureInstalled(force = false) {
  if (installedCache && !force) return installedCache;
  if (!isNative()) return [];
  const apps = await listInstalledApps({ includeIcons: true });
  installedCache = apps;
  for (const a of apps) {
    if (a.icon) iconCache.set(a.packageName, a.icon);
  }
  return apps;
}

async function refreshUsage() {
  if (!isNative()) return;
  const st = await getUsageStats({ days: 1 });
  usageMap = new Map((st.apps || []).map((a) => [a.packageName, a]));
}

function appIconHtml(app, size = 'md') {
  const src = iconCache.get(app.packageName);
  if (src) return `<img class="la-icon ${size}" src="data:image/png;base64,${src}" alt="">`;
  const ch = displayAppName(app).slice(0, 1).toUpperCase();
  return `<span class="la-icon la-fallback ${size}" aria-hidden="true">${esc(ch)}</span>`;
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
            <button type="button" class="icon-btn" data-toggle-mode title="${isText ? 'Mostrar ícones' : 'Somente texto (Niagara)'}" aria-label="Alternar modo de exibição">${icon(isText ? 'grid' : 'az')}</button>
            <button type="button" class="icon-btn" data-add-folder title="Nova pasta" aria-label="Nova pasta">${icon('folder')}</button>
            <button type="button" class="icon-btn la-add-btn" data-add-app title="Adicionar app" aria-label="Adicionar app">${icon('plus')}</button>
          </div>
        </div>
        ${!hasAny
          ? empty({
              ic: 'apps',
              title: 'Espaço limpo',
              text: 'Nenhum app aparece por padrão. Adicione apenas os aplicativos que você escolhe usar com intenção.',
              action: 'Adicionar primeiro app',
            })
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
      await Promise.all([ensureInstalled(), refreshUsage()]);
      if (el.isConnected) paint();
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
        ${appIconHtml(a, 'lg')}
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
        <span class="la-text-meta">${f.apps.length} ${f.apps.length === 1 ? 'app' : 'apps'} ${icon('right', 'sm')}</span>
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
    const name = await promptDialog({ title: 'Nova pasta', label: 'Nome da pasta', placeholder: 'Ex.: Comunicação, Leitura, Bancos…' });
    if (name) updateCfg(createFolder(cfg, name));
  });
  el.querySelector('[data-add-app]')?.addEventListener('click', () => openAddAppSheet(cfg, updateCfg));
  el.querySelector('.empty .btn')?.addEventListener('click', () => openAddAppSheet(cfg, updateCfg));
  el.querySelector('[data-open-wellbeing]')?.addEventListener('click', () => {
    location.hash = 'bem-estar';
  });

  el.querySelectorAll('[data-pkg]').forEach((btn) => {
    const pkg = btn.dataset.pkg;
    const item = cfg.pinned.find((a) => a.packageName === pkg);
    btn.onclick = () => tryLaunch(pkg, displayAppName(item));
    onLongPress(btn, () => openAppOptionsSheet(cfg, item, updateCfg));
  });

  el.querySelectorAll('[data-folder]').forEach((btn) => {
    const fid = btn.dataset.folder;
    const folder = cfg.folders.find((f) => f.id === fid);
    if (!folder) return;
    btn.onclick = () => openFolderSheet(cfg, folder, ruleMap, updateCfg);
    onLongPress(btn, () => openFolderOptionsSheet(cfg, folder, updateCfg));
  });
}

async function tryLaunch(pkg, name) {
  if (!isNative()) {
    toast(`Abrir "${name}" (disponível no APK Android).`);
    return;
  }
  const res = await launchApp(pkg);
  if (res && res.ok === false) {
    if (res.reason === 'blocked') {
      toast(`${name} está bloqueado agora${res.cooldownLeftSec ? ` (${formatDuration(res.cooldownLeftSec)} restantes)` : ''}.`);
    } else {
      toast(`Não foi possível abrir ${name}.`);
    }
  }
}

function openFolderSheet(cfg, folder, ruleMap, updateCfg) {
  const apps = groupedApps(cfg).folders.find((f) => f.id === folder.id)?.apps || [];
  const isText = cfg.displayMode === 'text';
  sheet({
    title: folder.name,
    body: `<div class="la-sheet-bar">
      <button type="button" class="btn small ghost" data-f-add>${icon('plus')}Adicionar app</button>
      <button type="button" class="btn small ghost" data-f-opt>${icon('sliders')}Opções</button>
    </div>
    ${!apps.length
      ? '<p class="hint">Pasta vazia. Adicione ou mova aplicativos para cá.</p>'
      : isText
        ? `<div class="la-text-list">${apps.map((a) => `<button type="button" class="la-text-row" data-fpkg="${esc(a.packageName)}"><span class="la-text-name">${esc(displayAppName(a))}</span>${usageBadge(a.packageName, ruleMap)}</button>`).join('')}</div>`
        : `<div class="la-app-grid">${apps.map((a) => `<button type="button" class="la-app-card" data-fpkg="${esc(a.packageName)}">${appIconHtml(a, 'lg')}<span class="la-label">${esc(displayAppName(a))}</span>${usageBadge(a.packageName, ruleMap)}</button>`).join('')}</div>`
    }`,
    onMount(sEl, close) {
      sEl.querySelector('[data-f-add]').onclick = () => {
        close();
        openAddAppSheet(cfg, updateCfg, folder.id);
      };
      sEl.querySelector('[data-f-opt]').onclick = () => {
        close();
        openFolderOptionsSheet(cfg, folder, updateCfg);
      };
      sEl.querySelectorAll('[data-fpkg]').forEach((b) => {
        const pkg = b.dataset.fpkg;
        const item = cfg.pinned.find((a) => a.packageName === pkg);
        b.onclick = () => {
          close();
          tryLaunch(pkg, displayAppName(item));
        };
        onLongPress(b, () => {
          close();
          openAppOptionsSheet(cfg, item, updateCfg);
        });
      });
    },
  });
}

function openFolderOptionsSheet(cfg, folder, updateCfg) {
  sheet({
    title: `Pasta: ${folder.name}`,
    body: `<div class="set-list">
      <button type="button" class="set-row" data-ren>${icon('edit')}<span class="grow">Renomear pasta</span></button>
      <button type="button" class="set-row danger-text" data-del>${icon('trash')}<span class="grow">Excluir pasta<small>Os apps voltam para fora da pasta</small></span></button>
    </div>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-ren]').onclick = async () => {
        close();
        const name = await promptDialog({ title: 'Renomear pasta', value: folder.name });
        if (name) updateCfg(renameFolder(cfg, folder.id, name));
      };
      sEl.querySelector('[data-del]').onclick = async () => {
        close();
        const ok = await confirmDialog({ title: 'Excluir pasta?', text: `Os apps dentro de "${folder.name}" continuarão na sua lista.`, danger: true, ok: 'Excluir' });
        if (ok) updateCfg(deleteFolder(cfg, folder.id));
      };
    },
  });
}

function openAppOptionsSheet(cfg, item, updateCfg) {
  if (!item) return;
  sheet({
    title: displayAppName(item),
    body: `<p class="hint" style="margin-bottom:.75rem">Nome original: ${esc(item.label)}</p>
      <div class="set-list">
        <button type="button" class="set-row" data-ren>${icon('edit')}<span class="grow">Alterar nome exibido<small>Ex.: "WhatsApp" → "Comunicação"</small></span></button>
        <button type="button" class="set-row" data-move>${icon('folder')}<span class="grow">Mover para pasta</span></button>
        <button type="button" class="set-row" data-limit>${icon('shieldLock')}<span class="grow">Definir limite de uso / escurecimento</span></button>
        ${isNative() ? `<button type="button" class="set-row" data-info>${icon('info')}<span class="grow">Informações do app (Android)</span></button>` : ''}
        <button type="button" class="set-row danger-text" data-rem>${icon('trash')}<span class="grow">Remover da lista minimalista</span></button>
      </div>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-ren]').onclick = async () => {
        close();
        const alias = await promptDialog({ title: 'Nome exibido', label: 'Deixe vazio para voltar ao original', value: item.alias || '', placeholder: item.label });
        if (alias !== null) updateCfg(renameAppAlias(cfg, item.packageName, alias));
      };
      sEl.querySelector('[data-move]').onclick = () => {
        close();
        openMoveFolderSheet(cfg, item, updateCfg);
      };
      sEl.querySelector('[data-limit]').onclick = () => {
        close();
        location.hash = `bem-estar?pkg=${encodeURIComponent(item.packageName)}`;
      };
      sEl.querySelector('[data-info]')?.addEventListener('click', () => {
        close();
        openAppInfo(item.packageName);
      });
      sEl.querySelector('[data-rem]').onclick = () => {
        close();
        updateCfg(removePinnedApp(cfg, item.packageName));
        toast(`${displayAppName(item)} removido da lista.`);
      };
    },
  });
}

function openMoveFolderSheet(cfg, item, updateCfg) {
  sheet({
    title: `Mover "${displayAppName(item)}"`,
    body: `<div class="set-list">
      <button type="button" class="set-row" data-dest="">${icon('apps')}<span class="grow">Sem pasta (tela de Apps)</span>${!item.folderId ? icon('check', 'sm') : ''}</button>
      ${cfg.folders.map((f) => `<button type="button" class="set-row" data-dest="${esc(f.id)}">${icon('folder')}<span class="grow">${esc(f.name)}</span>${item.folderId === f.id ? icon('check', 'sm') : ''}</button>`).join('')}
    </div>`,
    onMount(sEl, close) {
      sEl.querySelectorAll('[data-dest]').forEach((b) => {
        b.onclick = () => {
          updateCfg(moveAppToFolder(cfg, item.packageName, b.dataset.dest || null));
          close();
        };
      });
    },
  });
}

async function openAddAppSheet(cfg, updateCfg, targetFolderId = null) {
  let all = [];
  if (isNative()) {
    all = await ensureInstalled(true);
  } else {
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
    title: targetFolderId ? 'Adicionar à pasta' : 'Adicionar aplicativo',
    wide: true,
    body: `<input type="search" class="la-search" data-q placeholder="Buscar aplicativo instalado…" autocomplete="off">
      <div class="la-picker" data-list></div>`,
    onMount(sEl, close) {
      const listEl = sEl.querySelector('[data-list]');
      const qEl = sEl.querySelector('[data-q]');
      const draw = () => {
        const q = norm(qEl.value);
        const filtered = all
          .filter((a) => !q || norm(a.label).includes(q) || norm(a.packageName).includes(q))
          .slice(0, 80);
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
      };
      qEl.oninput = draw;
      draw();
      setTimeout(() => qEl.focus(), 120);
    },
  });
}
