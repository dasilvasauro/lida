// Tela de Apps minimalista do Lida Launcher:
// - Carregamento instantâneo (cache em localStorage + cache WebP em disco no Android)
// - Pastas com cores personalizadas, blur e pré-visualização animada (roda somente quando visível!)
// - 3 modos: Grade com ícones grandes, Esfera navegável estilo Apple Watch e Lista somente texto
import {
  FOLDER_COLORS,
  loadAppsConfig,
  saveAppsConfig,
  setDisplayMode,
  addPinnedApp,
  removePinnedApp,
  renameAppAlias,
  createFolder,
  renameFolder,
  setFolderColor,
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
import { haptic } from '../ui/haptics.js';

const iconMem = new Map();
let usageMap = new Map();
let installedCache = null;

// Controle leve do ciclo de pré-visualização das pastas (só roda com gaveta aberta + aba visível)
let folderCycleTimer = null;
let folderCycleTick = 0;
let activeAppsRoot = null;
let activeFoldersRef = [];
let drawerVisible = false;
let lifecycleBound = false;
let stopWatchLoop = null;

function stopFolderCycle() {
  if (folderCycleTimer) {
    clearInterval(folderCycleTimer);
    folderCycleTimer = null;
  }
}

function isAppsDrawerActuallyOpen() {
  const dr = document.getElementById('ln-apps-drawer');
  return !!dr && dr.classList.contains('open') && !dr.hidden && document.visibilityState === 'visible';
}

function cycleFolderPreviewOnce() {
  if (!activeAppsRoot || !activeAppsRoot.isConnected || !isAppsDrawerActuallyOpen()) {
    stopFolderCycle();
    return;
  }
  folderCycleTick++;
  for (const f of activeFoldersRef) {
    if (!f.apps || f.apps.length <= 1) continue;
    const grid = activeAppsRoot.querySelector(`[data-folder-grid="${CSS.escape(f.id)}"]`);
    if (!grid) continue;
    const slotCount = Math.min(4, f.apps.length);
    const slotIdx = folderCycleTick % slotCount;
    const slotEl = grid.children[slotIdx];
    if (!slotEl) continue;
    const nextApp = f.apps[(folderCycleTick + slotIdx) % f.apps.length];
    slotEl.classList.add('is-swapping');
    setTimeout(() => {
      if (!slotEl.isConnected) return;
      slotEl.innerHTML = appIconHtml(nextApp, 'sm');
      slotEl.classList.remove('is-swapping');
    }, 180);
  }
}

function startFolderCycle() {
  stopFolderCycle();
  if (!activeAppsRoot || !activeAppsRoot.isConnected || !isAppsDrawerActuallyOpen()) return;
  if (!activeFoldersRef.some((f) => f.apps && f.apps.length > 1)) return;
  folderCycleTimer = setInterval(cycleFolderPreviewOnce, 2800);
}

function ensureLifecycleListeners() {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;
  window.addEventListener('lida:apps-drawer-state', (e) => {
    drawerVisible = !!e.detail?.open;
    if (drawerVisible) {
      startFolderCycle();
    } else {
      stopFolderCycle();
      stopWatchLoop?.();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isAppsDrawerActuallyOpen()) {
      startFolderCycle();
    } else {
      stopFolderCycle();
      stopWatchLoop?.();
    }
  });
}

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

function safeColorStyle(hex) {
  return /^#[0-9a-f]{3,8}$/i.test(String(hex || '').trim()) ? ` style="--fld-c:${esc(hex.trim())}"` : '';
}

export const appsView = {
  title: 'Apps',
  sub: () => 'Minimalista',
  async render(el) {
    ensureLifecycleListeners();
    activeAppsRoot = el;
    let cfg = loadAppsConfig();
    const rules = loadWellbeingRules();
    const ruleMap = new Map(rules.filter((r) => r.enabled !== false).map((r) => [r.packageName, r]));

    const paint = () => {
      stopFolderCycle();
      stopWatchLoop?.();
      stopWatchLoop = null;
      const { loose, folders } = groupedApps(cfg);
      activeFoldersRef = folders;
      const mode = cfg.displayMode || 'icons';
      const hasAny = loose.length > 0 || folders.length > 0;
      const modeSub = mode === 'text' ? 'Modo texto minimalista' : mode === 'watch' ? 'Visualização circular navegável' : 'Apenas seus apps essenciais';

      el.innerHTML = `
        <div class="la-head">
          <div class="la-head-txt">
            <h2>Aplicativos</h2>
            <p class="hint">${modeSub}</p>
          </div>
          <div class="la-actions">
            <div class="la-mode-seg" role="group" aria-label="Modo de exibição">
              <button type="button" class="${mode === 'icons' ? 'on' : ''}" data-set-mode="icons" title="Grade" aria-label="Grade" aria-pressed="${mode === 'icons'}">${icon('grid', 'sm')}</button>
              <button type="button" class="${mode === 'watch' ? 'on' : ''}" data-set-mode="watch" title="Circular" aria-label="Visualização circular" aria-pressed="${mode === 'watch'}">${icon('bubbles', 'sm')}</button>
              <button type="button" class="${mode === 'text' ? 'on' : ''}" data-set-mode="text" title="Texto" aria-label="Somente texto" aria-pressed="${mode === 'text'}">${icon('az', 'sm')}</button>
            </div>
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
          : mode === 'text'
            ? renderTextMode(loose, folders, ruleMap)
            : mode === 'watch'
              ? renderWatchMode(cfg)
              : renderIconMode(loose, folders, ruleMap)
        }
        <div class="la-foot">
          <button type="button" class="btn ghost small" data-open-wellbeing>${icon('shieldLock')}<span>Limites e uso</span></button>
        </div>`;

      bindApps(el, cfg, ruleMap, (next) => {
        cfg = saveAppsConfig(next);
        paint();
      });

      if (mode === 'watch' && hasAny) {
        bindWatchStage(el, cfg, (next) => {
          cfg = saveAppsConfig(next);
          paint();
        });
      } else if (mode === 'icons' && folders.some((f) => f.apps.length > 1)) {
        startFolderCycle();
      }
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
      const mini = f.apps
        .slice(0, 4)
        .map((a, i) => `<span class="la-fslot" style="--s:${i}">${appIconHtml(a, 'sm')}</span>`)
        .join('');
      return `<button type="button" class="la-folder-card${f.color ? ' has-color' : ''}"${safeColorStyle(f.color)} data-folder="${esc(f.id)}">
        <div class="la-folder-grid" data-folder-grid="${esc(f.id)}">${mini || `<span class="la-folder-empty">${icon('folder', 'sm')}</span>`}</div>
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
      (f) => `<button type="button" class="la-text-row la-text-folder${f.color ? ' has-color' : ''}"${safeColorStyle(f.color)} data-folder="${esc(f.id)}">
        <span class="la-text-name">${f.color ? '<i class="la-color-dot" aria-hidden="true"></i>' : ''}${esc(f.name)}</span>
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

/* ---------- Visualização circular navegável estilo Apple Watch (hexagonal fisheye) ---------- */
function hexSpiralCoords(count) {
  const coords = [{ q: 0, r: 0 }];
  if (count <= 1) return coords;
  const dirs = [
    [1, 0], [0, 1], [-1, 1],
    [-1, 0], [0, -1], [1, -1],
  ];
  let ring = 1;
  while (coords.length < count) {
    let q = dirs[4][0] * ring;
    let r = dirs[4][1] * ring;
    for (let side = 0; side < 6 && coords.length < count; side++) {
      for (let step = 0; step < ring && coords.length < count; step++) {
        coords.push({ q, r });
        q += dirs[side][0];
        r += dirs[side][1];
      }
    }
    ring++;
  }
  return coords;
}

function renderWatchMode(cfg) {
  const folderColors = new Map((cfg.folders || []).map((f) => [f.id, f.color || '']));
  const apps = [...(cfg.pinned || [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || displayAppName(a).localeCompare(displayAppName(b), 'pt-BR'),
  );
  if (!apps.length) return '<p class="hint" style="text-align:center;padding:2rem 0">Nenhum aplicativo adicionado.</p>';
  return `<div class="la-watch-stage" data-watch-stage aria-label="Apps em grade circular">
    <div class="la-watch-field" data-watch-field>
      ${apps
        .map((a) => {
          const fc = a.folderId ? folderColors.get(a.folderId) || '' : '';
          return `<button type="button" class="la-watch-node${fc ? ' has-ring' : ''}"${safeColorStyle(fc)} data-wpkg="${esc(a.packageName)}" aria-label="${esc(displayAppName(a))}">
            ${appIconHtml(a, 'lg')}
          </button>`;
        })
        .join('')}
    </div>
    <button type="button" class="la-watch-recenter" data-watch-recenter hidden aria-label="Centralizar">${icon('target', 'sm')}</button>
    <p class="la-watch-hint">Arraste para navegar · segure para opções</p>
  </div>`;
}

function bindWatchStage(el, cfg, updateCfg) {
  const stage = el.querySelector('[data-watch-stage]');
  const recenterBtn = el.querySelector('[data-watch-recenter]');
  if (!stage) return;
  const nodes = [...stage.querySelectorAll('[data-wpkg]')];
  if (!nodes.length) return;

  const SPACING = 78;
  const SQRT3 = Math.sqrt(3);
  const coords = hexSpiralCoords(nodes.length).map(({ q, r }) => ({
    x: SPACING * (q + r * 0.5),
    y: SPACING * (r * SQRT3 * 0.5),
  }));

  const maxDist = coords.reduce((m, c) => Math.max(m, Math.hypot(c.x, c.y)), 0);
  const MAX_PAN = Math.max(60, maxDist * 0.92);

  let panX = 0;
  let panY = 0;
  let vx = 0;
  let vy = 0;
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let lastT = 0;
  let rafId = 0;
  let lpTimer = 0;
  let activeNode = null;
  let longPressed = false;
  let destroyed = false;

  const layout = () => {
    const w = stage.clientWidth || 320;
    const h = stage.clientHeight || 420;
    const cx = w * 0.5;
    const cy = h * 0.48;
    const radius = Math.max(120, Math.min(w, h) * 0.54);

    for (let i = 0; i < nodes.length; i++) {
      const rx = coords[i].x + panX;
      const ry = coords[i].y + panY;
      const dist = Math.hypot(rx, ry);
      const t = Math.min(1.25, dist / radius);
      // Curva estilo watchOS: centro maior (1.16×), bordas encolhendo suavemente com leve curvatura esférica
      const scale = Math.max(0.34, 1.16 - Math.pow(t, 1.55) * 0.72);
      const bend = dist > 1 ? 1 - Math.min(0.16, t * t * 0.14) : 1;
      const fx = cx + rx * bend;
      const fy = cy + ry * bend;
      const op = Math.max(0.28, Math.min(1, 1.15 - t * 0.65));
      const node = nodes[i];
      node.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      node.style.opacity = op.toFixed(2);
      node.style.zIndex = String(Math.round(scale * 100));
    }

    if (recenterBtn) {
      recenterBtn.hidden = Math.hypot(panX, panY) < 42;
    }
  };

  const clampPan = () => {
    const d = Math.hypot(panX, panY);
    if (d > MAX_PAN) {
      const k = MAX_PAN / d;
      panX *= k;
      panY *= k;
    }
  };

  const stopAnim = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    vx = 0;
    vy = 0;
  };
  stopWatchLoop = stopAnim;

  const stepInertia = () => {
    if (destroyed || !stage.isConnected) {
      stopAnim();
      return;
    }
    if (dragging) {
      rafId = 0;
      return;
    }
    panX += vx;
    panY += vy;
    vx *= 0.89;
    vy *= 0.89;
    const d = Math.hypot(panX, panY);
    if (d > MAX_PAN) {
      const pull = (MAX_PAN / d);
      panX += (panX * pull - panX) * 0.25;
      panY += (panY * pull - panY) * 0.25;
      vx *= 0.5;
      vy *= 0.5;
    }
    layout();
    if (Math.hypot(vx, vy) > 0.25) {
      rafId = requestAnimationFrame(stepInertia);
    } else {
      rafId = 0;
      clampPan();
      layout();
    }
  };

  // Impede que o gesto de arrastar para baixo dentro da esfera feche a gaveta de apps
  stage.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  stage.addEventListener('touchmove', (e) => {
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  stage.addEventListener('touchend', (e) => e.stopPropagation(), { passive: true });

  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-watch-recenter]')) return;
    stopAnim();
    dragging = true;
    moved = false;
    longPressed = false;
    startX = lastX = e.clientX;
    startY = lastY = e.clientY;
    lastT = performance.now();
    activeNode = e.target.closest('[data-wpkg]');
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignora */ }
    clearTimeout(lpTimer);
    if (activeNode) {
      const pkg = activeNode.dataset.wpkg;
      const item = cfg.pinned.find((a) => a.packageName === pkg);
      lpTimer = setTimeout(() => {
        if (dragging && !moved && item) {
          longPressed = true;
          dragging = false;
          haptic('tap');
          openAppOptionsSheet(cfg, item, updateCfg);
        }
      }, 480);
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const nowT = performance.now();
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 8) {
      moved = true;
      clearTimeout(lpTimer);
    }
    const dt = Math.max(8, nowT - lastT);
    vx = (dx / dt) * 16;
    vy = (dy / dt) * 16;
    panX += dx;
    panY += dy;
    lastX = e.clientX;
    lastY = e.clientY;
    lastT = nowT;
    layout();
  });

  const endPointer = () => {
    clearTimeout(lpTimer);
    if (!dragging) return;
    dragging = false;
    if (!moved && !longPressed && activeNode) {
      const pkg = activeNode.dataset.wpkg;
      const item = cfg.pinned.find((a) => a.packageName === pkg);
      if (item) tryLaunch(pkg, displayAppName(item), activeNode);
    } else if (Math.hypot(vx, vy) > 0.6) {
      rafId = requestAnimationFrame(stepInertia);
    } else {
      clampPan();
      layout();
    }
    activeNode = null;
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  recenterBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    stopAnim();
    haptic('tick');
    const animateCenter = () => {
      if (destroyed || !stage.isConnected) return;
      panX *= 0.78;
      panY *= 0.78;
      layout();
      if (Math.hypot(panX, panY) > 1.2) rafId = requestAnimationFrame(animateCenter);
      else { panX = 0; panY = 0; layout(); rafId = 0; }
    };
    rafId = requestAnimationFrame(animateCenter);
  });

  requestAnimationFrame(layout);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
    if (!stage.isConnected) { destroyed = true; ro.disconnect(); return; }
    layout();
  }) : null;
  ro?.observe(stage);
}

function bindApps(el, cfg, ruleMap, updateCfg) {
  el.querySelectorAll('[data-set-mode]').forEach((b) => {
    b.onclick = () => {
      const nextMode = b.dataset.setMode;
      if (nextMode !== cfg.displayMode) {
        haptic('tap');
        updateCfg(setDisplayMode(cfg, nextMode));
      }
    };
  });
  el.querySelector('[data-add-folder]')?.addEventListener('click', () => openCreateFolderSheet(cfg, updateCfg));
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

function colorSwatchesHtml(selectedHex) {
  return `<div class="la-color-swatches" data-swatches>
    ${FOLDER_COLORS.map((c) => `<button type="button" class="la-swatch${(selectedHex || '') === c.hex ? ' on' : ''}${c.hex ? '' : ' is-def'}" data-col="${esc(c.hex)}" title="${esc(c.label)}" aria-label="${esc(c.label)}"${c.hex ? ` style="--sw:${esc(c.hex)}"` : ''}></button>`).join('')}
  </div>`;
}

function openCreateFolderSheet(cfg, updateCfg) {
  let chosenColor = '#7C8CFF';
  sheet({
    title: 'Nova pasta',
    body: `<form class="form" data-cf>
      <label class="field"><span>Nome da pasta</span><input type="text" name="name" placeholder="Social, Leitura, Trabalho…" required autocomplete="off"></label>
      <div class="field"><span>Cor da pasta</span>${colorSwatchesHtml(chosenColor)}</div>
      <div class="sheet-actions"><span></span><button class="btn primary">Criar pasta</button></div>
    </form>`,
    onMount(sEl, close) {
      sEl.querySelectorAll('[data-col]').forEach((sw) => {
        sw.onclick = () => {
          chosenColor = sw.dataset.col || '';
          sEl.querySelectorAll('[data-col]').forEach((x) => x.classList.toggle('on', x === sw));
          haptic('tick');
        };
      });
      const inp = sEl.querySelector('[name=name]');
      setTimeout(() => inp?.focus(), 80);
      sEl.querySelector('[data-cf]').onsubmit = (e) => {
        e.preventDefault();
        const name = inp.value.trim();
        if (!name) return;
        updateCfg(createFolder(cfg, name, chosenColor));
        close();
      };
    },
  });
}

function openFolderColorSheet(cfg, folder, updateCfg) {
  sheet({
    title: `Cor de "${folder.name}"`,
    body: `<div class="field">${colorSwatchesHtml(folder.color || '')}</div>`,
    onMount(sEl, close) {
      sEl.querySelectorAll('[data-col]').forEach((sw) => {
        sw.onclick = () => {
          haptic('tick');
          updateCfg(setFolderColor(cfg, folder.id, sw.dataset.col || ''));
          close();
        };
      });
    },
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

/* ---------- Pop-up centralizado de Pasta com Cor e Blur ---------- */
function openFolderPopup(cfg, folder, ruleMap, updateCfg) {
  const apps = groupedApps(cfg).folders.find((f) => f.id === folder.id)?.apps || [];
  const wrap = document.createElement('div');
  wrap.className = 'la-folder-popup-wrap';
  wrap.innerHTML = `<div class="la-folder-popup${folder.color ? ' has-color' : ''}"${safeColorStyle(folder.color)} role="dialog" aria-modal="true" aria-label="${esc(folder.name)}">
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
      <button type="button" class="set-row" data-color>${icon('palette')}<span class="grow">Cor da pasta</span></button>
      <button type="button" class="set-row danger-text" data-del>${icon('trash')}<span class="grow">Excluir pasta</span></button>
    </div>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-ren]').onclick = async () => {
        close();
        const name = await promptDialog('Renomear pasta', { value: folder.name });
        if (name) updateCfg(renameFolder(cfg, folder.id, name));
      };
      sEl.querySelector('[data-color]').onclick = () => {
        close();
        openFolderColorSheet(cfg, folder, updateCfg);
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
