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
import { getUsageStats, formatDuration } from '../core/wellbeing.js';
import { loadPagesConfig, savePagesConfig, activePagesList, movePage, togglePageHidden, ALL_PAGES } from '../core/launcher-pages.js';
import { openRestScreen, isRestOpen, setRestWallpaperUrl } from './rest.js';
import { loadRestPrefs, hasRestLockConfigured } from '../core/rest.js';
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
  apps: appsView,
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
  if (!ov || ov.hidden) return false;
  activeOverlay = null;
  ov.hidden = true;
  syncWidgets();
  return true;
}

export const launcherHasOverlay = () => !!activeOverlay;

function syncWidgets() {
  const list = getActivePages();
  const curId = list[activeIndex]?.id;
  const pageEl = pagerEl?.querySelector('[data-page="widgets"]');
  syncWidgetHostBounds(pageEl, curId === 'widgets' && !activeOverlay);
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

/* ---------- Papel de parede compartilhado (Rest Screen + Fundo Embaçado do Launcher) ---------- */
export async function applyLauncherBackground() {
  const gp = storedGlassPrefs();
  applyGlassPrefs(gp);
  const wpEl = document.querySelector('.ln-wallpaper');
  if (app.idb) {
    try {
      const saved = await app.idb.get('meta', 'rest_wallpaper');
      customWpUrl = typeof saved === 'string' ? saved : '';
      setRestWallpaperUrl(customWpUrl);
    } catch { /* ignora */ }
  }
  if (wpEl) {
    wpEl.style.backgroundImage = customWpUrl ? `url('${customWpUrl}')` : '';
  }
  if (isNative()) {
    call('LidaLauncher', 'setWallpaperMode', {
      showSystemWallpaper: gp.bgMode === 'system',
      blurRadius: Math.round((gp.blurPx || 22) * 1.5),
    }).catch(() => {});
  }
}

export async function saveCustomWallpaper(dataUrl) {
  if (app.idb) {
    if (dataUrl) await app.idb.put('meta', dataUrl, 'rest_wallpaper');
    else await app.idb.del('meta', 'rest_wallpaper');
  }
  await applyLauncherBackground();
}

/* ---------- Dados ambientais ---------- */
async function refreshAmbientData() {
  const jobs = [fetchWeather().then((w) => { if (w) weatherData = w; }).catch(() => {})];
  if (isNative()) {
    jobs.push(call('LidaCalendar', 'getEvents', { days: 14 }).then((r) => { if (Array.isArray(r?.events)) nativeEvents = r.events; }).catch(() => {}));
    jobs.push(getUsageStats({ days: 1 }).then((st) => { screenTimeMs = st?.totalMs || 0; }).catch(() => {}));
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
      <div class="ln-overlay" id="ln-overlay" hidden>
        <header class="ln-ov-head">
          <button type="button" class="icon-btn" data-ov-back aria-label="Voltar">${icon('back')}</button>
          <h2 class="grow" data-ov-title></h2>
        </header>
        <div class="ln-ov-body" data-ov-body></div>
      </div>
    </div>`;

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
    window.addEventListener('lida:achievement', (e) => showAchievement(e.detail || {}));
    window.addEventListener('lida:home', () => launcherGoTo(getHomeIndex()));
    window.addEventListener('lida:rest-changed', syncWidgets);
    window.addEventListener('lida:system-screen-on', () => {
      const rp = loadRestPrefs();
      if (rp.lockOnScreenWake && hasRestLockConfigured(rp)) openRestScreen({ startLocked: true });
    });
    window.addEventListener('resize', () => {
      if (!pagerEl) return;
      pagerEl.scrollLeft = activeIndex * (pagerEl.clientWidth || window.innerWidth);
      syncWidgets();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        paintHome();
        scheduleMinuteTick();
        refreshAmbientData();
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

/* ---------- Tela Início (SEM relógio · Lidinho · Ofensiva · Timeline navegável · Voz + NLP) ---------- */
function paintHome() {
  const el = document.querySelector('[data-inner="hoje"]');
  if (!el) return;
  const S = P();
  const todayIso = today();
  if (!selectedDay) selectedDay = todayIso;
  const isToday = selectedDay === todayIso;
  const d = now();
  const B = buckets(S, selectedDay);
  const BToday = buckets(S, todayIso);
  const totalToday = BToday.today.length + BToday.doneToday.length;
  const doneToday = BToday.doneToday.length;
  const doneFrac = totalToday ? doneToday / totalToday : 0;

  const hs = S.habit.filter((h) => !h.archived && isScheduled(h, todayIso));
  const hd = hs.filter((h) => isDone(S, h, todayIso)).length;
  const water = waterToday(S, todayIso);
  const wGoal = waterGoal(S);
  const stInfo = streakInfo(S);
  const mood = streakMood(stInfo);
  const coach = homeCoachMessage({ done: doneToday, total: totalToday, hour: d.getHours(), name: displayName() });

  const dayTasks = isToday ? BToday.today : S.task.filter((t) => !t.done && !t.failed && !t.archived && t.due === selectedDay);
  const scheduled = dayTasks.filter((t) => !!t.time).sort((a, b) => a.time.localeCompare(b.time));
  const unscheduled = dayTasks.filter((t) => !t.time);
  const nowHHMM = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const calEvents = nativeEvents.filter((e) => e.date === selectedDay);
  const screenSec = Math.floor(screenTimeMs / 1000);

  // Tira navegável de 7 dias ao redor de selectedDay
  const stripStart = addDays(todayIso, -1);
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const iso = addDays(stripStart, i);
    const hasTasks = S.task.some((t) => !t.done && !t.archived && t.due === iso);
    return { iso, letter: WD_LETTER[weekday(iso)], num: Number(iso.slice(8)), hasTasks, active: iso === selectedDay, isToday: iso === todayIso };
  });

  el.innerHTML = `
    <div class="ln-home">
      <div class="ln-ach" data-ln-ach hidden></div>

      <header class="ln-glass-card ln-coach-hero">
        <div class="ln-coach-top">
          <img class="ln-lidinho" src="${moodSrc(mood)}" alt="Lidinho" width="52" height="52">
          <div class="grow">
            <div class="ln-coach-date">${esc(fmtDayLong(todayIso))}</div>
            <p class="ln-coach-msg">${esc(coach)}</p>
          </div>
          <div class="ln-hero-controls">
            ${streakPill(S)}
            ${totalToday ? ring(doneFrac, { size: 38, stroke: 4, label: `${doneToday}/${totalToday}` }) : ''}
          </div>
        </div>
        <div class="ln-summary-pills">
          <button type="button" class="ln-pill" data-ln-weather>
            ${icon(weatherData?.icon || 'cloudSun', 'sm')}
            <span>${weatherData ? `${weatherData.temp}° · ${esc(weatherData.label)}` : 'Clima'}</span>
          </button>
          <button type="button" class="ln-pill" data-ln-wb>
            ${icon('stopwatch', 'sm')}
            <span>${screenSec >= 60 ? formatDuration(screenSec) : 'Uso hoje'}</span>
          </button>
          ${hs.length ? `<button type="button" class="ln-pill" data-ln-hab>${icon('habit', 'sm')}<span>${hd}/${hs.length}</span></button>` : ''}
          <button type="button" class="ln-pill" data-ln-hab>${icon('water', 'sm')}<span>${fmtMl(water)}/${fmtMl(wGoal)}</span></button>
          <button type="button" class="ln-pill" data-ln-flow>${icon('flow', 'sm')}<span>Flow</span></button>
          <button type="button" class="ln-pill" data-ln-rest aria-label="Tela de descanso">${icon('moon', 'sm')}<span>Descanso</span></button>
          <button type="button" class="ln-pill" data-ln-settings aria-label="Ajustes">${icon('settings', 'sm')}</button>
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
        <div class="ln-sec-head">
          <span>${isToday ? 'Timeline de Hoje' : esc(fmtDayLong(selectedDay))}</span>
          <div style="display:flex;gap:.5rem;align-items:center">
            ${!isToday ? '<button type="button" class="link" data-day-today>Hoje</button>' : ''}
            <small>${scheduled.length ? `${scheduled.length} agendadas` : 'Livre'}</small>
          </div>
        </div>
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

      <form class="ln-nlp-bar" data-nlp-form autocomplete="off">
        <div class="ln-nlp-chips" data-nlp-chips hidden></div>
        <div class="ln-nlp-row">
          <button type="button" class="icon-btn" data-nlp-dict title="Dicionário NLP" aria-label="Dicionário NLP">${icon('book', 'sm')}</button>
          <input type="text" data-nlp-input placeholder="Ex.: Reunião amanhã 14h urgente #Trabalho" aria-label="Adicionar tarefa">
          <button type="button" class="icon-btn ln-mic-btn${listeningVoice ? ' listening' : ''}" data-nlp-mic title="Falar tarefa" aria-label="Falar tarefa">${icon('mic', 'sm')}</button>
          <button type="submit" class="ln-nlp-send" aria-label="Adicionar tarefa">${icon('plus')}</button>
        </div>
      </form>
    </div>`;

  paintAchievementStrip();
  bindTasks(el);
  bindStreak(el);
  el.querySelector('[data-ln-settings]').onclick = () => { location.hash = 'ajustes'; };
  el.querySelector('[data-ln-weather]').onclick = () => openWeatherSheet();
  el.querySelector('[data-ln-wb]').onclick = () => { location.hash = 'ajustes-bemestar'; };
  el.querySelector('[data-ln-flow]').onclick = () => openFlowSetup();
  el.querySelector('[data-ln-rest]').onclick = () => openRestScreen();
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
        const subP = await sp.addListener('speechPartial', (e) => { if (e?.text) { inp.value = e.text; paintChips(); } });
        const subR = await sp.addListener('speechResult', (e) => {
          listeningVoice = false;
          micBtn.classList.remove('listening');
          if (e?.text) { inp.value = e.text; paintChips(); }
          subP.remove(); subR.remove(); subE.remove();
        });
        const subE = await sp.addListener('speechError', (e) => {
          listeningVoice = false;
          micBtn.classList.remove('listening');
          toast(e?.message || 'Erro no reconhecimento de voz', { single: true });
          subP.remove(); subR.remove(); subE.remove();
        });
        const r = await call('LidaSpeech', 'startListening', { lang: 'pt-BR' });
        if (r && r.ok === false) {
          listeningVoice = false;
          micBtn.classList.remove('listening');
          subP.remove(); subR.remove(); subE.remove();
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
    rec.onend = () => { listeningVoice = false; micBtn.classList.remove('listening'); };
    rec.onerror = () => { listeningVoice = false; micBtn.classList.remove('listening'); toast('Não foi possível ouvir.', { single: true }); };
    rec.start();
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const raw = inp.value.trim();
    if (!raw) return;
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
