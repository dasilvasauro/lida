// Tela de Toolkit independente de tarefas:
// Alarmes (mesma identidade, sons e layout do Lida Normal!), Calculadora científica, Timers, Cronômetro e Pomodoro.
import {
  evalCalc, loadCalcHistory, pushCalcHistory, clearCalcHistory, getCalcMemory, setCalcMemory,
  loadStandaloneAlarms, saveStandaloneAlarms, createAlarm, fmtAlarmTime,
  loadTimers, saveTimers, createTimer, startTimer, pauseTimer, resetTimer, timerRemainingMs,
  loadStopwatch, saveStopwatch, stopwatchTotalMs, toggleStopwatch, lapStopwatch, defaultStopwatch,
  loadPomo, savePomo, pomoDurationMs, nextPomoPhase, fmtMs,
} from '../core/toolkit.js';
import { TONES, TONE_ORDER, defaultTone } from '../core/alarms.js';
import { testAlarm } from './alarm.js';
import { tr } from '../core/i18n.js';
import { esc, WD_LETTER, pad } from '../lib/util.js';
import { icon, sheet, toast, ring, empty } from '../ui/ui.js';
import { call, isNative } from '../native.js';
import { play } from '../core/sound.js';
import { haptic } from '../ui/haptics.js';

let activeTool = null; // null = hub de tiles | 'alarmes' | 'calc' | 'timers' | 'crono' | 'pomo'
let tickId = null;
const stopTick = () => { if (tickId) { clearInterval(tickId); tickId = null; } };

const TOOLS = [
  ['alarmes', 'Alarmes', 'alarm'],
  ['calc', 'Calculadora', 'calc'],
  ['timers', 'Timers', 'timer'],
  ['crono', 'Cronômetro', 'stopwatch'],
  ['pomo', 'Pomodoro', 'target'],
];

function toolMeta(id) {
  const now = Date.now();
  if (id === 'alarmes') {
    const on = loadStandaloneAlarms().filter((a) => a.enabled);
    if (!on.length) return { sub: 'Nenhum ativo', running: false };
    const next = [...on].sort((a, b) => (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute))[0];
    return { sub: `${on.length} ativo${on.length > 1 ? 's' : ''} · ${fmtAlarmTime(next)}`, running: false };
  }
  if (id === 'calc') {
    const h = loadCalcHistory();
    return { sub: h.length ? `${h[0].expr} = ${h[0].result}` : 'Científica · histórico', running: false };
  }
  if (id === 'timers') {
    const list = loadTimers();
    const run = list.find((t) => t.running);
    if (run) return { sub: fmtMs(timerRemainingMs(run, now)), running: true };
    return { sub: list.length ? `${list.length} salvo${list.length > 1 ? 's' : ''}` : 'Contagem regressiva', running: false };
  }
  if (id === 'crono') {
    const sw = loadStopwatch();
    if (sw.running) return { sub: fmtMs(stopwatchTotalMs(sw)), running: true };
    return { sub: sw.elapsedMs > 0 ? `${fmtMs(sw.elapsedMs)} · pausado` : 'Voltas e precisão', running: false };
  }
  if (id === 'pomo') {
    const p = loadPomo();
    const ph = p.phase === 'work' ? 'Foco' : p.phase === 'short' ? 'Curta' : 'Longa';
    if (p.running && p.endsAt) return { sub: `${ph} · ${fmtMs(Math.max(0, p.endsAt - now))}`, running: true };
    return { sub: `${p.workMin}/${p.shortMin} min`, running: false };
  }
  return { sub: '', running: false };
}

function renderHub(el) {
  const drawTiles = () => {
    el.innerHTML = `
      <div class="tk-hub-head">
        <h2>Toolkit</h2>
        <p class="hint">Ferramentas independentes</p>
      </div>
      <div class="tk-tiles">
        ${TOOLS.map(([id, lbl, ic], idx) => {
          const m = toolMeta(id);
          return `<button type="button" class="tk-tile${m.running ? ' is-running' : ''}${idx === 4 ? ' wide' : ''}" data-tk-open="${id}">
            <div class="tk-tile-top">
              <span class="tk-tile-ic">${icon(ic)}</span>
              ${m.running ? '<i class="tk-live-dot" aria-hidden="true"></i>' : icon('right', 'sm')}
            </div>
            <b>${lbl}</b>
            <small data-tk-meta="${id}">${esc(m.sub)}</small>
          </button>`;
        }).join('')}
      </div>`;
    el.querySelectorAll('[data-tk-open]').forEach((b) => {
      b.onclick = () => { haptic('tap'); activeTool = b.dataset.tkOpen; toolkitView.render(el); };
    });
  };
  drawTiles();
  tickId = setInterval(() => {
    if (!el.isConnected) return stopTick();
    for (const [id] of TOOLS) {
      const m = toolMeta(id);
      const subEl = el.querySelector(`[data-tk-meta="${id}"]`);
      const card = el.querySelector(`[data-tk-open="${id}"]`);
      if (subEl) subEl.textContent = m.sub;
      if (card) card.classList.toggle('is-running', m.running);
    }
  }, 1000);
}

export const toolkitView = {
  title: 'Toolkit',
  sub: () => 'Ferramentas independentes',
  destroy: stopTick,
  render(el) {
    stopTick();
    if (!activeTool) {
      renderHub(el);
      return;
    }
    const found = TOOLS.find(([id]) => id === activeTool) || TOOLS[0];
    el.innerHTML = `
      <div class="tk-tool-bar">
        <button type="button" class="btn ghost small tk-back-btn" data-tk-back aria-label="Voltar ao Toolkit">${icon('back', 'sm')}<span>Toolkit</span></button>
        <div class="tk-tool-title">${icon(found[2], 'sm')}<b>${found[1]}</b></div>
      </div>
      <div class="tk-body" data-tk-body></div>`;
    el.querySelector('[data-tk-back]').onclick = () => { haptic('tap'); activeTool = null; toolkitView.render(el); };
    const body = el.querySelector('[data-tk-body]');
    if (activeTool === 'alarmes') renderAlarms(body);
    else if (activeTool === 'calc') renderCalc(body);
    else if (activeTool === 'timers') renderTimers(body);
    else if (activeTool === 'crono') renderStopwatch(body);
    else if (activeTool === 'pomo') renderPomo(body);
  },
};

/* ---------- 1. Alarmes (unificados ao visual e sons do Lida) ---------- */
function renderAlarms(root) {
  let alarms = loadStandaloneAlarms();
  const draw = () => {
    root.innerHTML = `
      <div class="tk-head">
        <h3>Alarmes</h3>
        <div class="tk-presets">
          <button type="button" class="btn small ghost" data-alm-style>${icon('palette', 'sm')}Layout</button>
          <button type="button" class="btn small primary" data-alm-new>${icon('plus')}Novo</button>
        </div>
      </div>
      ${!alarms.length
        ? empty({ ic: 'alarm', title: 'Sem alarmes', text: 'Mesma tela cheia, sons e opção AMOLED dos lembretes do Lida. Pausa qualquer mídia ao tocar.' })
        : `<div class="tk-list">${alarms
            .map(
              (a) => `<article class="tk-card${a.enabled ? '' : ' off'}" data-aid="${esc(a.id)}">
                <div class="grow" data-aedit role="button" tabindex="0">
                  <div class="tk-time">${esc(fmtAlarmTime(a))}</div>
                  <div class="tk-sub">${esc(a.label)} · ${esc(tr(TONES[a.tone]?.name || TONES.classico.name))}${a.days?.length ? ` · ${a.days.map((d) => ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'][d]).join(' ')}` : ''}</div>
                </div>
                <label class="toggle"><input type="checkbox" data-atog${a.enabled ? ' checked' : ''} aria-label="Ativar alarme"><i></i></label>
              </article>`,
            )
            .join('')}</div>`
      }`;
    root.querySelector('[data-alm-style]').onclick = () => { location.hash = 'ajustes-alarmes'; };
    root.querySelector('[data-alm-new]').onclick = () => editAlarmSheet(null, (next) => { alarms = saveStandaloneAlarms(next); draw(); }, alarms);
    root.querySelectorAll('[data-aid]').forEach((card) => {
      const id = card.dataset.aid;
      card.querySelector('[data-atog]').onchange = (e) => {
        alarms = saveStandaloneAlarms(alarms.map((a) => (a.id === id ? { ...a, enabled: e.target.checked } : a)));
        draw();
      };
      card.querySelector('[data-aedit]').onclick = () => {
        const alm = alarms.find((a) => a.id === id);
        if (alm) editAlarmSheet(alm, (next) => { alarms = saveStandaloneAlarms(next); draw(); }, alarms);
      };
    });
  };
  draw();
}

function editAlarmSheet(alarm, saveFn, currentList) {
  const isNew = !alarm;
  const a = alarm || createAlarm({ hour: 7, minute: 0, label: 'Alarme', days: [1, 2, 3, 4, 5], tone: defaultTone() });
  const days = new Set(a.days || []);
  sheet({
    title: isNew ? 'Novo alarme' : 'Editar alarme',
    body: `<form class="form" data-af>
      <label class="field"><span>Horário</span><input type="time" name="time" value="${pad(a.hour)}:${pad(a.minute)}" required></label>
      <label class="field"><span>Rótulo</span><input type="text" name="label" value="${esc(a.label)}" placeholder="Acordar, remédio…"></label>
      <label class="field"><span>Toque (mesmos do Lida)</span>
        <select name="tone">${TONE_ORDER.map((k) => `<option value="${k}"${(a.tone || defaultTone()) === k ? ' selected' : ''}>${esc(tr(TONES[k].name))}</option>`).join('')}</select>
      </label>
      <div class="field"><span>Repetir nos dias</span>
        <div class="tk-days">${WD_LETTER.map((l, idx) => `<button type="button" class="tk-day${days.has(idx) ? ' on' : ''}" data-wd="${idx}">${l}</button>`).join('')}</div>
      </div>
      <div class="sheet-actions">
        <div style="display:flex;gap:.4rem">
          <button type="button" class="btn ghost small" data-atest>${icon('volume', 'sm')}Testar</button>
          ${isNew ? '' : '<button type="button" class="btn danger ghost small" data-adel>Excluir</button>'}
        </div>
        <button class="btn primary">Salvar</button>
      </div>
    </form>`,
    onMount(sEl, close) {
      sEl.querySelectorAll('[data-wd]').forEach((b) => {
        b.onclick = () => {
          const d = Number(b.dataset.wd);
          if (days.has(d)) days.delete(d);
          else days.add(d);
          b.classList.toggle('on', days.has(d));
        };
      });
      sEl.querySelector('[data-atest]').onclick = () => testAlarm(sEl.querySelector('[name=tone]').value);
      sEl.querySelector('[data-adel]')?.addEventListener('click', () => { saveFn(currentList.filter((x) => x.id !== a.id)); close(); });
      sEl.querySelector('[data-af]').onsubmit = (e) => {
        e.preventDefault();
        const f = e.target;
        const [hh, mm] = String(f.time.value || '07:00').split(':').map(Number);
        const updated = createAlarm({ hour: hh, minute: mm, label: f.label.value, days: [...days], tone: f.tone.value, enabled: true });
        updated.id = a.id;
        saveFn(isNew ? [...currentList, updated] : currentList.map((x) => (x.id === a.id ? updated : x)));
        toast(`Alarme salvo para ${fmtAlarmTime(updated)}.`);
        close();
      };
    },
  });
}

/* ---------- 2. Calculadora científica ---------- */
function renderCalc(root) {
  let expr = '';
  let ans = 0;
  let deg = true;
  let sci = true;

  const draw = () => {
    const preview = expr ? evalCalc(expr, { deg, ans }) : null;
    const mem = getCalcMemory();
    root.innerHTML = `
      <div class="calc-wrap">
        <div class="calc-top">
          <button type="button" class="chip-btn" data-c-deg>${deg ? 'DEG' : 'RAD'}</button>
          <button type="button" class="chip-btn" data-c-sci>${sci ? 'Científica' : 'Padrão'}</button>
          <span class="grow"></span>
          ${mem ? `<span class="calc-mem">M=${mem}</span>` : ''}
          <button type="button" class="chip-btn" data-c-hist>${icon('list', 'sm')}Histórico</button>
        </div>
        <div class="calc-display">
          <div class="calc-expr">${esc(expr || '0')}</div>
          <div class="calc-res">${preview?.ok ? esc(String(preview.value)) : ''}</div>
        </div>
        ${sci ? `<div class="calc-grid sci">${['MC', 'MR', 'M+', 'M-', '(', ')', 'sin(', 'cos(', 'tan(', 'ln(', 'log(', 'sqrt(', 'pi', 'e', '^', '!', 'abs(', 'ans'].map((k) => `<button type="button" data-k="${esc(k)}">${esc(k.replace('sqrt(', '√(').replace('pi', 'π'))}</button>`).join('')}</div>` : ''}
        <div class="calc-grid main">
          ${[['C', 'fn'], ['⌫', 'fn'], ['%', 'op'], ['÷', 'op'], ['7', ''], ['8', ''], ['9', ''], ['×', 'op'], ['4', ''], ['5', ''], ['6', ''], ['−', 'op'], ['1', ''], ['2', ''], ['3', ''], ['+', 'op'], ['0', 'wide'], ['.', ''], ['=', 'eq']].map(([k, cls]) => `<button type="button" class="${cls}" data-k="${esc(k)}">${esc(k)}</button>`).join('')}
        </div>
      </div>`;
    root.querySelector('[data-c-deg]').onclick = () => { deg = !deg; draw(); };
    root.querySelector('[data-c-sci]').onclick = () => { sci = !sci; draw(); };
    root.querySelector('[data-c-hist]').onclick = () => {
      const hist = loadCalcHistory();
      sheet({
        title: 'Histórico',
        body: hist.length
          ? `<div class="set-list">${hist.map((h) => `<button type="button" class="set-row" data-hpick="${esc(h.expr)}"><span class="grow">${esc(h.expr)}<small>= ${esc(String(h.result))}</small></span></button>`).join('')}</div>
             <div class="sheet-actions"><span></span><button type="button" class="btn small ghost danger-text" data-hclear>Limpar</button></div>`
          : '<p class="hint">Nenhum cálculo salvo ainda.</p>',
        onMount(sEl, close) {
          sEl.querySelectorAll('[data-hpick]').forEach((b) => { b.onclick = () => { expr = b.dataset.hpick; close(); draw(); }; });
          sEl.querySelector('[data-hclear]')?.addEventListener('click', () => { clearCalcHistory(); close(); toast('Histórico limpo.'); });
        },
      });
    };
    root.querySelectorAll('[data-k]').forEach((b) => {
      b.onclick = () => {
        haptic('tap');
        const k = b.dataset.k;
        if (k === 'C') expr = '';
        else if (k === '⌫') expr = expr.slice(0, -1);
        else if (k === 'MC') setCalcMemory(0);
        else if (k === 'MR') expr += String(getCalcMemory());
        else if (k === 'M+' || k === 'M-') {
          const r = evalCalc(expr || String(ans), { deg, ans });
          if (r.ok) setCalcMemory(getCalcMemory() + (k === 'M+' ? r.value : -r.value));
        } else if (k === '=') {
          const r = evalCalc(expr, { deg, ans });
          if (!r.ok) return toast(r.error || 'Expressão inválida');
          pushCalcHistory(expr, r.value);
          ans = r.value;
          expr = String(r.value);
        } else expr += k;
        draw();
      };
    });
  };
  draw();
}

/* ---------- 3. Timers múltiplos ---------- */
function renderTimers(root) {
  let timers = loadTimers();
  const draw = () => {
    const now = Date.now();
    root.innerHTML = `
      <div class="tk-head">
        <h3>Timers</h3>
        <div class="tk-presets">
          ${[1, 5, 10, 15, 30].map((m) => `<button type="button" class="chip-btn" data-pre="${m}">${m}m</button>`).join('')}
          <button type="button" class="btn small primary" data-tm-new>${icon('plus')}</button>
        </div>
      </div>
      ${!timers.length ? empty({ ic: 'timer', title: 'Nenhum timer', text: 'Use os atalhos acima para criar timers independentes.' }) : `<div class="tk-list">${timers.map((t) => `<article class="tk-card" data-tid="${esc(t.id)}"><div class="grow"><div class="tk-time" data-tleft>${fmtMs(timerRemainingMs(t, now))}</div><div class="tk-sub">${esc(t.label)}</div></div><div class="tk-btns"><button type="button" class="icon-btn" data-ttog aria-label="Alternar">${icon(t.running ? 'pause' : 'play')}</button><button type="button" class="icon-btn" data-trst aria-label="Resetar">${icon('refresh')}</button><button type="button" class="icon-btn" data-tdel aria-label="Excluir">${icon('trash')}</button></div></article>`).join('')}</div>`}`;
    root.querySelectorAll('[data-pre]').forEach((b) => {
      b.onclick = () => { const m = Number(b.dataset.pre); timers = saveTimers([startTimer(createTimer({ label: `${m} min`, durationSec: m * 60 })), ...timers]); draw(); };
    });
    root.querySelector('[data-tm-new]').onclick = () => sheet({
      title: 'Novo timer',
      body: `<form class="form" data-tf><label class="field"><span>Rótulo</span><input name="label"></label><label class="field"><span>Minutos</span><input name="min" type="number" min="1" max="600" value="5" required></label><div class="sheet-actions"><span></span><button class="btn primary">Iniciar</button></div></form>`,
      onMount(sEl, close) {
        sEl.querySelector('[data-tf]').onsubmit = (e) => {
          e.preventDefault();
          timers = saveTimers([startTimer(createTimer({ label: e.target.label.value || 'Timer', durationSec: Number(e.target.min.value) * 60 })), ...timers]);
          close();
          draw();
        };
      },
    });
    root.querySelectorAll('[data-tid]').forEach((card) => {
      const id = card.dataset.tid;
      card.querySelector('[data-ttog]').onclick = () => { timers = saveTimers(timers.map((t) => (t.id === id ? (t.running ? pauseTimer(t) : startTimer(t)) : t))); draw(); };
      card.querySelector('[data-trst]').onclick = () => { timers = saveTimers(timers.map((t) => (t.id === id ? resetTimer(t) : t))); draw(); };
      card.querySelector('[data-tdel]').onclick = () => { timers = saveTimers(timers.filter((t) => t.id !== id)); draw(); };
    });
  };
  draw();
  tickId = setInterval(() => {
    if (!root.isConnected) return stopTick();
    const now = Date.now();
    let changed = false;
    timers = timers.map((t) => {
      const el = root.querySelector(`[data-tid="${t.id}"] [data-tleft]`);
      const rem = timerRemainingMs(t, now);
      if (el) el.textContent = fmtMs(rem);
      if (t.running && rem === 0) {
        changed = true;
        play('complete');
        haptic('done');
        toast(`Timer finalizado: ${t.label}`);
        return { ...t, running: false, endsAt: null, leftMs: 0 };
      }
      return t;
    });
    if (changed) { saveTimers(timers); draw(); }
  }, 500);
}

/* ---------- 4. Cronômetro ---------- */
function renderStopwatch(root) {
  let sw = loadStopwatch();
  const draw = () => {
    root.innerHTML = `<div class="sw-box"><div class="sw-clock" data-sw-clock>${fmtMs(stopwatchTotalMs(sw), { showMs: true })}</div>
      <div class="sw-actions"><button type="button" class="btn ghost" data-sw-lap${!sw.running && !sw.elapsedMs ? ' disabled' : ''}>${sw.running ? 'Volta' : 'Zerar'}</button><button type="button" class="btn primary" data-sw-tog>${sw.running ? 'Pausar' : 'Iniciar'}</button></div></div>
      ${sw.laps.length ? `<div class="tk-list">${sw.laps.map((l) => `<div class="tk-card compact"><span>Volta ${l.num}</span><span class="muted">+${fmtMs(l.deltaMs, { showMs: true })}</span><b>${fmtMs(l.totalMs, { showMs: true })}</b></div>`).join('')}</div>` : ''}`;
    root.querySelector('[data-sw-tog]').onclick = () => { sw = saveStopwatch(toggleStopwatch(sw)); draw(); };
    root.querySelector('[data-sw-lap]').onclick = () => { sw = saveStopwatch(sw.running ? lapStopwatch(sw) : defaultStopwatch()); draw(); };
  };
  draw();
  tickId = setInterval(() => {
    if (!root.isConnected) return stopTick();
    if (!sw.running) return;
    const el = root.querySelector('[data-sw-clock]');
    if (el) el.textContent = fmtMs(stopwatchTotalMs(sw), { showMs: true });
  }, 60);
}

/* ---------- 5. Pomodoro independente ---------- */
function renderPomo(root) {
  let p = loadPomo();
  const phaseLabel = { work: 'Foco', short: 'Pausa curta', long: 'Pausa longa' };
  const syncFocusNotif = () => {
    if (!isNative()) return;
    if (p.running && p.endsAt) call('LidaTimer', 'show', { title: `Pomodoro · ${phaseLabel[p.phase]}`, body: `Ciclo ${p.completedRounds + 1}`, endsAt: p.endsAt, focus: p.phase === 'work' }).catch(() => {});
    else call('LidaTimer', 'hide').catch(() => {});
  };
  const draw = () => {
    const total = pomoDurationMs(p);
    const rem = p.running && p.endsAt ? Math.max(0, p.endsAt - Date.now()) : p.leftMs;
    const frac = Math.min(1, Math.max(0, 1 - rem / total));
    root.innerHTML = `<div class="pomo-box">
      <div class="seg small">${['work', 'short', 'long'].map((ph) => `<button type="button" class="${p.phase === ph ? 'on' : ''}" data-ph="${ph}">${phaseLabel[ph]}</button>`).join('')}</div>
      <div class="pomo-ring">${ring(frac, { size: 170, stroke: 8, label: phaseLabel[p.phase] })}<div class="pomo-center"><div class="pomo-time" data-p-time>${fmtMs(rem)}</div><small>${phaseLabel[p.phase]} · #${p.completedRounds + 1}</small></div></div>
      <div class="sw-actions"><button type="button" class="btn ghost" data-p-rst>Resetar</button><button type="button" class="btn primary" data-p-tog>${p.running ? 'Pausar' : 'Iniciar'}</button><button type="button" class="btn ghost" data-p-skip>Pular</button></div>
      <div class="pomo-cfg"><label>Foco<input type="number" min="5" max="90" value="${p.workMin}" data-cfg="workMin"></label><label>Curta<input type="number" min="1" max="30" value="${p.shortMin}" data-cfg="shortMin"></label><label>Longa<input type="number" min="5" max="60" value="${p.longMin}" data-cfg="longMin"></label></div>
    </div>`;
    root.querySelectorAll('[data-ph]').forEach((b) => { b.onclick = () => { p = savePomo({ ...p, phase: b.dataset.ph, running: false, endsAt: null, leftMs: pomoDurationMs(p, b.dataset.ph) }); syncFocusNotif(); draw(); }; });
    root.querySelector('[data-p-tog]').onclick = () => {
      if (p.running) p = savePomo({ ...p, running: false, endsAt: null, leftMs: p.endsAt ? Math.max(0, p.endsAt - Date.now()) : p.leftMs });
      else { const left = p.leftMs > 0 ? p.leftMs : pomoDurationMs(p); p = savePomo({ ...p, running: true, endsAt: Date.now() + left, leftMs: left }); }
      syncFocusNotif(); draw();
    };
    root.querySelector('[data-p-rst]').onclick = () => { p = savePomo({ ...p, running: false, endsAt: null, leftMs: pomoDurationMs(p) }); syncFocusNotif(); draw(); };
    root.querySelector('[data-p-skip]').onclick = () => { p = savePomo(nextPomoPhase(p)); syncFocusNotif(); draw(); };
    root.querySelectorAll('[data-cfg]').forEach((inp) => { inp.onchange = () => { const next = { ...p, [inp.dataset.cfg]: Math.max(1, Number(inp.value) || 1) }; if (!next.running) next.leftMs = pomoDurationMs(next); p = savePomo(next); draw(); }; });
  };
  draw();
  tickId = setInterval(() => {
    if (!root.isConnected) return stopTick();
    if (!p.running || !p.endsAt) return;
    const rem = Math.max(0, p.endsAt - Date.now());
    const el = root.querySelector('[data-p-time]');
    if (el) el.textContent = fmtMs(rem);
    if (rem === 0) { play('bell'); haptic('done'); p = savePomo(nextPomoPhase(p)); syncFocusNotif(); toast(`Próxima fase: ${phaseLabel[p.phase]}`); draw(); }
  }, 500);
}
