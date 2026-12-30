// Casca e Tela Início do Lida Launcher (base v3 completa: Lidinho, Ofensivas, Conquistas, Loja, Hub, Prêmio do Dia, Alarmes v3).
import { P, displayName, app, personal } from '../state.js';
import { buckets, addTask, updateTask } from '../core/tasks.js';
import { waterToday, waterGoal, isScheduled, isDone } from '../core/habits.js';
import { checkinState, claimCheckin, CHECKIN } from '../core/game.js';
import { streakInfo, streakMood } from '../core/streak.js';
import { claimAchievement } from '../core/achievements.js';
import { today, now } from '../lib/clock.js';
import { esc, fmtDayLong, fmtTime, pad, fmtMl, plural, addDays, WD_LETTER, weekday } from '../lib/util.js';
import { icon, sheet, toast, ring } from '../ui/ui.js';
import { applyGlassPrefs, storedGlassPrefs, saveGlassPrefs, WALLPAPER_PRESETS } from '../ui/theme.js';
import { moodSrc, streakPill, bindStreak } from './streak.js';
import { parseNatural, loadDictionary, saveDictionary, learnFromTask, rejectSuggestion, setAlias, removeAlias, listLearnedRules, describeAliasRule } from '../core/nlp.js';
import { getCachedWeather, fetchWeather, getWeatherPrefs, setWeatherPrefs, searchCity } from '../core/weather.js';
import { getUsageStats, formatDuration, syncTimeControlNative, syncWellbeingNative } from '../core/wellbeing.js';
import { pomoState, taskTimer } from './focus.js';
import { loadPomo, loadTimers, loadStopwatch } from '../core/toolkit.js';
import { loadPagesConfig, savePagesConfig, activePagesList, movePage, togglePageHidden, ALL_PAGES } from '../core/launcher-pages.js';
import { openRestScreen, isRestOpen, setRestWallpaperUrl } from './rest.js';
import { loadRestPrefs, hasRestLockConfigured, syncRestNativeConfig } from '../core/rest.js';
import { needsOnboarding, openOnboarding } from './onboarding.js';
import { call, isNative, plugin } from '../native.js';
import { taskList, bindTasks, onLongPress } from './tasks.js';
import { celebrate } from './celebrate.js';
import { play } from '../core/sound.js';
import { haptic } from '../ui/haptics.js';
import { planView } from './today.js';
import { habitsView } from './habits.js';
import { shopView } from './shop.js';
import { hubView } from './hub.js';
import { meView } from './me.js';
import { appsView } from './apps.js';
import { toolkitView } from './toolkit.js';
import { widgetsView, syncWidgetHostBounds } from './widgets.js';
import { wellbeingView } from './wellbeing.js';
import { settingsView } from './settings.js';
import { openFlowSetup } from './flow.js';

const getPageViews = () => ({
  widgets: widgetsView,
  hoje: null,
  toolkit: toolkitView,
  planejar: planView,
  habitos: habitsView,
  loja: shopView,
  hub: hubView,
  eu: meView,
});

const getOverlayViews = () => ({
  ajustes: settingsView,
  'bem-estar': wellbeingView,
});

let pagesCfg = loadPagesConfig();
let activeIndex = 0;
let activeOverlay = null;
let appsDrawerOpen = false;
let pagerEl = null;
let minuteTimeout = null;
let globalBound = false;
let moBound = false;
let nativeEvents = [];
let weatherData = null;
let screenTimeMs = 0;
let selectedDay = null;
let achievementBanner = null;
let achievementTimer = null;
let nlpDict = loadDictionary();
let listeningVoice = false;
let customWpUrl = '';
let blurredWpUrl = '';

export function homeCoachMessage({ done, total, hour, name }) {
  const who = name ? `, ${name}` : '';
  if (total === 0) {
    return hour < 12 ? `Dia em branco${who}. Defina 1 prioridade para ganhar tração.` : 'Dia livre. Que tal revisar seus projetos ou descansar com intenção?';
  }
  const frac = done / total;
  if (done >= total) return `Tudo concluído hoje${who}. Respire fundo e aproveite sua tranquilidade.`;
  if (done === 0) {
    if (hour >= 18) return `Ainda dá tempo de salvar o dia${who}. Escolha uma tarefa pequena e comece agora.`;
    return `Foco total${who}. Dê o primeiro passo e o ritmo vem junto.`;
  }
  if (frac >= 0.7) return `Excelente fluxo${who}. Você já fez o mais pesado — siga com leveza.`;
  if (frac >= 0.4) return `Bom andamento${who}. Mantenha a constância sem pressa.`;
  return `Você já quebrou a inércia${who}. Próxima tarefa com foco total.`;
}

function getActivePages() {
  return activePagesList(pagesCfg);
}

function getHomeIndex() {
  const list = getActivePages();
  const idx = list.findIndex((p) => p.id === pagesCfg.homeId);
  return idx >= 0 ? idx : Math.max(0, list.findIndex((p) => p.id === 'hoje'));
}

export const HOME_INDEX = 2; // compat fallback

export function launcherGoTo(target) {
  if (!pagerEl) return;
  const list = getActivePages();
  const idx = typeof target === 'number' ? target : list.findIndex((p) => p.id === target);
  if (idx < 0 || idx >= list.length) return;
  closeOverlay();
  activeIndex = idx;
  const w = pagerEl.clientWidth || window.innerWidth;
  pagerEl.scrollTo({ left: idx * w, behavior: 'smooth' });
  updateDots();
  syncWidgets();
}

export function launcherOpenOverlay(routeId, cat = '') {
  const v = getOverlayViews()[routeId];
  if (!v) return false;
  if (routeId === 'ajustes') settingsView.cat = cat || '';
  activeOverlay = routeId;
  const ov = document.getElementById('ln-overlay');
  if (!ov) return false;
  ov.hidden = false;
  ov.querySelector('[data-ov-title]').textContent = v.title || '';
  const body = ov.querySelector('[data-ov-body]');
  const res = v.render(body);
  if (res && typeof res.catch === 'function') res.catch((e) => console.warn('[launcher]', routeId, e));
  syncWidgets();
  return true;
}

export function closeOverlay() {
  const ov = document.getElementById('ln-overlay');
  activeOverlay = null;
  if (settingsView?.cat) settingsView.cat = '';
  if (location.hash.startsWith('#ajustes') || location.hash === '#bem-estar') {
    history.replaceState(null, '', '#hoje');
  }
  if (!ov || ov.hidden) return false;
  ov.hidden = true;
  syncWidgets();
  return true;
}

export const launcherHasOverlay = () => !!activeOverlay;
export const launcherHasAppsDrawer = () => appsDrawerOpen;

export function launcherOpenAppsDrawer() {
  const dr = document.getElementById('ln-apps-drawer');
  const bd = document.getElementById('ln-apps-backdrop');
  if (!dr) return false;
  closeOverlay();
  appsDrawerOpen = true;
  dr.hidden = false;
  if (bd) bd.hidden = false;
  const body = dr.querySelector('[data-apps-body]');
  if (body && !body.dataset.rendered) {
    body.dataset.rendered = '1';
    safeRender(appsView, body, 'apps-drawer');
  }
  requestAnimationFrame(() => {
    dr.classList.add('open');
    bd?.classList.add('open');
  });
  window.dispatchEvent(new CustomEvent('lida:apps-drawer-state', { detail: { open: true } }));
  syncWidgets();
  return true;
}

export function launcherCloseAppsDrawer() {
  const dr = document.getElementById('ln-apps-drawer');
  const bd = document.getElementById('ln-apps-backdrop');
  if (!dr || !appsDrawerOpen) return false;
  appsDrawerOpen = false;
  dr.classList.remove('open');
  bd?.classList.remove('open');
  dr.style.transform = '';
  window.dispatchEvent(new CustomEvent('lida:apps-drawer-state', { detail: { open: false } }));
  setTimeout(() => {
    if (!appsDrawerOpen) {
      if (dr) dr.hidden = true;
      if (bd) bd.hidden = true;
    }
  }, 260);
  syncWidgets();
  return true;
}

function syncWidgets() {
  const list = getActivePages();
  const curId = list[activeIndex]?.id;
  const pageEl = pagerEl?.querySelector('[data-page="widgets"]');
  syncWidgetHostBounds(pageEl, curId === 'widgets' && !activeOverlay && !appsDrawerOpen);
}

/* ---------- Pílula discreta de Conquistas / Nível / Ofensiva ---------- */
function showAchievement(detail) {
  achievementBanner = detail;
  paintAchievementStrip();
  clearTimeout(achievementTimer);
  achievementTimer = setTimeout(() => {
    achievementBanner = null;
    paintAchievementStrip();
  }, 5500);
}

function paintAchievementStrip() {
  const el = document.querySelector('[data-ln-ach]');
  if (!el) return;
  if (!achievementBanner) { el.hidden = true; return; }
  el.hidden = false;
  el.dataset.kind = achievementBanner.kind || 'ach';
  const ic = achievementBanner.kind === 'streak' ? 'flame' : achievementBanner.kind === 'levelup' ? 'crown' : 'trophy';
  el.innerHTML = `${icon(ic, 'sm')}
    <span class="grow"><b>${esc(achievementBanner.title || '')}</b>${achievementBanner.sub ? ` <small>${esc(achievementBanner.sub)}</small>` : ''}</span>
    ${achievementBanner.action ? `<button type="button" class="ln-ach-btn" data-ach-act>${esc(achievementBanner.action)}</button>` : ''}`;
  el.querySelector('[data-ach-act]')?.addEventListener('click', async () => {
    const a = achievementBanner;
    achievementBanner = null;
    paintAchievementStrip();
    if (a?.achId) {
      await claimAchievement(a.achId);
      play('coin');
      toast('Conquista resgatada!', { single: true });
    } else {
      launcherGoTo('eu');
    }
  });
}

/* ---------- Atualização exata minuto a minuto ---------- */
function scheduleMinuteTick() {
  clearTimeout(minuteTimeout);
  const d = new Date();
  const delay = Math.max(1000, 60000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + 50);
  minuteTimeout = setTimeout(() => {
    if (document.visibilityState === 'visible') paintHome();
    scheduleMinuteTick();
  }, delay);
}

/* ---------- Pré-desfoque rápido em Canvas (1 única vez, 60 FPS no Galaxy S10e!) ---------- */
function boxBlurPass(src, dst, w, h, r, horizontal) {
  const div = r * 2 + 1;
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let rs = 0; let gs = 0; let bs = 0;
      for (let i = -r; i <= r; i++) {
        const idx = (row + Math.max(0, Math.min(w - 1, i))) * 4;
        rs += src[idx]; gs += src[idx + 1]; bs += src[idx + 2];
      }
      for (let x = 0; x < w; x++) {
        const o = (row + x) * 4;
        dst[o] = rs / div; dst[o + 1] = gs / div; dst[o + 2] = bs / div; dst[o + 3] = 255;
        const pOut = (row + Math.max(0, x - r)) * 4;
        const pIn = (row + Math.min(w - 1, x + r + 1)) * 4;
        rs += src[pIn] - src[pOut];
        gs += src[pIn + 1] - src[pOut + 1];
        bs += src[pIn + 2] - src[pOut + 2];
      }
    }
  } else {
    for (let x = 0; x < w; x++) {
      let rs = 0; let gs = 0; let bs = 0;
      for (let i = -r; i <= r; i++) {
        const idx = (Math.max(0, Math.min(h - 1, i)) * w + x) * 4;
        rs += src[idx]; gs += src[idx + 1]; bs += src[idx + 2];
      }
      for (let y = 0; y < h; y++) {
        const o = (y * w + x) * 4;
        dst[o] = rs / div; dst[o + 1] = gs / div; dst[o + 2] = bs / div; dst[o + 3] = 255;
        const pOut = (Math.max(0, y - r) * w + x) * 4;
        const pIn = (Math.min(h - 1, y + r + 1) * w + x) * 4;
        rs += src[pIn] - src[pOut];
        gs += src[pIn + 1] - src[pOut + 1];
        bs += src[pIn + 2] - src[pOut + 2];
      }
    }
  }
}

function preblurImageDataUrl(dataUrl, blurPx = 22) {
  return new Promise((resolve) => {
    if (!dataUrl || typeof Image === 'undefined') return resolve(dataUrl || '');
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 240;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(16, Math.round((img.width || maxSide) * scale));
        const h = Math.max(16, Math.round((img.height || maxSide) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const r = Math.max(2, Math.min(18, Math.round(blurPx * 0.42)));
        const imgData = ctx.getImageData(0, 0, w, h);
        const bufA = new Uint8ClampedArray(imgData.data);
        const bufB = new Uint8ClampedArray(bufA.length);
        for (let pass = 0; pass < 3; pass++) {
          boxBlurPass(bufA, bufB, w, h, r, true);
          boxBlurPass(bufB, bufA, w, h, r, false);
        }
        imgData.data.set(bufA);
        ctx.putImageData(imgData, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/* ---------- Papel de parede compartilhado (original nítida + versão pré-embaçada 60 FPS) ---------- */
export async function applyLauncherBackground() {
  const gp = storedGlassPrefs();
  applyGlassPrefs(gp);
  const wpEl = document.querySelector('.ln-wallpaper');
  const blurPx = Number(gp.blurPx) || 22;
  if (app.idb) {
    try {
      const saved = await app.idb.get('meta', 'rest_wallpaper');
      customWpUrl = typeof saved === 'string' ? saved : '';
      if (customWpUrl) {
        const cachedBlur = await app.idb.get('meta', 'rest_wallpaper_blur');
        const cachedPx = await app.idb.get('meta', 'rest_wallpaper_blur_px');
        if (typeof cachedBlur === 'string' && cachedBlur && Number(cachedPx) === blurPx) {
          blurredWpUrl = cachedBlur;
        } else {
          blurredWpUrl = await preblurImageDataUrl(customWpUrl, blurPx);
          await app.idb.put('meta', blurredWpUrl, 'rest_wallpaper_blur');
          await app.idb.put('meta', blurPx, 'rest_wallpaper_blur_px');
        }
      } else {
        blurredWpUrl = '';
      }
      setRestWallpaperUrl(customWpUrl, blurredWpUrl);
    } catch { /* ignora */ }
  }
  if (wpEl) {
    wpEl.style.backgroundImage = blurredWpUrl ? `url('${blurredWpUrl}')` : '';
  }
  if (isNative()) {
    call('LidaLauncher', 'setWallpaperMode', {
      showSystemWallpaper: gp.bgMode === 'system',
      blurRadius: Math.round(blurPx * 1.4),
    }).catch(() => {});
  }
}

export async function saveCustomWallpaper(dataUrl) {
  if (app.idb) {
    if (dataUrl) {
      const gp = storedGlassPrefs();
      const blurPx = Number(gp.blurPx) || 22;
      const blurred = await preblurImageDataUrl(dataUrl, blurPx);
      await app.idb.put('meta', dataUrl, 'rest_wallpaper');
      await app.idb.put('meta', blurred, 'rest_wallpaper_blur');
      await app.idb.put('meta', blurPx, 'rest_wallpaper_blur_px');
    } else {
      await app.idb.del('meta', 'rest_wallpaper');
      await app.idb.del('meta', 'rest_wallpaper_blur');
      await app.idb.del('meta', 'rest_wallpaper_blur_px');
    }
  }
  await applyLauncherBackground();
}

/* ---------- Sincroniza "Controle de Tempo" (Dynamic Island) ---------- */
function syncIslandState() {
  if (!isNative()) return;
  try {
    const S = P();
    const todayIso = today();
    const scheduledTasks = (S.task || [])
      .filter((t) => !t.done && !t.failed && !t.archived && t.due === todayIso && t.time)
      .slice(0, 30)
      .map((t) => ({ id: t.id, title: t.title, due: t.due, time: t.time }));

    const timers = [];
    const tt = taskTimer();
    if (tt?.taskId && tt.running && tt.endsAt) {
      const tk = S.byId.get(tt.taskId);
      timers.push({ kind: 'focus', label: tk?.title || 'Foco', endsAt: tt.endsAt, totalMs: Math.max(1000, (tt.total || 1800) * 1000) });
    }
    const ps = pomoState();
    if (ps?.running && ps.endsAt) {
      const totalMs = Math.max(1000, (ps.mode === 'focus' ? ps.focusMin : ps.breakMin) * 60000);
      timers.push({ kind: 'pomo', label: ps.mode === 'focus' ? 'Foco' : 'Pausa', endsAt: ps.endsAt, totalMs });
    }
    const tkP = loadPomo();
    if (tkP?.running && tkP.endsAt) {
      const totalMs = Math.max(1000, (tkP.phase === 'work' ? tkP.workMin : tkP.phase === 'long' ? tkP.longMin : tkP.shortMin) * 60000);
      timers.push({ kind: 'pomo', label: tkP.phase === 'work' ? 'Pomodoro' : 'Pausa', endsAt: tkP.endsAt, totalMs });
    }
    for (const tm of loadTimers()) {
      if (tm?.running && tm.endsAt) {
        timers.push({ kind: 'timer', label: tm.label || 'Timer', endsAt: tm.endsAt, totalMs: Math.max(1000, tm.durationMs || 60000) });
      }
    }
    const sw = loadStopwatch();
    if (sw?.running && sw.startedAt != null) {
      timers.push({ kind: 'timer', label: 'Cronômetro', startedAt: sw.startedAt - (sw.elapsedMs || 0) });
    }
    syncTimeControlNative({ timers, scheduledTasks }).catch(() => {});
  } catch { /* ignora */ }
}

/* ---------- Dados ambientais ---------- */
async function refreshAmbientData() {
  const jobs = [fetchWeather().then((w) => { if (w) weatherData = w; }).catch(() => {})];
  if (isNative()) {
    jobs.push(call('LidaCalendar', 'getEvents', { days: 14 }).then((r) => { if (Array.isArray(r?.events)) nativeEvents = r.events; }).catch(() => {}));
    jobs.push(getUsageStats({ days: 1 }).then((st) => { screenTimeMs = st?.totalMs || 0; }).catch(() => {}));
    syncWellbeingNative().catch(() => {});
    syncIslandState();
  }
  await Promise.all(jobs);
  paintHome();
}

/* ---------- Casca principal ---------- */
export function mountLauncherShell() {
  pagesCfg = loadPagesConfig();
  const pages = getActivePages();
  activeIndex = getHomeIndex();
  selectedDay = selectedDay || today();
  weatherData = getCachedWeather();
  document.body.classList.add('is-launcher');

  app.actions.openDictionary = () => openDictionarySheet(P());
  app.actions.openWeather = () => openWeatherSheet();
  app.actions.openPageOrganizer = () => openPageOrganizerSheet();
  app.actions.openRestScreen = () => openRestScreen();
  app.actions.openOnboarding = () => openOnboarding(() => mountLauncherShell());
  app.actions.applyLauncherBackground = () => applyLauncherBackground();
  app.actions.saveCustomWallpaper = (url) => saveCustomWallpaper(url);

  document.getElementById('app').innerHTML = `
    <div class="ln-root">
      <div class="ln-wallpaper" aria-hidden="true"></div>
      <div class="ln-wp-scrim" aria-hidden="true"></div>
      <div class="ln-pager" data-ln-pager>
        ${pages.map((p) => `<section class="ln-page" data-page="${p.id}" aria-label="${esc(p.label)}"><div class="ln-page-inner" data-inner="${p.id}"></div></section>`).join('')}
      </div>
      <footer class="ln-dots-bar" aria-label="Páginas do launcher">
        <div class="ln-dots" data-ln-dots title="Segure para ordenar páginas">
          ${pages.map((p, i) => `<button type="button" class="ln-dot${i === activeIndex ? ' on' : ''}" data-dot="${i}" aria-label="${esc(p.label)}" title="${esc(p.label)}"></button>`).join('')}
        </div>
      </footer>
      <div class="ln-apps-backdrop" id="ln-apps-backdrop" hidden aria-hidden="true"></div>
      <div class="ln-apps-drawer" id="ln-apps-drawer" hidden>
        <div class="ln-ad-head" data-ad-handle>
          <span class="ln-ad-pill" aria-hidden="true"></span>
          <button type="button" class="icon-btn ln-ad-close" data-ad-close aria-label="Fechar">${icon('dn', 'sm')}</button>
        </div>
        <div class="ln-ad-body" data-apps-body></div>
      </div>
      <div class="ln-overlay" id="ln-overlay" hidden>
        <header class="ln-ov-head">
          <button type="button" class="icon-btn" data-ov-back aria-label="Voltar">${icon('back')}</button>
          <h2 class="grow" data-ov-title></h2>
        </header>
        <div class="ln-ov-body" data-ov-body></div>
      </div>
    </div>`;

  bindAppsDrawerGestures();

  applyLauncherBackground();

  pagerEl = document.querySelector('[data-ln-pager]');
  pagerEl.scrollLeft = activeIndex * (pagerEl.clientWidth || window.innerWidth);

  let scrollT = 0;
  pagerEl.addEventListener('scroll', () => {
    clearTimeout(scrollT);
    scrollT = setTimeout(() => {
      const pageW = pagerEl.clientWidth || 1;
      const idx = Math.round(pagerEl.scrollLeft / pageW);
      if (idx !== activeIndex && idx >= 0 && idx < pages.length) {
        activeIndex = idx;
        updateDots();
        syncWidgets();
      }
    }, 60);
  }, { passive: true });

  const dotsEl = document.querySelector('[data-ln-dots]');
  dotsEl.querySelectorAll('[data-dot]').forEach((b) => {
    b.onclick = () => launcherGoTo(Number(b.dataset.dot));
  });
  onLongPress(dotsEl, () => openPageOrganizerSheet());

  document.querySelector('[data-ov-back]').onclick = () => {
    if (activeOverlay === 'ajustes' && settingsView.cat) {
      settingsView.cat = '';
      launcherOpenOverlay('ajustes', '');
      history.replaceState(null, '', '#ajustes');
      return;
    }
    closeOverlay();
    history.replaceState(null, '', '#hoje');
  };

  if (!globalBound) {
    globalBound = true;
    // Delegação global no Launcher: garante que Ajustes nunca trave mesmo com hash repetido
    document.addEventListener('click', (e) => {
      if (!document.body.classList.contains('is-launcher')) return;
      const setBtn = e.target.closest?.('[data-ln-settings]');
      if (setBtn) {
        e.preventDefault();
        history.replaceState(null, '', '#ajustes');
        launcherOpenOverlay('ajustes', '');
        return;
      }
      const a = e.target.closest?.('a[href^="#ajustes"], a[href="#bem-estar"]');
      if (a) {
        const href = a.getAttribute('href') || '';
        e.preventDefault();
        if (href === '#bem-estar') {
          history.replaceState(null, '', '#bem-estar');
          launcherOpenOverlay('bem-estar');
        } else {
          const m = href.match(/^#ajustes(?:-([a-z]+))?$/);
          history.replaceState(null, '', href);
          launcherOpenOverlay('ajustes', m?.[1] || '');
        }
      }
    });
    window.addEventListener('lida:achievement', (e) => showAchievement(e.detail || {}));

    const playLauncherTransition = (cls, ms = 240) => {
      const root = document.querySelector('.ln-root');
      if (!root) return;
      root.classList.remove('anim-home-return', 'anim-rest-zoom', 'anim-app-launch');
      void root.offsetWidth;
      root.classList.add(cls);
      setTimeout(() => root.classList.remove(cls), ms);
    };

    let deferredRefreshT = 0;
    const deferRefresh = (ms = 230) => {
      clearTimeout(deferredRefreshT);
      deferredRefreshT = setTimeout(() => {
        paintHome();
        scheduleMinuteTick();
        refreshAmbientData();
      }, ms);
    };

    let lastPowerEventAt = 0;
    const handleHomeReturn = (fromApp = false) => {
      launcherCloseAppsDrawer();
      closeOverlay();
      launcherGoTo(getHomeIndex());
      if (fromApp) {
        playLauncherTransition('anim-home-return', 220);
        deferRefresh(230);
      }
    };

    window.addEventListener('lida:home', (e) => handleHomeReturn(!!e.detail?.fromApp));
    window.addEventListener('lida:return-from-app', () => {
      launcherCloseAppsDrawer();
      playLauncherTransition('anim-home-return', 220);
      deferRefresh(230);
    });
    window.addEventListener('lida:close-apps', () => launcherCloseAppsDrawer());
    window.addEventListener('lida:rest-changed', syncWidgets);
    window.addEventListener('lida:rest-exit-zoom', () => playLauncherTransition('anim-rest-zoom', 250));
    window.addEventListener('lida:power-rest', () => {
      const nowMs = Date.now();
      if (nowMs - lastPowerEventAt < 450) return;
      lastPowerEventAt = nowMs;
      const rp = loadRestPrefs();
      if (rp.powerRestEnabled) {
        openRestScreen({ startLocked: true, forceLock: true, instant: true });
      }
    });
    window.addEventListener('lida:system-screen-on', () => {
      const rp = loadRestPrefs();
      if (rp.powerRestEnabled && !isRestOpen()) {
        openRestScreen({ startLocked: true, forceLock: true, instant: true });
      }
    });
    window.addEventListener('resize', () => {
      if (!pagerEl) return;
      pagerEl.scrollLeft = activeIndex * (pagerEl.clientWidth || window.innerWidth);
      syncWidgets();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        const root = document.querySelector('.ln-root');
        if (root && (root.classList.contains('anim-home-return') || root.classList.contains('anim-rest-zoom'))) {
          deferRefresh(240);
        } else {
          paintHome();
          scheduleMinuteTick();
          refreshAmbientData();
        }
      }
    });
    let idleTimer = 0;
    const resetIdle = () => {
      clearTimeout(idleTimer);
      const mins = Number(loadRestPrefs().autoEnterMin) || 0;
      if (mins <= 0) return;
      idleTimer = setTimeout(() => {
        if (document.visibilityState === 'visible' && !isRestOpen()) openRestScreen();
      }, mins * 60000);
    };
    ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, resetIdle, { passive: true }));
    document.addEventListener('visibilitychange', resetIdle);
    resetIdle();
  }

  if (!moBound) {
    moBound = true;
    const mo = new MutationObserver(() => syncWidgets());
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  renderAllLauncherPages();
  syncRestNativeConfig();
  refreshAmbientData();
  scheduleMinuteTick();

  if (needsOnboarding()) {
    setTimeout(() => openOnboarding(() => mountLauncherShell()), 550);
  }
}

function updateDots() {
  document.querySelectorAll('[data-dot]').forEach((b, i) => {
    b.classList.toggle('on', i === activeIndex);
    if (i === activeIndex) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

function safeRender(view, target, label) {
  if (!view || !target) return;
  try {
    const res = view.render(target);
    if (res && typeof res.catch === 'function') res.catch((e) => console.warn('[launcher]', label, e));
  } catch (e) {
    console.warn('[launcher]', label, e);
  }
}

export function renderAllLauncherPages() {
  paintHome();
  const views = getPageViews();
  for (const p of getActivePages()) {
    if (p.id === 'hoje') continue;
    safeRender(views[p.id], document.querySelector(`[data-inner="${p.id}"]`), p.id);
  }
  const ov = getOverlayViews();
  if (activeOverlay && ov[activeOverlay]) safeRender(ov[activeOverlay], document.querySelector('[data-ov-body]'), activeOverlay);
}

export function rerenderLauncherDynamic() {
  paintHome();
  syncIslandState();
  const views = getPageViews();
  for (const id of ['planejar', 'habitos', 'loja', 'hub', 'eu']) {
    const target = document.querySelector(`[data-inner="${id}"]`);
    if (target) safeRender(views[id], target, id);
  }
  const ov = getOverlayViews();
  if (activeOverlay && ov[activeOverlay]) safeRender(ov[activeOverlay], document.querySelector('[data-ov-body]'), activeOverlay);
}

/* ---------- Prêmio do Dia (do Lida v3) ---------- */
function compactCheckinCard(S, day) {
  const st = checkinState(S, day);
  if (st.claimed) return '';
  const prize = [st.prize.gold ? `${st.prize.gold} ouro` : '', st.prize.xp ? `${st.prize.xp} XP` : '', st.prize.vouchers ? `${st.prize.vouchers} vch` : ''].filter(Boolean).join(' + ');
  return `<button type="button" class="ln-glass-card ln-checkin" data-ln-claim>
    <span class="ln-ci-ic">${icon('gift')}</span>
    <span class="grow"><b>Prêmio do dia ${st.n}/7</b><small>${esc(prize)}</small></span>
    <span class="btn small primary">Resgatar</span>
  </button>`;
}

/* ---------- Tela Início (Clean · Sem relógio · Gesto elástico Apps/Descanso · Barra fixa sólida) ---------- */
function paintHome() {
  const el = document.querySelector('[data-inner="hoje"]');
  if (!el) return;
  const S = P();
  const todayIso = today();
  if (!selectedDay) selectedDay = todayIso;
  const isToday = selectedDay === todayIso;
  const d = now();
  const BToday = buckets(S, todayIso);
  const totalToday = BToday.today.length + BToday.doneToday.length;
  const doneToday = BToday.doneToday.length;

  const hs = S.habit.filter((h) => !h.archived && isScheduled(h, todayIso));
  const hd = hs.filter((h) => isDone(S, h, todayIso)).length;
  const water = waterToday(S, todayIso);
  const stInfo = streakInfo(S);
  const mood = streakMood(stInfo);
  const coach = homeCoachMessage({ done: doneToday, total: totalToday, hour: d.getHours(), name: displayName() });

  const dayTasks = isToday ? BToday.today : S.task.filter((t) => !t.done && !t.failed && !t.archived && t.due === selectedDay);
  const scheduled = dayTasks.filter((t) => !!t.time).sort((a, b) => a.time.localeCompare(b.time));
  const unscheduled = dayTasks.filter((t) => !t.time);
  const nowHHMM = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const calEvents = nativeEvents.filter((e) => e.date === selectedDay);
  const screenSec = Math.floor(screenTimeMs / 1000);

  // Tira navegável de 7 dias ao redor de hoje
  const stripStart = addDays(todayIso, -1);
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const iso = addDays(stripStart, i);
    const hasTasks = S.task.some((t) => !t.done && !t.archived && t.due === iso);
    return { iso, letter: WD_LETTER[weekday(iso)], num: Number(iso.slice(8)), hasTasks, active: iso === selectedDay, isToday: iso === todayIso };
  });

  const savedScroll = el.querySelector('[data-home-scroll]')?.scrollTop || 0;

  el.innerHTML = `
    <div class="ln-home-shell">
      <div class="ln-pull-ind top" data-pull-top aria-hidden="true">${icon('moon', 'sm')}<span data-pull-top-txt>Puxe para Descanso</span></div>
      <div class="ln-home-scroll" data-home-scroll>
        <div class="ln-home-content" data-home-content>
          <div class="ln-ach" data-ln-ach hidden></div>

          <header class="ln-header-clean">
            <div class="ln-top-clean">
              <div class="ln-top-date">
                <span>${esc(fmtDayLong(todayIso))}</span>
                <button type="button" class="ln-inline-weather" data-ln-weather aria-label="Clima">
                  ${icon(weatherData?.icon || 'cloudSun', 'sm')}
                  <span>${weatherData ? `${weatherData.temp}°` : 'Clima'}</span>
                </button>
              </div>
              <div class="ln-top-acts">
                ${streakPill(S)}
                <button type="button" class="icon-btn" data-ln-rest aria-label="Tela de descanso" title="Tela de descanso">${icon('moon', 'sm')}</button>
                <button type="button" class="icon-btn" data-ln-settings aria-label="Ajustes">${icon('settings', 'sm')}</button>
              </div>
            </div>
            <div class="ln-coach-clean">
              <img class="ln-lidinho-sm" src="${moodSrc(mood)}" alt="Lidinho" width="36" height="36">
              <p class="ln-coach-msg grow">${esc(coach)}</p>
              ${totalToday ? `<span class="ln-prog-badge">${doneToday}/${totalToday}</span>` : ''}
            </div>
            <div class="ln-meta-strip">
              ${hs.length ? `<button type="button" data-ln-hab>${icon('habit', 'sm')}<span>${hd}/${hs.length}</span></button>` : ''}
              <button type="button" data-ln-hab>${icon('water', 'sm')}<span>${fmtMl(water)}</span></button>
              ${screenSec >= 60 ? `<button type="button" data-ln-wb>${icon('stopwatch', 'sm')}<span>${formatDuration(screenSec)}</span></button>` : ''}
              <button type="button" data-ln-flow>${icon('flow', 'sm')}<span>Flow</span></button>
            </div>
          </header>

          ${compactCheckinCard(S, todayIso)}

          <section class="ln-section">
            <div class="ln-tl-nav">
              <button type="button" class="icon-btn" data-day-shift="-1" aria-label="Dia anterior">${icon('left', 'sm')}</button>
              <div class="ln-week-strip">
                ${weekDays.map((wd) => `<button type="button" class="ln-wd${wd.active ? ' on' : ''}${wd.isToday ? ' today' : ''}" data-day-pick="${wd.iso}">
                  <small>${wd.letter}</small><b>${wd.num}</b>${wd.hasTasks ? '<i></i>' : ''}
                </button>`).join('')}
              </div>
              <button type="button" class="icon-btn" data-day-shift="1" aria-label="Próximo dia">${icon('right', 'sm')}</button>
            </div>
            ${!isToday ? `<div class="ln-sec-head">
              <span>${esc(fmtDayLong(selectedDay))}</span>
              <button type="button" class="link" data-day-today>Hoje</button>
            </div>` : ''}
            <div class="ln-timeline">
              ${renderTimeline(scheduled, calEvents, nowHHMM, isToday, S)}
            </div>
          </section>

          ${isToday && BToday.overdue.length
            ? `<section class="ln-section">
                <div class="ln-sec-head"><span class="late">Atrasadas (${BToday.overdue.length})</span><button type="button" class="link" data-ln-resched>Trazer para hoje</button></div>
                ${taskList(BToday.overdue, { S })}
              </section>`
            : ''
          }

          ${unscheduled.length
            ? `<section class="ln-section">
                <div class="ln-sec-head"><span>Sem horário</span><small>${unscheduled.length}</small></div>
                ${taskList(unscheduled, { S })}
              </section>`
            : ''
          }

          ${isToday && BToday.doneToday.length
            ? `<section class="ln-section ln-done-sec">
                <details>
                  <summary class="ln-sec-head"><span>Concluídas hoje (${BToday.doneToday.length})</span></summary>
                  ${taskList(BToday.doneToday, { S })}
                </details>
              </section>`
            : ''
          }

          <button type="button" class="ln-apps-cue" data-open-apps-cue>
            ${icon('up', 'sm')}<span>Deslize para cima para Aplicativos</span>
          </button>
        </div>
      </div>
      <div class="ln-pull-ind bottom" data-pull-bot aria-hidden="true">${icon('apps', 'sm')}<span data-pull-bot-txt>Puxe para Aplicativos</span></div>

      <form class="ln-nlp-dock" data-nlp-form autocomplete="off">
        <div class="ln-nlp-chips" data-nlp-chips hidden></div>
        <div class="ln-nlp-row">
          <button type="button" class="ln-nlp-btn" data-nlp-dict title="Dicionário NLP" aria-label="Dicionário NLP">${icon('book')}</button>
          <input type="text" data-nlp-input placeholder="Nova tarefa… (ex.: Reunião amanhã 14h)" aria-label="Adicionar tarefa">
          <button type="button" class="ln-nlp-btn ln-mic-btn${listeningVoice ? ' listening' : ''}" data-nlp-mic title="Falar tarefa" aria-label="Falar tarefa">${icon('mic')}</button>
          <button type="submit" class="ln-nlp-send" aria-label="Adicionar tarefa">${icon('plus')}</button>
        </div>
      </form>
    </div>`;

  const scrollEl = el.querySelector('[data-home-scroll]');
  if (scrollEl && savedScroll > 0) scrollEl.scrollTop = savedScroll;

  paintAchievementStrip();
  bindTasks(el);
  bindStreak(el);
  bindHomeGestures(el);
  el.querySelector('[data-ln-settings]').onclick = (e) => {
    e.preventDefault();
    history.replaceState(null, '', '#ajustes');
    launcherOpenOverlay('ajustes', '');
  };
  el.querySelector('[data-ln-weather]').onclick = () => openWeatherSheet();
  el.querySelector('[data-ln-wb]')?.addEventListener('click', () => { location.hash = 'ajustes-bemestar'; });
  el.querySelector('[data-ln-flow]').onclick = () => openFlowSetup();
  el.querySelector('[data-ln-rest]').onclick = () => openRestScreen();
  el.querySelector('[data-open-apps-cue]')?.addEventListener('click', () => launcherOpenAppsDrawer());
  el.querySelectorAll('[data-ln-hab]').forEach((b) => { b.onclick = () => launcherGoTo('habitos'); });
  el.querySelector('[data-ln-claim]')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    const r = await claimCheckin();
    if (r) celebrate(`Prêmio do dia ${r.n}`, { xp: r.prize.xp || 0, gold: r.prize.gold }, r);
  });
  el.querySelector('[data-ln-resched]')?.addEventListener('click', async () => {
    for (const t of BToday.overdue) await updateTask(t.id, { due: todayIso });
    toast(`${plural(BToday.overdue.length, 'tarefa trazida', 'tarefas trazidas')} para hoje.`, { single: true });
  });
  el.querySelectorAll('[data-day-shift]').forEach((b) => {
    b.onclick = () => { selectedDay = addDays(selectedDay, Number(b.dataset.dayShift)); paintHome(); };
  });
  el.querySelectorAll('[data-day-pick]').forEach((b) => {
    b.onclick = () => { selectedDay = b.dataset.dayPick; paintHome(); };
  });
  el.querySelector('[data-day-today]')?.addEventListener('click', () => { selectedDay = todayIso; paintHome(); });
  bindNlpBar(el, S, selectedDay);
}

/* ---------- Gestos elásticos simétricos: puxar cima = Descanso, puxar baixo = Apps ---------- */
function bindHomeGestures(el) {
  const scrollEl = el.querySelector('[data-home-scroll]');
  const contentEl = el.querySelector('[data-home-content]');
  const indTop = el.querySelector('[data-pull-top]');
  const indTopTxt = el.querySelector('[data-pull-top-txt]');
  const indBot = el.querySelector('[data-pull-bot]');
  const indBotTxt = el.querySelector('[data-pull-bot-txt]');
  if (!scrollEl || !contentEl) return;

  const THRESHOLD = 66;
  const elasticCurve = (raw) => Math.min(118, Math.pow(Math.max(0, raw), 0.78) * 1.35);

  let tracking = false;
  let startX = 0;
  let startY = 0;
  let mode = ''; // '' | 'down-rest' | 'up-apps'
  let pullVal = 0;
  let crossed = false;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  const resetPull = () => {
    contentEl.style.transition = 'transform .28s cubic-bezier(.22, 1, .36, 1)';
    contentEl.style.transform = '';
    if (indTop) { indTop.classList.remove('show', 'ready'); indTop.style.transform = ''; indTop.style.opacity = ''; }
    if (indBot) { indBot.classList.remove('show', 'ready'); indBot.style.transform = ''; indBot.style.opacity = ''; }
    mode = '';
    pullVal = 0;
    crossed = false;
  };

  scrollEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    tracking = true;
    mode = '';
    pullVal = 0;
    crossed = false;
    contentEl.style.transition = '';
  }, { passive: true });

  scrollEl.addEventListener('touchmove', (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dy = t.clientY - startY;
    const dx = t.clientX - startX;
    if (!mode) {
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 12) { tracking = false; return; }
      const atTop = scrollEl.scrollTop <= 2;
      const atBottom = scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 2;
      if (dy > 10 && atTop) mode = 'down-rest';
      else if (dy < -10 && atBottom) mode = 'up-apps';
      else return;
    }

    const raw = mode === 'down-rest' ? dy : -dy;
    if (raw <= 0) { resetPull(); return; }
    if (e.cancelable) e.preventDefault();
    pullVal = elasticCurve(raw);
    const ratio = Math.min(1, pullVal / THRESHOLD);
    const ready = pullVal >= THRESHOLD;
    if (ready !== crossed) {
      crossed = ready;
      if (ready) haptic('tick');
    }

    if (mode === 'down-rest') {
      contentEl.style.transform = `translate3d(0, ${pullVal}px, 0)`;
      if (indTop) {
        indTop.classList.add('show');
        indTop.classList.toggle('ready', ready);
        indTop.style.opacity = String(Math.min(1, ratio * 1.15));
        indTop.style.transform = `translate3d(-50%, ${Math.round(ratio * 46 - 24)}px, 0) scale(${0.86 + ratio * 0.18})`;
      }
      if (indTopTxt) indTopTxt.textContent = ready ? 'Solte para Descanso' : 'Puxe para Descanso';
    } else if (mode === 'up-apps') {
      contentEl.style.transform = `translate3d(0, ${-pullVal}px, 0)`;
      if (indBot) {
        indBot.classList.add('show');
        indBot.classList.toggle('ready', ready);
        indBot.style.opacity = String(Math.min(1, ratio * 1.15));
        indBot.style.transform = `translate3d(-50%, ${Math.round(-(ratio * 46 - 24))}px, 0) scale(${0.86 + ratio * 0.18})`;
      }
      if (indBotTxt) indBotTxt.textContent = ready ? 'Solte para Aplicativos' : 'Puxe para Aplicativos';
    }
  }, { passive: false });

  const finishPull = () => {
    if (!tracking) return;
    tracking = false;
    const triggeredMode = mode;
    const shouldFire = pullVal >= THRESHOLD;
    resetPull();
    if (shouldFire) {
      haptic('done');
      if (triggeredMode === 'up-apps') launcherOpenAppsDrawer();
      else if (triggeredMode === 'down-rest') openRestScreen();
    }
  };
  scrollEl.addEventListener('touchend', finishPull, { passive: true });
  scrollEl.addEventListener('touchcancel', finishPull, { passive: true });

  // Duplo toque em área vazia da tela inicial -> Tela de Descanso
  scrollEl.addEventListener('click', (e) => {
    if (loadRestPrefs().doubleTapRest === false) return;
    if (e.target.closest('button, a, input, select, textarea, label, summary, .task, .ln-nlp-dock, .ln-checkin')) return;
    const nowMs = Date.now();
    const dx = Math.abs(e.clientX - lastTapX);
    const dy = Math.abs(e.clientY - lastTapY);
    if (nowMs - lastTapAt < 320 && dx < 28 && dy < 28) {
      lastTapAt = 0;
      haptic('tick');
      openRestScreen();
    } else {
      lastTapAt = nowMs;
      lastTapX = e.clientX;
      lastTapY = e.clientY;
    }
  });
}

function bindAppsDrawerGestures() {
  const dr = document.getElementById('ln-apps-drawer');
  if (!dr) return;
  const closeBtn = dr.querySelector('[data-ad-close]');
  const body = dr.querySelector('[data-apps-body]');
  closeBtn?.addEventListener('click', () => launcherCloseAppsDrawer());

  let startY = 0;
  let pulling = false;
  let dy = 0;

  dr.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || !appsDrawerOpen) return;
    if (body && body.scrollTop > 2 && !e.target.closest('[data-ad-handle]')) return;
    startY = e.touches[0].clientY;
    pulling = true;
    dy = 0;
    dr.style.transition = '';
  }, { passive: true });

  dr.addEventListener('touchmove', (e) => {
    if (!pulling || e.touches.length !== 1) return;
    const delta = e.touches[0].clientY - startY;
    if (delta <= 0) { dr.style.transform = ''; dy = 0; return; }
    if (body && body.scrollTop > 2 && !e.target.closest('[data-ad-handle]')) { pulling = false; return; }
    if (e.cancelable) e.preventDefault();
    dy = delta;
    dr.style.transform = `translate3d(0, ${Math.min(delta, window.innerHeight)}px, 0)`;
  }, { passive: false });

  const endDrag = () => {
    if (!pulling) return;
    pulling = false;
    dr.style.transition = 'transform .26s cubic-bezier(.22, 1, .36, 1)';
    if (dy > 90) {
      haptic('tick');
      launcherCloseAppsDrawer();
    } else {
      dr.style.transform = '';
    }
    dy = 0;
  };
  dr.addEventListener('touchend', endDrag, { passive: true });
  dr.addEventListener('touchcancel', endDrag, { passive: true });
}

function renderTimeline(scheduled, calEvents, nowHHMM, isToday, S) {
  const entries = [
    ...scheduled.map((t) => ({ type: 'task', time: t.time, item: t })),
    ...calEvents.filter((e) => !e.allDay && e.startTime).map((e) => ({ type: 'cal', time: e.startTime, item: e })),
  ].sort((a, b) => a.time.localeCompare(b.time));

  const allDayCal = calEvents.filter((e) => e.allDay);
  const rows = allDayCal.map((e) => `<div class="ln-tl-cal-allday">${icon('calendar', 'sm')}<span>${esc(e.title)}</span></div>`);

  if (!entries.length) {
    if (isToday) rows.push(`<div class="ln-now-marker"><span>${nowHHMM}</span><i></i><small>Agora</small></div>`);
    else rows.push('<p class="hint" style="padding:.8rem 0">Nenhum horário marcado neste dia.</p>');
    return rows.join('');
  }

  let nowInserted = !isToday;
  for (const en of entries) {
    if (!nowInserted && en.time >= nowHHMM) {
      rows.push(`<div class="ln-now-marker"><span>${nowHHMM}</span><i></i><small>Agora</small></div>`);
      nowInserted = true;
    }
    if (en.type === 'cal') {
      rows.push(`<div class="ln-tl-row is-cal">
        <div class="ln-tl-time">${esc(en.time)}</div>
        <div class="ln-tl-rail"><i></i></div>
        <div class="ln-tl-cal-card">${icon('calendar', 'sm')}<span>${esc(en.item.title)}</span></div>
      </div>`);
    } else {
      rows.push(`<div class="ln-tl-row">
        <div class="ln-tl-time">${esc(fmtTime(en.time))}</div>
        <div class="ln-tl-rail"><i></i></div>
        <div class="ln-tl-card">${taskList([en.item], { S })}</div>
      </div>`);
    }
  }
  if (!nowInserted) rows.push(`<div class="ln-now-marker"><span>${nowHHMM}</span><i></i><small>Agora</small></div>`);
  return rows.join('');
}

/* ---------- Barra NLP v2 + Voz nativa do celular ---------- */
function bindNlpBar(el, S, day) {
  const form = el.querySelector('[data-nlp-form]');
  const inp = el.querySelector('[data-nlp-input]');
  const chipsEl = el.querySelector('[data-nlp-chips]');
  const micBtn = el.querySelector('[data-nlp-mic]');
  const suppressed = new Set();
  let spokenFlag = false;

  const parseNow = () => {
    const parsed = parseNatural(inp.value, { today: day, nowDate: now(), projects: S.project || [], tags: S.tag || [], dictionary: nlpDict, spoken: spokenFlag });
    if (suppressed.size) parsed.chips = parsed.chips.filter((c) => !suppressed.has(`${c.token}:${c.field}`));
    return parsed;
  };

  const paintChips = () => {
    if (!inp.value.trim()) { chipsEl.hidden = true; return; }
    const res = parseNow();
    if (!res.chips.length) { chipsEl.hidden = true; return; }
    chipsEl.hidden = false;
    chipsEl.innerHTML = res.chips
      .map((c) => `<span class="ln-chip${c.learned ? ' learned' : ''}">${c.learned ? icon('sparkles', 'sm') : ''}${esc(c.label)}${c.learned ? `<button type="button" data-rej="${esc(c.token || '')}" data-field="${esc(c.field || '')}">×</button>` : ''}</span>`)
      .join('');
    chipsEl.querySelectorAll('[data-rej]').forEach((b) => {
      b.onclick = () => { nlpDict = saveDictionary(rejectSuggestion(nlpDict, b.dataset.rej, b.dataset.field)); suppressed.add(`${b.dataset.rej}:${b.dataset.field}`); paintChips(); };
    });
  };

  inp.oninput = () => { spokenFlag = false; paintChips(); };
  el.querySelector('[data-nlp-dict]').onclick = () => openDictionarySheet(S);

  let submitting = false;
  const submitCurrentInput = async () => {
    if (submitting) return;
    const raw = inp.value.trim();
    if (!raw) return;
    submitting = true;
    try {
      const res = parseNow();
      const title = res.title || raw;
      const tagIds = [...(res.tags || [])];
      for (const nt of res.newTags || []) tagIds.push(await personal.save('tag', { name: nt }));
      const fields = {
        title,
        due: res.due || day,
        time: res.time || undefined,
        duration: res.duration || undefined,
        kind: res.kind || 'normal',
        priority: res.priority || 'P4',
        projectId: res.projectId || undefined,
        tags: tagIds.length ? tagIds : undefined,
        recurrence: res.recurrence || undefined,
      };
      const id = await addTask(fields);
      if (id) {
        nlpDict = saveDictionary(learnFromTask(nlpDict, { ...fields, projectName: res.projectName }, { projects: S.project || [], tags: S.tag || [] }));
        inp.value = '';
        spokenFlag = false;
        suppressed.clear();
        chipsEl.hidden = true;
        toast(`Adicionada: ${title}`, { single: true });
      }
    } finally {
      submitting = false;
    }
  };

  micBtn.onclick = async () => {
    if (listeningVoice) {
      listeningVoice = false;
      micBtn.classList.remove('listening');
      if (isNative()) call('LidaSpeech', 'stopListening').catch(() => {});
      return;
    }
    listeningVoice = true;
    spokenFlag = true;
    micBtn.classList.add('listening');
    haptic('start');

    if (isNative()) {
      const sp = plugin('LidaSpeech');
      if (sp) {
        let subP = null; let subR = null; let subE = null; let subEnd = null;
        const cleanup = () => {
          subP?.remove?.(); subR?.remove?.(); subE?.remove?.(); subEnd?.remove?.();
        };
        subP = await sp.addListener('speechPartial', (e) => { if (e?.text) { inp.value = e.text; paintChips(); } });
        subR = await sp.addListener('speechResult', async (e) => {
          listeningVoice = false;
          micBtn.classList.remove('listening');
          cleanup();
          if (e?.text) {
            inp.value = e.text;
            spokenFlag = true;
            paintChips();
            await submitCurrentInput();
          }
        });
        subE = await sp.addListener('speechError', (e) => {
          listeningVoice = false;
          micBtn.classList.remove('listening');
          cleanup();
          toast(e?.message || 'Erro no reconhecimento de voz', { single: true });
        });
        subEnd = await sp.addListener('speechEnd', () => {
          if (listeningVoice) {
            listeningVoice = false;
            micBtn.classList.remove('listening');
          }
        });
        const r = await call('LidaSpeech', 'startListening', { lang: 'pt-BR' });
        if (r && r.ok === false) {
          listeningVoice = false;
          micBtn.classList.remove('listening');
          cleanup();
          toast('Permissão de microfone necessária.', { single: true });
        }
        return;
      }
    }
    // Fallback web (SpeechRecognition)
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      listeningVoice = false;
      micBtn.classList.remove('listening');
      return toast('Reconhecimento de voz disponível no APK Android.', { single: true });
    }
    const rec = new SR();
    rec.lang = 'pt-BR';
    rec.interimResults = true;
    rec.onresult = (ev) => {
      const txt = [...ev.results].map((x) => x[0].transcript).join(' ');
      inp.value = txt;
      paintChips();
    };
    rec.onend = async () => {
      listeningVoice = false;
      micBtn.classList.remove('listening');
      if (spokenFlag && inp.value.trim()) await submitCurrentInput();
    };
    rec.onerror = () => { listeningVoice = false; micBtn.classList.remove('listening'); toast('Não foi possível ouvir.', { single: true }); };
    rec.start();
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    await submitCurrentInput();
  };
}

/* ---------- Ordenar páginas do Launcher ---------- */
export function openPageOrganizerSheet() {
  let cfg = loadPagesConfig();
  const draw = (sEl) => {
    const byId = Object.fromEntries(ALL_PAGES.map((p) => [p.id, p]));
    sEl.querySelector('[data-po-box]').innerHTML = `<div class="set-list">${cfg.order.map((id, i) => {
      const p = byId[id];
      if (!p) return '';
      const hidden = cfg.hidden.includes(id);
      return `<div class="set-row">
        ${icon(p.ic, 'sm')}
        <span class="grow">${esc(p.label)}${p.id === cfg.homeId ? ' <small>· Principal</small>' : ''}</span>
        <button type="button" class="icon-btn" data-pm="${id}" data-dir="-1"${i === 0 ? ' disabled' : ''}>${icon('up', 'sm')}</button>
        <button type="button" class="icon-btn" data-pm="${id}" data-dir="1"${i === cfg.order.length - 1 ? ' disabled' : ''}>${icon('dn', 'sm')}</button>
        ${p.required ? '' : `<label class="toggle"><input type="checkbox" data-ptog="${id}"${hidden ? '' : ' checked'}><i></i></label>`}
      </div>`;
    }).join('')}</div>`;
    sEl.querySelectorAll('[data-pm]').forEach((b) => {
      b.onclick = () => { cfg = savePagesConfig(movePage(cfg, b.dataset.pm, Number(b.dataset.dir))); draw(sEl); };
    });
    sEl.querySelectorAll('[data-ptog]').forEach((inp) => {
      inp.onchange = () => { cfg = savePagesConfig(togglePageHidden(cfg, inp.dataset.ptog)); draw(sEl); };
    });
  };
  sheet({
    title: 'Ordenar páginas',
    body: '<p class="hint" style="margin-bottom:.75rem">Reorganize ou oculte telas do Launcher.</p><div data-po-box></div>',
    onMount: (sEl) => draw(sEl),
    onClose: () => { pagesCfg = loadPagesConfig(); mountLauncherShell(); },
  });
}

export function openDictionarySheet(S = P()) {
  const draw = (sEl) => {
    const aliases = Object.entries(nlpDict.aliases || {});
    const learned = listLearnedRules(nlpDict);
    sEl.querySelector('[data-dict-box]').innerHTML = `
      <form class="form ln-dict-form" data-dform>
        <div class="ln-dict-grid">
          <input name="phrase" placeholder="Palavra (ex.: academia)" required>
          <input name="time" type="time">
          <select name="priority"><option value="">Prioridade…</option><option value="P0">P0</option><option value="P1">P1</option><option value="P2">P2</option><option value="P3">P3</option></select>
          <select name="project"><option value="">Projeto…</option>${(S.project || []).map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}</select>
        </div>
        <button class="btn small primary">Salvar atalho</button>
      </form>
      <h3 class="ln-dict-h">Atalhos personalizados</h3>
      <div class="set-list">${aliases.map(([k, r]) => `<div class="set-row"><span class="grow"><b>${esc(k)}</b><small>${esc(describeAliasRule(r))}</small></span><button type="button" class="icon-btn" data-adel="${esc(k)}">${icon('trash', 'sm')}</button></div>`).join('')}</div>
      <h3 class="ln-dict-h">Aprendido com o uso</h3>
      ${learned.length ? `<div class="set-list">${learned.map((l) => `<div class="set-row"><span class="grow"><b>${esc(l.token)}</b><small>${l.count}× · ${esc(Object.entries(l.suggestions).map(([f, v]) => `${f}: ${v}`).join(', '))}</small></span><button type="button" class="icon-btn" data-ldel="${esc(l.token)}">${icon('x', 'sm')}</button></div>`).join('')}</div>` : '<p class="hint">O Lida aprende associações conforme você cria tarefas.</p>'}`;
    sEl.querySelector('[data-dform]').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target;
      nlpDict = saveDictionary(setAlias(nlpDict, f.phrase.value, { time: f.time.value || undefined, priority: f.priority.value || undefined, projectName: f.project.value || undefined }));
      draw(sEl);
    };
    sEl.querySelectorAll('[data-adel]').forEach((b) => { b.onclick = () => { nlpDict = saveDictionary(removeAlias(nlpDict, b.dataset.adel)); draw(sEl); }; });
    sEl.querySelectorAll('[data-ldel]').forEach((b) => { b.onclick = () => { nlpDict = saveDictionary(rejectSuggestion(nlpDict, b.dataset.ldel)); draw(sEl); }; });
  };
  sheet({ title: 'Dicionário inteligente', wide: true, body: '<div data-dict-box></div>', onMount: (sEl) => draw(sEl) });
}

export function openWeatherSheet() {
  const wp = getWeatherPrefs();
  sheet({
    title: 'Clima',
    body: `<form class="form" data-wf>
      <label class="field"><span>Cidade</span><input name="city" value="${esc(wp.city || '')}" placeholder="Ex.: São Paulo…"></label>
      <div class="ln-city-results" data-cres></div>
      <div class="sheet-actions"><button type="button" class="btn ghost" data-wauto>Usar localização</button><button class="btn primary">Buscar</button></div>
    </form>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-wauto]').onclick = async () => { setWeatherPrefs({ mode: 'auto' }); weatherData = await fetchWeather({ force: true }); paintHome(); close(); };
      sEl.querySelector('[data-wf]').onsubmit = async (e) => {
        e.preventDefault();
        const resEl = sEl.querySelector('[data-cres]');
        const list = await searchCity(e.target.city.value.trim());
        resEl.innerHTML = list.length ? `<div class="set-list">${list.map((c, i) => `<button type="button" class="set-row" data-cp="${i}"><span class="grow">${esc(c.name)}<small>${esc([c.admin, c.country].filter(Boolean).join(', '))}</small></span></button>`).join('')}</div>` : '<p class="hint">Nenhuma cidade encontrada.</p>';
        resEl.querySelectorAll('[data-cp]').forEach((b) => {
          b.onclick = async () => {
            const c = list[Number(b.dataset.cp)];
            setWeatherPrefs({ mode: 'city', city: c.name, lat: c.lat, lon: c.lon });
            weatherData = await fetchWeather({ force: true });
            paintHome();
            close();
          };
        });
      };
    },
  });
}
