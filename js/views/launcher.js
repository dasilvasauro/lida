// Casca e Tela Início do Lida Launcher:
// - Pager horizontal de 7 telas harmonizadas com indicator dots:
//   0: Widgets | 1: Apps | 2: Início (padrão) | 3: Toolkit | 4: Planejar | 5: Hábitos | 6: Eu
// - Tela Início: Resumo (Clima, Tempo de tela, tarefas/hábitos/água),
//   Conquistas discretas (sem pop-up gigante), Compromissos do Calendário,
//   Timeline vertical com tarefas agendadas + linha "Agora", tarefas sem horário,
//   e barra NLP v2 com preview de chips aprendidos + editor do Dicionário pessoal.
import { P, displayName, app, personal } from '../state.js';
import { buckets, addTask, toggleTask, updateTask } from '../core/tasks.js';
import { waterToday, waterGoal, isScheduled, isDone } from '../core/habits.js';
import { today, now } from '../lib/clock.js';
import { esc, fmtDayLong, fmtTime, pad, fmtMl, plural } from '../lib/util.js';
import { icon, sheet, toast, ring } from '../ui/ui.js';
import { parseNatural, loadDictionary, saveDictionary, learnFromTask, rejectSuggestion, setAlias, removeAlias, listLearnedRules, describeAliasRule } from '../core/nlp.js';
import { getCachedWeather, fetchWeather, getWeatherPrefs, setWeatherPrefs, searchCity } from '../core/weather.js';
import { getUsageStats, formatDuration } from '../core/wellbeing.js';
import { eventsOn, fmtEventRange } from '../core/calendar.js';
import { call, isNative } from '../native.js';
import { taskList, bindTasks } from './tasks.js';
import { celebrate } from './celebrate.js';
import { planView } from './today.js';
import { habitsView } from './habits.js';
import { meView } from './me.js';
import { appsView } from './apps.js';
import { toolkitView } from './toolkit.js';
import { widgetsView, syncWidgetHostBounds } from './widgets.js';
import { wellbeingView } from './wellbeing.js';
import { settingsView } from './settings.js';
import { shopView } from './shop.js';

export const HOME_INDEX = 2;

const getPages = () => [
  { id: 'widgets', label: 'Widgets', ic: 'widgets', view: widgetsView },
  { id: 'apps', label: 'Apps', ic: 'apps', view: appsView },
  { id: 'hoje', label: 'Início', ic: 'home', view: null }, // renderHome abaixo
  { id: 'toolkit', label: 'Toolkit', ic: 'toolkit', view: toolkitView },
  { id: 'planejar', label: 'Planejar', ic: 'upcoming', view: planView },
  { id: 'habitos', label: 'Hábitos', ic: 'habit', view: habitsView },
  { id: 'eu', label: 'Eu', ic: 'user', view: meView },
];

const getOverlayViews = () => ({
  ajustes: settingsView,
  loja: shopView,
  'bem-estar': wellbeingView,
});

let activeIndex = HOME_INDEX;
let activeOverlay = null;
let pagerEl = null;
let clockInterval = null;
let nativeEvents = [];
let weatherData = null;
let screenTimeMs = 0;
let achievementBanner = null;
let achievementTimer = null;
let nlpDict = loadDictionary();

export function launcherActiveIndex() {
  return activeIndex;
}

export function launcherGoTo(target) {
  if (!pagerEl) return;
  const pages = getPages();
  const idx = typeof target === 'number' ? target : pages.findIndex((p) => p.id === target);
  if (idx < 0 || idx >= pages.length) return;
  closeOverlay();
  activeIndex = idx;
  const w = pagerEl.clientWidth || window.innerWidth;
  pagerEl.scrollTo({ left: idx * w, behavior: 'smooth' });
  updateDots();
  syncWidgets();
  if (idx === HOME_INDEX) pushLockScreenSummary();
}

export function launcherOpenOverlay(routeId) {
  const v = getOverlayViews()[routeId];
  if (!v) return false;
  activeOverlay = routeId;
  const ov = document.getElementById('ln-overlay');
  if (!ov) return false;
  ov.hidden = false;
  ov.querySelector('[data-ov-title]').textContent = v.title || '';
  const body = ov.querySelector('[data-ov-body]');
  v.render(body);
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

export function launcherHasOverlay() {
  return !!activeOverlay;
}

function syncWidgets() {
  const pageEl = pagerEl?.querySelector('[data-page="widgets"]');
  syncWidgetHostBounds(pageEl, activeIndex === 0 && !activeOverlay);
}

/* ---------- Conquistas discretas (sem pop-up gigante) ---------- */
function showAchievement(detail) {
  achievementBanner = { title: detail.title || 'Conquista', sub: detail.sub || '', kind: detail.kind || 'reward' };
  paintAchievementStrip();
  clearTimeout(achievementTimer);
  achievementTimer = setTimeout(() => {
    achievementBanner = null;
    paintAchievementStrip();
  }, 4200);
}

function paintAchievementStrip() {
  const el = document.querySelector('[data-ln-ach]');
  if (!el) return;
  if (!achievementBanner) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.dataset.kind = achievementBanner.kind;
  el.innerHTML = `${icon(achievementBanner.kind === 'levelup' ? 'crown' : 'sparkles', 'sm')}
    <span class="grow"><b>${esc(achievementBanner.title)}</b>${achievementBanner.sub ? ` <small>${esc(achievementBanner.sub)}</small>` : ''}</span>`;
}

/* ---------- Dados externos leves (clima, calendário nativo, uso) ---------- */
async function refreshAmbientData() {
  const jobs = [];
  jobs.push(fetchWeather().then((w) => {
    if (w) weatherData = w;
  }).catch(() => {}));
  if (isNative()) {
    jobs.push(call('LidaCalendar', 'getEvents', { days: 2 }).then((r) => {
      if (Array.isArray(r?.events)) nativeEvents = r.events;
    }).catch(() => {}));
    jobs.push(getUsageStats({ days: 1 }).then((st) => {
      screenTimeMs = st?.totalMs || 0;
    }).catch(() => {}));
  }
  await Promise.all(jobs);
  paintHome();
  pushLockScreenSummary();
}

function pushLockScreenSummary() {
  if (!isNative()) return;
  const S = P();
  const d = today();
  const B = buckets(S, d);
  const nextTask = B.today.filter((t) => t.time).sort((a, b) => a.time.localeCompare(b.time))[0] || B.today[0];
  call('LidaLockScreen', 'updateSummary', {
    done: B.doneToday.length,
    total: B.today.length + B.doneToday.length,
    nextTask: nextTask ? `${nextTask.time ? `${fmtTime(nextTask.time)} · ` : ''}${nextTask.title}` : '',
    weather: weatherData ? `${weatherData.temp}° · ${weatherData.label}` : '',
  }).catch(() => {});
}

/* ---------- Casca principal ---------- */
export function mountLauncherShell() {
  weatherData = getCachedWeather();
  document.body.classList.add('is-launcher');
  app.actions.openDictionary = () => openDictionarySheet(P());
  app.actions.openWeather = () => openWeatherSheet();
  const pages = getPages();

  document.getElementById('app').innerHTML = `
    <div class="ln-root">
      <div class="ln-pager" data-ln-pager>
        ${pages.map((p) => `<section class="ln-page" data-page="${p.id}" aria-label="${esc(p.label)}"><div class="ln-page-inner" data-inner="${p.id}"></div></section>`).join('')}
      </div>
      <footer class="ln-dots-bar" aria-label="Páginas do launcher">
        <div class="ln-dots" data-ln-dots>
          ${pages.map((p, i) => `<button type="button" class="ln-dot${i === HOME_INDEX ? ' on' : ''}" data-dot="${i}" aria-label="${esc(p.label)}" title="${esc(p.label)}"></button>`).join('')}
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

  pagerEl = document.querySelector('[data-ln-pager]');
  const w = pagerEl.clientWidth || window.innerWidth;
  pagerEl.scrollLeft = HOME_INDEX * w;

  // Scroll listener -> indicator dots + AppWidgetHost visibility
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

  document.querySelectorAll('[data-dot]').forEach((b) => {
    b.onclick = () => launcherGoTo(Number(b.dataset.dot));
  });
  document.querySelector('[data-ov-back]').onclick = () => {
    closeOverlay();
    history.replaceState(null, '', '#hoje');
  };

  window.addEventListener('lida:achievement', (e) => showAchievement(e.detail || {}));
  window.addEventListener('lida:home', () => launcherGoTo(HOME_INDEX));
  window.addEventListener('resize', () => {
    const pageW = pagerEl.clientWidth || window.innerWidth;
    pagerEl.scrollLeft = activeIndex * pageW;
    syncWidgets();
  });

  // Observa abertura de sheets para esconder widgets nativos temporariamente
  const mo = new MutationObserver(() => syncWidgets());
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  renderAllLauncherPages();
  refreshAmbientData();
  clearInterval(clockInterval);
  clockInterval = setInterval(() => {
    const c = document.querySelector('[data-ln-clock]');
    if (c) {
      const d = now();
      c.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }, 15000);
}

function updateDots() {
  document.querySelectorAll('[data-dot]').forEach((b, i) => {
    b.classList.toggle('on', i === activeIndex);
    if (i === activeIndex) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

export function renderAllLauncherPages() {
  paintHome();
  for (const p of getPages()) {
    if (!p.view) continue;
    const target = document.querySelector(`[data-inner="${p.id}"]`);
    if (target) {
      try {
        const res = p.view.render(target);
        if (res && typeof res.catch === 'function') res.catch((e) => console.warn('[launcher]', p.id, e));
      } catch (e) {
        console.warn('[launcher]', p.id, e);
      }
    }
  }
  const ovViews = getOverlayViews();
  if (activeOverlay && ovViews[activeOverlay]) {
    const body = document.querySelector('[data-ov-body]');
    if (body) {
      try {
        const res = ovViews[activeOverlay].render(body);
        if (res && typeof res.catch === 'function') res.catch((e) => console.warn('[launcher]', activeOverlay, e));
      } catch (e) {
        console.warn('[launcher]', activeOverlay, e);
      }
    }
  }
}

export function rerenderLauncherDynamic() {
  paintHome();
  const pages = getPages();
  for (const id of ['planejar', 'habitos', 'eu']) {
    const p = pages.find((x) => x.id === id);
    const target = document.querySelector(`[data-inner="${id}"]`);
    if (p?.view && target) {
      try {
        const res = p.view.render(target);
        if (res && typeof res.catch === 'function') res.catch((e) => console.warn('[launcher]', id, e));
      } catch (e) {
        console.warn('[launcher]', id, e);
      }
    }
  }
  const ovViews = getOverlayViews();
  if (activeOverlay && ovViews[activeOverlay]) {
    const body = document.querySelector('[data-ov-body]');
    if (body) {
      try {
        const res = ovViews[activeOverlay].render(body);
        if (res && typeof res.catch === 'function') res.catch((e) => console.warn('[launcher]', activeOverlay, e));
      } catch (e) {
        console.warn('[launcher]', activeOverlay, e);
      }
    }
  }
}

/* ---------- Tela Início (Home Principal) ---------- */
function paintHome() {
  const el = document.querySelector('[data-inner="hoje"]');
  if (!el) return;
  const S = P();
  const day = today();
  const B = buckets(S, day);
  const d = now();
  const total = B.today.length + B.doneToday.length;
  const doneFrac = total ? B.doneToday.length / total : 0;
  const hs = S.habit.filter((h) => !h.archived && isScheduled(h, day));
  const hd = hs.filter((h) => isDone(S, h, day)).length;
  const water = waterToday(S, day);
  const wGoal = waterGoal(S);
  const name = displayName();

  // Separa tarefas agendadas (com horário) e não agendadas (sem horário)
  const scheduled = B.today.filter((t) => !!t.time).sort((a, b) => a.time.localeCompare(b.time));
  const unscheduled = B.today.filter((t) => !t.time);
  const nowHHMM = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // Combina calendário nativo (Android) + Microsoft Calendar
  const msEv = eventsOn(day).map((e) => ({ title: e.subject, time: e.isAllDay ? 'Dia todo' : fmtEventRange(e), source: 'outlook' }));
  const andEv = nativeEvents
    .filter((e) => e.date === day)
    .map((e) => ({ title: e.title, time: e.allDay ? 'Dia todo' : `${e.startTime || ''}`, source: 'android' }));
  const calEvents = [...andEv, ...msEv].slice(0, 4);

  const screenSec = Math.floor(screenTimeMs / 1000);

  el.innerHTML = `
    <div class="ln-home">
      <div class="ln-ach" data-ln-ach hidden></div>

      <header class="ln-hero">
        <div class="ln-hero-top">
          <div>
            <div class="ln-clock" data-ln-clock>${pad(d.getHours())}:${pad(d.getMinutes())}</div>
            <div class="ln-date">${esc(fmtDayLong(day))}${name ? ` · ${esc(name)}` : ''}</div>
          </div>
          <div class="ln-hero-right">
            ${total ? ring(doneFrac, { size: 42, stroke: 4, label: `${B.doneToday.length}/${total}` }) : ''}
            <button type="button" class="icon-btn" data-ln-settings aria-label="Ajustes">${icon('settings')}</button>
          </div>
        </div>

        <div class="ln-summary-pills">
          <button type="button" class="ln-pill" data-ln-weather>
            ${icon(weatherData?.icon || 'cloudSun', 'sm')}
            <span>${weatherData ? `${weatherData.temp}° · ${esc(weatherData.label)}` : 'Configurar clima'}</span>
          </button>
          <button type="button" class="ln-pill" data-ln-wb>
            ${icon('stopwatch', 'sm')}
            <span>${screenSec >= 60 ? formatDuration(screenSec) : 'Uso hoje'}</span>
          </button>
          ${hs.length ? `<button type="button" class="ln-pill" data-ln-hab>${icon('habit', 'sm')}<span>${hd}/${hs.length}</span></button>` : ''}
          <button type="button" class="ln-pill" data-ln-hab>${icon('water', 'sm')}<span>${fmtMl(water)}/${fmtMl(wGoal)}</span></button>
        </div>
      </header>

      ${calEvents.length
        ? `<section class="ln-section">
            <div class="ln-sec-head"><span>Agenda</span></div>
            <div class="ln-cal-list">${calEvents
              .map((ev) => `<div class="ln-cal-item"><span class="ln-cal-time">${esc(ev.time)}</span><span class="ln-cal-title">${esc(ev.title)}</span></div>`)
              .join('')}</div>
          </section>`
        : ''
      }

      ${B.overdue.length
        ? `<section class="ln-section">
            <div class="ln-sec-head"><span class="late">Atrasadas (${B.overdue.length})</span><button type="button" class="link" data-ln-resched>Trazer para hoje</button></div>
            ${taskList(B.overdue, { S })}
          </section>`
        : ''
      }

      <section class="ln-section">
        <div class="ln-sec-head"><span>Timeline</span><small>${scheduled.length ? `${scheduled.length} agendadas` : 'Livre hoje'}</small></div>
        <div class="ln-timeline">
          ${renderTimeline(scheduled, nowHHMM, S)}
        </div>
      </section>

      ${unscheduled.length
        ? `<section class="ln-section">
            <div class="ln-sec-head"><span>Sem horário</span><small>${unscheduled.length}</small></div>
            ${taskList(unscheduled, { S })}
          </section>`
        : ''
      }

      ${B.doneToday.length
        ? `<section class="ln-section ln-done-sec">
            <details>
              <summary class="ln-sec-head"><span>Concluídas hoje (${B.doneToday.length})</span></summary>
              ${taskList(B.doneToday, { S })}
            </details>
          </section>`
        : ''
      }

      <form class="ln-nlp-bar" data-nlp-form autocomplete="off">
        <div class="ln-nlp-chips" data-nlp-chips hidden></div>
        <div class="ln-nlp-row">
          <button type="button" class="icon-btn" data-nlp-dict title="Dicionário NLP" aria-label="Dicionário NLP">${icon('book', 'sm')}</button>
          <input type="text" data-nlp-input placeholder="Ex.: Pagar luz amanhã às 9h urgente #Casa" aria-label="Adicionar tarefa em linguagem natural">
          <button type="submit" class="ln-nlp-send" aria-label="Adicionar tarefa">${icon('plus')}</button>
        </div>
      </form>
    </div>`;

  paintAchievementStrip();
  bindTasks(el);
  el.querySelector('[data-ln-settings]').onclick = () => { location.hash = 'ajustes'; };
  el.querySelector('[data-ln-weather]').onclick = () => openWeatherSheet();
  el.querySelector('[data-ln-wb]').onclick = () => { location.hash = 'bem-estar'; };
  el.querySelectorAll('[data-ln-hab]').forEach((b) => { b.onclick = () => launcherGoTo('habitos'); });
  el.querySelector('[data-ln-resched]')?.addEventListener('click', async () => {
    for (const t of B.overdue) await updateTask(t.id, { due: day });
    toast(`${plural(B.overdue.length, 'tarefa trazida', 'tarefas trazidas')} para hoje.`);
  });
  bindNlpBar(el, S, day);
}

function renderTimeline(scheduled, nowHHMM, S) {
  if (!scheduled.length) {
    return `<div class="ln-now-marker"><span>${nowHHMM}</span><i></i><small>Agora</small></div>`;
  }
  const rows = [];
  let nowInserted = false;
  for (const t of scheduled) {
    if (!nowInserted && t.time >= nowHHMM) {
      rows.push(`<div class="ln-now-marker"><span>${nowHHMM}</span><i></i><small>Agora</small></div>`);
      nowInserted = true;
    }
    rows.push(`<div class="ln-tl-row">
      <div class="ln-tl-time">${esc(fmtTime(t.time))}</div>
      <div class="ln-tl-rail"><i></i></div>
      <div class="ln-tl-card">${taskList([t], { S })}</div>
    </div>`);
  }
  if (!nowInserted) {
    rows.push(`<div class="ln-now-marker"><span>${nowHHMM}</span><i></i><small>Agora</small></div>`);
  }
  return rows.join('');
}

/* ---------- Barra NLP v2 + Dicionário que aprende ---------- */
function bindNlpBar(el, S, day) {
  const form = el.querySelector('[data-nlp-form]');
  const inp = el.querySelector('[data-nlp-input]');
  const chipsEl = el.querySelector('[data-nlp-chips]');
  const suppressed = new Set();

  const parseNow = () => {
    const parsed = parseNatural(inp.value, {
      today: day,
      nowDate: now(),
      projects: S.project || [],
      tags: S.tag || [],
      dictionary: nlpDict,
    });
    if (suppressed.size) {
      parsed.chips = parsed.chips.filter((c) => !suppressed.has(`${c.token}:${c.field}`));
      if (suppressed.has(`${parsed.chips.find((c) => c.kind === 'project')?.token}:projectName`)) {
        parsed.projectId = null;
      }
    }
    return parsed;
  };

  const paintChips = () => {
    if (!inp.value.trim()) {
      chipsEl.hidden = true;
      return;
    }
    const res = parseNow();
    if (!res.chips.length) {
      chipsEl.hidden = true;
      return;
    }
    chipsEl.hidden = false;
    chipsEl.innerHTML = res.chips
      .map(
        (c, idx) => `<span class="ln-chip${c.learned ? ' learned' : ''}" data-cidx="${idx}">
          ${c.learned ? icon('sparkles', 'sm') : ''}
          ${esc(c.label)}
          ${c.learned ? `<button type="button" data-rej="${esc(c.token || '')}" data-field="${esc(c.field || '')}" aria-label="Não sugerir">×</button>` : ''}
        </span>`,
      )
      .join('');
    chipsEl.querySelectorAll('[data-rej]').forEach((b) => {
      b.onclick = () => {
        const tok = b.dataset.rej;
        const field = b.dataset.field;
        if (tok) {
          nlpDict = saveDictionary(rejectSuggestion(nlpDict, tok, field));
          suppressed.add(`${tok}:${field}`);
          paintChips();
        }
      };
    });
  };

  inp.oninput = () => paintChips();
  el.querySelector('[data-nlp-dict]').onclick = () => openDictionarySheet(S);

  form.onsubmit = async (e) => {
    e.preventDefault();
    const raw = inp.value.trim();
    if (!raw) return;
    const res = parseNow();
    const title = res.title || raw;
    const tagIds = [...(res.tags || [])];
    for (const nt of res.newTags || []) {
      const id = await personal.save('tag', { name: nt });
      tagIds.push(id);
    }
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
      suppressed.clear();
      chipsEl.hidden = true;
      toast(`Adicionada: ${title}`);
    }
  };
}

export function openDictionarySheet(S = P()) {
  const draw = (sEl) => {
    const aliases = Object.entries(nlpDict.aliases || {});
    const learned = listLearnedRules(nlpDict);
    sEl.querySelector('[data-dict-box]').innerHTML = `
      <form class="form ln-dict-form" data-dform>
        <div class="ln-dict-grid">
          <input name="phrase" placeholder="Palavra (ex.: academia)" required>
          <input name="time" type="time" aria-label="Horário padrão">
          <select name="priority" aria-label="Prioridade">
            <option value="">Prioridade…</option>
            <option value="P0">P0</option><option value="P1">P1</option><option value="P2">P2</option><option value="P3">P3</option>
          </select>
          <select name="project" aria-label="Projeto">
            <option value="">Projeto…</option>
            ${(S.project || []).map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}
          </select>
        </div>
        <button class="btn small primary">Salvar atalho</button>
      </form>
      <h3 class="ln-dict-h">Atalhos personalizados</h3>
      <div class="set-list">${aliases
        .map(
          ([k, r]) => `<div class="set-row"><span class="grow"><b>${esc(k)}</b><small>${esc(describeAliasRule(r))}</small></span>
            <button type="button" class="icon-btn" data-adel="${esc(k)}" aria-label="Remover">${icon('trash', 'sm')}</button></div>`,
        )
        .join('')}</div>
      <h3 class="ln-dict-h">Aprendido com o uso</h3>
      ${learned.length
        ? `<div class="set-list">${learned
            .map(
              (l) => `<div class="set-row"><span class="grow"><b>${esc(l.token)}</b><small>${l.count}× · ${esc(Object.entries(l.suggestions).map(([f, v]) => `${f}: ${v}`).join(', '))}</small></span>
                <button type="button" class="icon-btn" data-ldel="${esc(l.token)}" aria-label="Esquecer">${icon('x', 'sm')}</button></div>`,
            )
            .join('')}</div>`
        : '<p class="hint">Conforme você cria tarefas, o Lida aprende associações frequentes aqui.</p>'
      }`;
    sEl.querySelector('[data-dform]').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target;
      nlpDict = saveDictionary(setAlias(nlpDict, f.phrase.value, {
        time: f.time.value || undefined,
        priority: f.priority.value || undefined,
        projectName: f.project.value || undefined,
      }));
      draw(sEl);
    };
    sEl.querySelectorAll('[data-adel]').forEach((b) => {
      b.onclick = () => {
        nlpDict = saveDictionary(removeAlias(nlpDict, b.dataset.adel));
        draw(sEl);
      };
    });
    sEl.querySelectorAll('[data-ldel]').forEach((b) => {
      b.onclick = () => {
        nlpDict = saveDictionary(rejectSuggestion(nlpDict, b.dataset.ldel));
        draw(sEl);
      };
    });
  };
  sheet({
    title: 'Dicionário NLP',
    wide: true,
    body: '<p class="hint" style="margin-bottom:.75rem">Ensine ao Lida expressões pessoais (ex.: "academia" → 07:00, #Saúde).</p><div data-dict-box></div>',
    onMount: (sEl) => draw(sEl),
  });
}

export function openWeatherSheet() {
  const wp = getWeatherPrefs();
  sheet({
    title: 'Clima no Resumo',
    body: `<form class="form" data-wf>
      <label class="field"><span>Buscar cidade</span><input name="city" value="${esc(wp.city || '')}" placeholder="Ex.: São Paulo, Curitiba…"></label>
      <div class="ln-city-results" data-cres></div>
      <div class="sheet-actions">
        <button type="button" class="btn ghost" data-wauto>Usar localização</button>
        <button class="btn primary">Buscar</button>
      </div>
    </form>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-wauto]').onclick = async () => {
        setWeatherPrefs({ mode: 'auto' });
        weatherData = await fetchWeather({ force: true });
        paintHome();
        close();
        toast('Clima atualizado pela localização.');
      };
      sEl.querySelector('[data-wf]').onsubmit = async (e) => {
        e.preventDefault();
        const q = e.target.city.value.trim();
        const resEl = sEl.querySelector('[data-cres]');
        const list = await searchCity(q);
        resEl.innerHTML = list.length
          ? `<div class="set-list">${list.map((c, i) => `<button type="button" class="set-row" data-cp="${i}"><span class="grow">${esc(c.name)}<small>${esc([c.admin, c.country].filter(Boolean).join(', '))}</small></span></button>`).join('')}</div>`
          : '<p class="hint">Nenhuma cidade encontrada.</p>';
        resEl.querySelectorAll('[data-cp]').forEach((b) => {
          b.onclick = async () => {
            const c = list[Number(b.dataset.cp)];
            setWeatherPrefs({ mode: 'city', city: c.name, lat: c.lat, lon: c.lon });
            weatherData = await fetchWeather({ force: true });
            paintHome();
            close();
            toast(`Clima definido para ${c.name}.`);
          };
        });
      };
    },
  });
}

// Re-exporta helper de celebração para testes/compat
export { celebrate };
