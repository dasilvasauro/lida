// Regras das tarefas: tipos, criar, concluir (com recompensa), repetir, virada do dia,
// rotinas e lembretes.
import { personal, P } from '../state.js';
import { PRIORITY_RANK, taskOpen, taskSeries, doneEventId, nextOccurrence, nextFutureOccurrence, HABIT_DAYS_ALL } from './model.js';
import { rewardFor, penaltyFor, priorityGate, commit, useItemEvent, ITEMS } from './game.js';
import { today, nowMs } from '../lib/clock.js';
import { addDays, daysBetween, weekday, uid, ymOf, addMonths } from '../lib/util.js';
import { dayIPL, grade } from './ipl.js';
import { freezeBatch } from './streak.js';

export const byPriority = (a, b) =>
  (PRIORITY_RANK[a.priority] ?? 4) - (PRIORITY_RANK[b.priority] ?? 4) || (a.time || '99').localeCompare(b.time || '99') || (a.order ?? a._ca ?? 0) - (b.order ?? b._ca ?? 0);
export const byDue = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || byPriority(a, b);

const isoLocal = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const doneDay = (t) => (t.doneAt ? isoLocal(t.doneAt) : null);

// Grupos usados pelas telas.
export function buckets(S, day = today()) {
  const open = S.task.filter(taskOpen);
  const sprint = open.find((t) => t.kind === 'sprint') || null;
  const rest = open.filter((t) => t.kind !== 'sprint');
  return {
    sprint,
    overdue: rest.filter((t) => t.due && t.due < day).sort(byDue),
    today: rest.filter((t) => t.due === day).sort((a, b) => kindRank(a) - kindRank(b) || byPriority(a, b)),
    upcoming: rest.filter((t) => t.due && t.due > day).sort(byDue),
    inbox: rest.filter((t) => !t.due).sort(byPriority),
    doneToday: S.task.filter((t) => t.done && doneDay(t) === day).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)),
    failedToday: S.task.filter((t) => t.failed && !t.done && t.due === addDays(day, -1)),
  };
}
// Desafio primeiro, rotinas por último.
const kindRank = (t) => (t.kind === 'challenge' ? 0 : t.kind === 'routine' ? 2 : 1);

/* ---------- Validação ao salvar ---------- */
// Devolve { ok, msg, consume: [itens a gastar] }.
export function checkTask(data, id = null, S = P()) {
  const d = today();
  const kind = data.kind || 'normal';
  const prev = id ? S.byId.get(id) : null;
  const consume = [];
  if (kind === 'challenge') {
    const other = S.task.find((t) => t.kind === 'challenge' && t.id !== id && (t.createdDay || isoLocal(t._ca || 0)) === d);
    if (other && prev?.kind !== 'challenge') return { ok: false, msg: `Você já tem um desafio hoje: "${other.title}".` };
  }
  if (kind === 'sprint') {
    const other = S.task.find((t) => t.kind === 'sprint' && taskOpen(t) && t.id !== id);
    if (other) return { ok: false, msg: `Termine o sprint "${other.title}" antes de começar outro.` };
    if (!data.due) return { ok: false, msg: 'Escolha a data de fim do sprint.' };
    if (!(data.subtasks || []).length) return { ok: false, msg: 'Um sprint precisa de pelo menos uma etapa.' };
  }
  if (kind === 'bonus' && prev?.kind !== 'bonus') {
    if (!(S.money.items.bonusTask > 0)) return { ok: false, msg: 'Você não tem Tarefas Bônus. Elas estão na Loja.', shop: true };
    consume.push('bonusTask');
  }
  // Limites de prioridade (só quando a prioridade sobe ou a tarefa é nova).
  if ((data.priority === 'P0' || data.priority === 'P1') && prev?.priority !== data.priority && (!data.due || data.due === d)) {
    const g = priorityGate(data.priority, S, id);
    if (!g.ok) return { ok: false, msg: `Até o nível ${g.unlock}, o limite é de ${g.cap === 1 ? 'uma tarefa' : `${g.cap} tarefas`} ${data.priority} abertas para hoje. Um item ${ITEMS[g.item].name} na Loja libera mais uma.`, shop: true };
    if (g.consume) consume.push(g.consume);
  }
  return { ok: true, consume };
}

export async function addTask(fields, consume = []) {
  const data = { kind: 'normal', priority: 'P4', ...fields, title: (fields.title || '').trim(), createdDay: today() };
  if (!data.title) return null;
  if (data.kind === 'challenge') data.due = today();
  const id = uid();
  await personal.saveMany([{ type: 'task', id, data }, ...consume.map((c) => useItemEvent(c, id))]);
  return id;
}

// Salva a edição contando adiamentos e rebaixamentos (entram no planejamento do IPL).
export async function saveTask(id, data, consume = []) {
  const prev = personal.get(id);
  if (!prev) return;
  const next = { ...data };
  if (prev.due && next.due && next.due > prev.due && prev.createdDay && prev.createdDay < today()) next.postponed = (prev.postponed || 0) + 1;
  if ((PRIORITY_RANK[next.priority] ?? 4) > (PRIORITY_RANK[prev.priority] ?? 4)) next.reprioritized = (prev.reprioritized || 0) + 1;
  await personal.saveMany([{ type: 'task', id, data: next }, ...consume.map((c) => useItemEvent(c, id))]);
}

export const updateTask = (id, fields) => personal.patch(id, fields);
export const removeTask = async (id) => {
  await personal.remove(id);
  if (personal.get(doneEventId(id))) await personal.remove(doneEventId(id));
};

// Verifica se já existe outra ocorrência aberta na mesma série repetida.
function hasOpenInSeries(S, series, exceptId = null) {
  return S.task.some((x) => x.id !== exceptId && taskOpen(x) && taskSeries(x) === series);
}

// Encontra a próxima ocorrência recém-gerada de `t` se ainda estiver aberta e intocada,
// para removê-la ao reabrir/desfazer a conclusão sem deixar duas cópias abertas.
function untouchedNextOf(t, S) {
  if (!t.recurrence || !t.nextGenerated) return null;
  const series = taskSeries(t);
  const cand =
    (t.nextTaskId && personal.get(t.nextTaskId)) ||
    S.task.find((x) => x.id !== t.id && x.series === series && taskOpen(x) && (!t.due || !x.due || x.due > t.due));
  if (!cand || !taskOpen(cand)) return null;
  if (cand.title !== t.title) return null;
  if ((cand.subtasks || []).some((s) => s.done)) return null;
  return cand;
}

// Conclui ou reabre. Devolve { done, reward, levelUp } para a tela animar.
// opts.on: concluir com data de um dia que passou (revisão de ontem): conta para aquele dia.
export async function toggleTask(id, { on = null } = {}) {
  const t = personal.get(id);
  if (!t) return null;
  if (!t.done) {
    const S = P();
    const reward = t.failed ? { xp: 0, gold: 0, parts: [] } : rewardFor(t);
    const day = on && on < today() ? on : today();
    const batch = [{ type: 'task', id, data: { ...strip(t), done: true, doneAt: day === today() ? nowMs() : endOfDay(day) } }];
    if (reward.xp || reward.gold) batch.push({ type: 'ev', id: doneEventId(id), data: { kind: 'done', ref: id, date: day, xp: reward.xp, gold: reward.gold } });
    // Repetição (modelo Todoist): mantém no máximo uma ocorrência ativa por série.
    // Ao concluir (mesmo atrasada), avança direto para a próxima data posterior a `day`,
    // pulando dias perdidos sem gerar cópias atrasadas ou duplicadas.
    if (t.recurrence && !t.nextGenerated) {
      const series = taskSeries(t);
      const n = nextRecurrence(t, t.due || day, day);
      if (n) {
        batch[0].data.nextGenerated = true;
        if (!hasOpenInSeries(S, series, id)) {
          batch[0].data.nextTaskId = n.id;
          batch.push(n);
        }
      }
    }
    const res = await commit(batch);
    return { done: true, reward, ...res };
  }
  const data = strip(t);
  const dropNext = untouchedNextOf(t, P());
  delete data.done;
  delete data.doneAt;
  if (dropNext) {
    delete data.nextGenerated;
    delete data.nextTaskId;
  }
  await personal.save('task', data, id);
  if (dropNext) await personal.remove(dropNext.id);
  if (personal.get(doneEventId(id))) await personal.remove(doneEventId(id));
  return { done: false };
}

// Próxima ocorrência de uma tarefa repetida (id derivado da série e da data: dois aparelhos geram
// o mesmo registro). Pula ocorrências <= day (ou < minDue quando passado), preservando a cadência.
export function nextRecurrence(t, from, day = today(), minDue = null) {
  const afterDay = minDue ? addDays(minDue, -1) : day;
  const next = nextFutureOccurrence(from || day, t.recurrence, afterDay);
  if (!next) return null;
  const series = taskSeries(t);
  const copy = { ...strip(t), series, due: next, createdDay: day, subtasks: (t.subtasks || []).map((s) => ({ ...s, done: false })) };
  for (const k of ['done', 'doneAt', 'failed', 'failedOn', 'archived', 'nextGenerated', 'nextId', 'nextTaskId', 'nextByFail', 'postponed', 'reprioritized', 'powerups']) delete copy[k];
  return { type: 'task', id: `rc_${series}_${next}`, data: copy };
}

// Pula a ocorrência atual de uma tarefa repetida sem marcar como concluída,
// movendo a mesma tarefa para a próxima data futura da série (sem duplicar).
export async function skipOccurrence(id) {
  const t = personal.get(id);
  if (!t || t.done || !t.recurrence || t.kind === 'routine') return null;
  const day = today();
  const next = nextFutureOccurrence(t.due || day, t.recurrence, day);
  if (!next) return null;
  const data = strip(t);
  data.due = next;
  delete data.failed;
  delete data.failedOn;
  if (data.subtasks?.length) data.subtasks = data.subtasks.map((s) => ({ ...s, done: false }));
  await personal.save('task', data, id);
  return { due: next };
}

// Marca uma etapa/subtarefa. Devolve a fração concluída (para o som de progresso).
export async function toggleSub(taskId, subId) {
  const t = personal.get(taskId);
  if (!t) return null;
  const subs = (t.subtasks || []).map((s) => (s.id === subId ? { ...s, done: !s.done } : s));
  await personal.patch(taskId, { subtasks: subs });
  const done = subs.filter((s) => s.done).length;
  return { fraction: subs.length ? done / subs.length : 0, done: subs.find((s) => s.id === subId)?.done };
}

export function strip(view) {
  const o = {};
  for (const [k, v] of Object.entries(view)) if (k !== 'id' && !k.startsWith('_')) o[k] = v;
  return o;
}

/* ---------- Sprint ---------- */
export function sprintInfo(t, day = today()) {
  const start = t.start || t.createdDay || isoLocal(t._ca || nowMs());
  const total = Math.max(1, daysBetween(start, t.due));
  const elapsed = Math.min(total, Math.max(0, daysBetween(start, day)));
  const subs = t.subtasks || [];
  const done = subs.filter((s) => s.done).length;
  return { start, total, elapsed, left: Math.max(0, daysBetween(day, t.due)), time: elapsed / total, steps: subs.length ? done / subs.length : 0, done, count: subs.length };
}

/* ---------- Rotinas ---------- */
export const routineTaskId = (routineId, day) => `rt_${routineId}_${day}`;

function routineTask(r, day) {
  return {
    title: r.title,
    kind: 'routine',
    priority: 'P4',
    due: day,
    routineId: r.id,
    color: r.color,
    createdDay: day,
    subtasks: (r.items || []).map((title, i) => ({ id: `i${i}`, title, done: false })),
  };
}

// Cria a tarefa de hoje de uma rotina (se for dia dela e ainda não existir ou tiver sido excluída).
export function routineBatch(S, day) {
  const wd = weekday(day);
  const out = [];
  for (const r of S.routine) {
    if (!(r.weekdays || HABIT_DAYS_ALL).includes(wd)) continue;
    const id = routineTaskId(r.id, day);
    if (personal.raw(id)) continue;
    out.push({ type: 'task', id, data: routineTask(r, day) });
  }
  return out;
}

/* ---------- Virada do dia ---------- */
const MAX_DAYS = 30;
const HEAL_DAYS = 7; // notas dos últimos dias são refeitas se os fatos mudarem (sincronização atrasada)

// Fim do dia local em ms (para concluir "ontem" na revisão do dia).
export const endOfDay = (day) => {
  const [y, m, dd] = day.split('-').map(Number);
  return new Date(y, m - 1, dd, 23, 59, 0).getTime();
};

// Dia em que a falha foi registrada (campo novo; nos registros antigos, a data do evento de punição).
const failDayOf = (t) => t.failedOn || personal.get(`ev_fail_${t.id}`)?.date || null;

// Consertos que rodam em toda virada (e a cada abertura), para os dados nunca ficarem incoerentes
// mesmo quando a sincronização chega atrasada ou fora de ordem:
// - concluída até o prazo, mas marcada como falha (o outro aparelho fechou o dia antes de saber): desfaz a falha;
// - falha registrada ANTES do prazo atual (ex.: Alívio usado em outro aparelho adiou o prazo): desfaz a falha;
// - rotina de um dia já fechado que ficou aberta (chegou por sincronização depois da virada): arquiva.
// Devolve { batch, drop: ids de punições a devolver, restored: tarefas que voltaram para a lista }.
export function repairBatch(S, d = today()) {
  const batch = [];
  const drop = [];
  const restored = [];
  const archivedIds = new Set();
  for (const t of S.task) {
    if (t.failed) {
      const fd = failDayOf(t);
      const doneOk = t.done && t.due && doneDay(t) <= t.due;
      const stale = !t.done && t.due && (fd ? fd < t.due : t.due >= d);
      if (doneOk || stale) {
        const data = strip(t);
        delete data.failed;
        delete data.failedOn;
        // A próxima ocorrência criada pela falha (versões anteriores): se ainda não foi feita, sai.
        if (t.nextByFail && t.nextId) {
          const c = personal.get(t.nextId);
          const doneNext = t.done && t.recurrence && t.due ? `rc_${t.series || t.id}_${nextOccurrence(t.due, t.recurrence)}` : null;
          if (c && !c.done && t.nextId !== doneNext) drop.push(t.nextId);
          if (stale && !(c && c.done)) delete data.nextGenerated;
          delete data.nextId;
          delete data.nextByFail;
        }
        batch.push({ type: 'task', id: t.id, data });
        if (personal.get(`ev_fail_${t.id}`)) drop.push(`ev_fail_${t.id}`);
        if (stale) restored.push(t);
        continue;
      }
    } else if (t.done && t.due && doneDay(t) <= t.due && personal.get(`ev_fail_${t.id}`)) {
      drop.push(`ev_fail_${t.id}`);
    }
    if (t.kind === 'routine' && !t.done && !t.archived && t.due && t.due < d) {
      batch.push({ type: 'task', id: t.id, data: { ...strip(t), archived: true } });
      archivedIds.add(t.id);
    }
  }
  // Deduplicação defensiva de séries repetidas (modelo Todoist: só uma ocorrência aberta por série).
  const openBySeries = new Map();
  for (const t of S.task) {
    if (!taskOpen(t) || !t.recurrence || archivedIds.has(t.id)) continue;
    const s = taskSeries(t);
    if (!openBySeries.has(s)) openBySeries.set(s, []);
    openBySeries.get(s).push(t);
  }
  for (const list of openBySeries.values()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => (b.due || '').localeCompare(a.due || '') || (b._ca || 0) - (a._ca || 0) || b.id.localeCompare(a.id));
    for (const dup of list.slice(1)) {
      batch.push({ type: 'task', id: dup.id, data: { ...strip(dup), archived: true } });
      archivedIds.add(dup.id);
    }
  }
  return { batch, drop, restored };
}

// Números de um dia fechado (nota do IPL, tarefas, hábitos). Usado ao fechar e ao refazer.
export function dayRecord(S, day) {
  let tasksDone = 0;
  let penalties = 0;
  for (const t of S.task) {
    if ((t.failed || t.recurrence) && !t.done && !t.archived && t.due === day && t.kind !== 'routine') penalties++;
    if (t.done && doneDay(t) === day) {
      tasksDone++;
      if (t.postponed) penalties++;
    }
  }
  const hab = habitsOnDay(S, day);
  penalties += hab.missed;
  const ipl = dayIPL(S, day);
  return { date: day, score: ipl.score, parts: ipl.parts, v: 2, tasksDone, habitsDone: hab.done, habitsTotal: hab.done + hab.missed, penalties, off: ipl.off || undefined };
}
const sameFacts = (a, b) => (a.score ?? null) === (b.score ?? null) && (a.tasksDone || 0) === (b.tasksDone || 0) && (a.habitsDone || 0) === (b.habitsDone || 0) && (a.habitsTotal || 0) === (b.habitsTotal || 0);

// Tarefas que eram para `day` e ficaram sem marcar (oferecidas na revisão antes de fechar o dia).
export const pendingOn = (S, day) => S.task.filter((t) => t.due === day && !t.done && !t.failed && !t.archived && t.kind !== 'sprint').sort(byPriority);

// Fecha os dias entre o último processado e hoje: tarefas vencidas falham (com punição, se ligada),
// rotinas não feitas são arquivadas, cada dia ganha uma nota no IPL e as rotinas de hoje são criadas.
// É idempotente: ids derivados (ev_fail_<tarefa>, sc_<dia>, rt_<rotina>_<dia>) evitam duplicar
// quando dois aparelhos processam o mesmo dia. Quem chama deve garantir dados frescos antes
// (main.js puxa do servidor e, sem conexão, adia o fechamento).
export async function processDays() {
  const d = today();
  const summary = { days: 0, closed: [], months: [], failed: [], penalty: { xp: 0, gold: 0 }, archived: 0, restored: [], healed: [] };

  // 1. Consertos (gravados antes, para o resto já enxergar os dados certos).
  const fix = repairBatch(P(), d);
  if (fix.batch.length) await personal.saveMany(fix.batch);
  if (fix.drop.length) await personal.removeMany(fix.drop);
  summary.restored = fix.restored;

  const S = P();
  const last = S.prefs.lastDay;
  const batch = [];
  const fresh = new Map(); // notas fechadas agora (ainda não estão na fotografia)

  if (last && last < d) {
    let day = last < addDays(d, -MAX_DAYS) ? addDays(d, -MAX_DAYS) : last;
    const running = { xp: S.money.xp, gold: S.money.gold, level: S.money.level };
    const punish = S.prefs.punishments !== false;
    // A vista enxerga o que é decidido agora (falhas, arquivadas e proteções do Congelamento
    // Automático), ainda fora da fotografia, para a nota do dia e para os dias seguintes.
    const view = { ...S, hlogMap: new Map(S.hlogMap), task: [...S.task] };
    const put = (t) => (view.task[view.task.findIndex((x) => x.id === t.id)] = t);
    let autoLeft = S.money.items.autoFreeze || 0;
    while (day < d) {
      for (const t of S.task) {
        if (t.done || t.failed || t.archived || t.due !== day) continue;
        if (t.kind === 'routine') {
          batch.push({ type: 'task', id: t.id, data: { ...strip(t), archived: true } });
          put({ ...t, archived: true });
          summary.archived++;
          continue;
        }
        // Repetida (modelo Todoist): continua aberta em Atrasadas como ocorrência única (nunca
        // gera cópia duplicada enquanto a anterior estiver aberta), mas registra a punição uma vez.
        if (!t.recurrence) {
          batch.push({ type: 'task', id: t.id, data: { ...strip(t), failed: true, failedOn: day } });
          put({ ...t, failed: true, failedOn: day });
        }
        summary.failed.push(t);
        if (punish && t.kind !== 'bonus' && !personal.get(`ev_fail_${t.id}`)) {
          const p = penaltyFor(t, { money: running });
          if (p.xp || p.gold) {
            running.xp += p.xp;
            running.gold += p.gold;
            summary.penalty.xp += p.xp;
            summary.penalty.gold += p.gold;
            batch.push({ type: 'ev', id: `ev_fail_${t.id}`, data: { kind: 'fail', ref: t.id, date: day, xp: p.xp, gold: p.gold } });
          }
        }
      }
      // Congelamento Automático: protege os hábitos em sequência que ficaram por fazer. Um item por dia.
      if (autoLeft > 0 && !personal.get(`ev_af_${day}`)) {
        const saved = autoFreezeTargets(view, day);
        if (saved.length) {
          autoLeft--;
          batch.push({ type: 'ev', id: `ev_af_${day}`, data: { kind: 'use', ref: `autoFreeze:${day}`, date: day, items: { autoFreeze: -1 } } });
          for (const h of saved) {
            const prev = view.hlogMap.get(`${h.id}|${day}`);
            const data = { habitId: h.id, date: day, count: prev?.count || 0, mod: 'autoFreeze' };
            batch.push({ type: 'hlog', id: `hl_${h.id}_${day}`, data });
            view.hlogMap.set(`${h.id}|${day}`, { id: `hl_${h.id}_${day}`, ...data });
          }
          summary.autoFreeze = [...(summary.autoFreeze || []), { day, habits: saved.map((h) => h.title || h.name || 'Hábito') }];
        }
      }
      // IPL do dia (ver core/ipl.js): partes ponderadas, só as que se aplicam ao seu uso.
      const rec = dayRecord(view, day);
      if (!personal.get(`sc_${day}`)) {
        batch.push({ type: 'score', id: `sc_${day}`, data: rec });
        fresh.set(day, rec);
      }
      summary.closed.push(day);
      summary.days++;
      day = addDays(day, 1);
    }
    // Congelamento de Ofensiva: dias perdidos com a ofensiva em andamento gastam um (até acabar).
    const sf = S.money.items.streakFreeze || 0;
    if (sf > 0 && summary.closed.length) {
      const fz = freezeBatch(view, summary.closed, sf, d);
      batch.push(...fz.batch);
      if (fz.frozen.length) summary.streakFrozen = fz.frozen;
    }
    // Virada do mês: fecha os meses que terminaram (média do IPL e os números do mês).
    const freshMonths = new Map();
    for (let ym = ymOf(last); ym < ymOf(d); ym = addMonths(ym, 1)) {
      if (personal.get(`mo_${ym}`)) continue;
      const rec = monthRecord(S, ym, fresh);
      if (!rec) continue;
      batch.push({ type: 'month', id: `mo_${ym}`, data: rec });
      freshMonths.set(ym, rec);
      summary.months.push(ym);
    }
    // Virada do ano: o resumão, com o IPL do ano pela média dos meses.
    for (let y = Number(last.slice(0, 4)); y < Number(d.slice(0, 4)); y++) {
      if (personal.get(`yr_${y}`)) continue;
      const rec = yearRecord(S, y, freshMonths, fresh);
      if (!rec) continue;
      batch.push({ type: 'year', id: `yr_${y}`, data: rec });
      (summary.years ||= []).push(y);
    }
  }

  batch.push(...routineBatch(S, d));
  if (last !== d) batch.push({ type: 'prefs', id: 'prefs', data: { ...strip(personal.get('prefs') || {}), lastDay: d } });
  if (batch.length) await personal.saveMany(batch);

  // 2. Notas que já estavam fechadas: se os fatos mudaram depois (tarefa concluída em outro aparelho
  // chegou atrasada, falha desfeita, prazo adiado), refaz a nota do dia, do mês e do ano.
  summary.healed = await healScores(fresh);
  return summary;
}

async function healScores(skip = new Map()) {
  const S = P();
  const d = today();
  const changed = new Map();
  for (let i = HEAL_DAYS; i >= 1; i--) {
    const day = addDays(d, -i);
    if (skip.has(day)) continue;
    const old = personal.get(`sc_${day}`);
    if (!old || old.v !== 2) continue;
    const rec = dayRecord(S, day);
    if (sameFacts(old, rec)) continue;
    changed.set(day, rec);
  }
  if (!changed.size) return [];
  const batch = [...changed].map(([day, rec]) => ({ type: 'score', id: `sc_${day}`, data: { ...strip(personal.get(`sc_${day}`)), ...rec, healed: true } }));
  const months = new Map();
  for (const ym of new Set([...changed.keys()].map(ymOf))) {
    if (!personal.get(`mo_${ym}`)) continue;
    const rec = monthRecord(S, ym, changed);
    if (rec) {
      months.set(ym, rec);
      batch.push({ type: 'month', id: `mo_${ym}`, data: rec });
    }
  }
  for (const y of new Set([...months.keys()].map((ym) => Number(ym.slice(0, 4))))) {
    if (!personal.get(`yr_${y}`)) continue;
    const rec = yearRecord(S, y, months, changed);
    if (rec) batch.push({ type: 'year', id: `yr_${y}`, data: rec });
  }
  await personal.saveMany(batch);
  return [...changed.keys()];
}

// Só as rotinas de hoje (quando a virada fica adiada por falta de conexão).
export async function ensureRoutines() {
  const b = routineBatch(P(), today());
  if (b.length) await personal.saveMany(b);
}

// Fechamento de um mês: IPL médio, melhor dia e os totais.
export function monthRecord(S, ym, fresh = new Map()) {
  const byDay = new Map(S.score.filter((x) => x.date && ymOf(x.date) === ym).map((x) => [x.date, x]));
  for (const [k, v] of fresh) if (ymOf(k) === ym) byDay.set(k, v);
  const scored = [...byDay.values()].filter((x) => x.score != null);
  const evs = S.ev.filter((e) => e.date && ymOf(e.date) === ym && e.kind !== 'import');
  const tasksDone = S.task.filter((t) => t.done && t.doneAt && ymOf(doneDay(t)) === ym).length;
  if (!scored.length && !tasksDone && !evs.length) return null;
  const score = scored.length ? Math.round(scored.reduce((a, x) => a + x.score, 0) / scored.length) : null;
  const best = scored.reduce((a, x) => (!a || x.score > a.score ? x : a), null);
  let hd = 0;
  let ht = 0;
  for (const x of byDay.values()) {
    hd += x.habitsDone || 0;
    ht += x.habitsTotal ?? x.habitsDone ?? 0;
  }
  const pos = (k) => evs.reduce((a, e) => a + Math.max(0, e[k] || 0), 0);
  const neg = (k) => evs.reduce((a, e) => a + Math.min(0, e[k] || 0), 0);
  return {
    month: ym,
    score,
    grade: score == null ? null : grade(score),
    days: scored.length,
    tasksDone,
    failed: S.task.filter((t) => t.failed && t.due && ymOf(t.due) === ym).length,
    habitsDone: hd,
    habitsTotal: ht,
    xp: pos('xp'),
    xpLost: neg('xp'),
    gold: pos('gold'),
    goldLost: neg('gold'),
    focusSec: evs.filter((e) => e.kind === 'focus').reduce((a, e) => a + (e.focusSec || 0), 0),
    best: best ? { date: best.date, score: best.score } : null,
  };
}

// Hábitos programados para o dia, não cumpridos nem protegidos, que vinham numa sequência
// (o dia programado anterior foi cumprido ou protegido). São os que o Congelamento Automático salva.
export function autoFreezeTargets(S, day) {
  const out = [];
  const done = (h, d) => {
    const l = S.hlogMap.get(`${h.id}|${d}`);
    return (l?.count || 0) >= (h.goal || 1) || !!l?.mod;
  };
  for (const h of S.habit) {
    if (h.archived || (h.createdDay && h.createdDay > day)) continue;
    const days = h.days || HABIT_DAYS_ALL;
    if (!days.includes(weekday(day)) || done(h, day)) continue;
    for (let i = 1; i <= 7; i++) {
      const p = addDays(day, -i);
      if (h.createdDay && p < h.createdDay) break;
      if (!days.includes(weekday(p))) continue;
      if (done(h, p)) out.push(h);
      break;
    }
  }
  return out;
}

// Resumo do ano: soma dos meses e o IPL do ano como a média das notas dos meses (cada mês pesa
// igual, tenha 10 ou 31 dias avaliados). Meses ainda sem registro são calculados na hora.
export function yearRecord(S, year, freshMonths = new Map(), fresh = new Map()) {
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const ym = `${year}-${String(m).padStart(2, '0')}`;
    const rec = freshMonths.get(ym) || S.month.find((x) => x.month === ym && x.days != null) || S.month.find((x) => x.month === ym) || monthRecord(S, ym, fresh);
    if (rec) months.push({ ...rec, month: ym });
  }
  if (!months.length) return null;
  const scored = months.filter((x) => x.score != null);
  const score = scored.length ? Math.round(scored.reduce((a, x) => a + x.score, 0) / scored.length) : null;
  const add = (k) => months.reduce((a, x) => a + (x[k] || 0), 0);
  const top = (arr, f) => arr.reduce((a, x) => (!a || f(x) > f(a) ? x : a), null);
  const bestMonth = top(scored, (x) => x.score);
  const worstMonth = top(scored, (x) => -x.score);
  const bestDay = top(months.filter((x) => x.best), (x) => x.best.score)?.best || null;
  return {
    year,
    score,
    grade: score == null ? null : grade(score),
    months: months.map((x) => ({ month: x.month, score: x.score ?? null, grade: x.grade || (x.score != null ? grade(x.score) : null), tasksDone: x.tasksDone || 0 })),
    days: add('days'),
    tasksDone: add('tasksDone'),
    failed: add('failed'),
    habitsDone: add('habitsDone'),
    habitsTotal: add('habitsTotal'),
    xp: add('xp'),
    xpLost: add('xpLost'),
    gold: add('gold'),
    goldLost: add('goldLost'),
    focusSec: add('focusSec'),
    bestMonth: bestMonth ? { month: bestMonth.month, score: bestMonth.score } : null,
    worstMonth: worstMonth && worstMonth !== bestMonth ? { month: worstMonth.month, score: worstMonth.score } : null,
    bestDay,
  };
}

// Hábitos feitos e perdidos num dia (perdido = era dia do hábito, não bateu a meta e não estava protegido).
export function habitsOnDay(S, day) {
  let done = 0;
  let missed = 0;
  const wd = weekday(day);
  for (const h of S.habit) {
    if (h.archived || (h.createdDay && h.createdDay > day)) continue;
    if (!(h.days || HABIT_DAYS_ALL).includes(wd)) continue;
    const log = S.hlogMap.get(`${h.id}|${day}`);
    if ((log?.count || 0) >= (h.goal || 1)) done++;
    else if (!log?.mod) missed++;
  }
  return { done, missed };
}
