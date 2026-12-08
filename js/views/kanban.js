// Quadro Kanban (Lida Essential): visualização de tarefas por status
// (Backlog, Fazendo, Em análise, Concluído, Rejeitado) com arrastar-e-soltar no desktop
// e troca rápida de status por toque no celular.
import { P, app } from '../state.js';
import { KANBAN_STATUSES, taskStatus, setTaskStatus, byPriority, addTask, doneDay } from '../core/tasks.js';
import { PRIORITIES } from '../core/model.js';
import { today } from '../lib/clock.js';
import { esc, fmtDateHuman, fmtTime, addDays, norm, plural } from '../lib/util.js';
import { icon, toast, promptDialog } from '../ui/ui.js';
import { play } from '../core/sound.js';
import { haptic } from '../ui/haptics.js';
import { openTask, editTask } from './tasks.js';

const PRIORITY = Object.fromEntries(PRIORITIES.map((p) => [p.id, p]));

let filterProj = 'all'; // 'all' | 'none' | <projectId>
let filterQuery = '';
let showAllDone = false;

function filterTasks(S) {
  const q = norm(filterQuery);
  const cutoff = addDays(today(), -14);
  return S.task.filter((t) => {
    if (t.archived || t.kind === 'routine') return false;
    if (filterProj === 'none' && t.projectId) return false;
    if (filterProj !== 'all' && filterProj !== 'none' && t.projectId !== filterProj) return false;
    if (q) {
      const proj = t.projectId ? S.byId.get(t.projectId)?.name || '' : '';
      const hay = norm(`${t.title || ''} ${t.notes || ''} ${proj}`);
      if (!hay.includes(q)) return false;
    }
    const st = taskStatus(t);
    if (st === 'done' && !showAllDone) {
      const dd = doneDay(t);
      if (dd && dd < cutoff) return false;
    }
    return true;
  });
}

function cardHtml(S, t, stId) {
  const d = today();
  const pr = PRIORITY[t.priority];
  const proj = t.projectId ? S.byId.get(t.projectId) : null;
  const subs = t.subtasks || [];
  const subsDone = subs.filter((s) => s.done).length;
  const late = t.due && t.due < d && stId !== 'done' && stId !== 'rejected';
  const tags = (t.tags || []).map((id) => S.byId.get(id)).filter(Boolean);

  return `<article class="kb-card${stId === 'done' ? ' is-done' : ''}${stId === 'rejected' ? ' is-rej' : ''}" draggable="true" data-kb-card="${esc(t.id)}" data-p="${esc(t.priority || 'P4')}">
    <div class="kb-card-top" data-kb-open="${esc(t.id)}" role="button" tabindex="0">
      <div class="kb-title">${esc(t.title)}</div>
      <div class="kb-meta">
        ${pr && pr.id !== 'P4' ? `<span class="kb-prio" style="--tone:var(--${pr.tone})">${esc(pr.short)}</span>` : ''}
        ${t.due ? `<span class="kb-due${late ? ' late' : ''}">${icon('today', 'sm')}${esc(fmtDateHuman(t.due))}${t.time ? ` ${esc(fmtTime(t.time))}` : ''}</span>` : ''}
        ${subs.length ? `<span class="kb-sub">${icon('check', 'sm')}${subsDone}/${subs.length}</span>` : ''}
        ${proj ? `<span class="kb-proj"><i class="dot" style="--c:${esc(proj.color || 'var(--accent)')}"></i>${esc(proj.name)}</span>` : ''}
        ${tags.slice(0, 2).map((g) => `<span class="kb-tag" style="--c:${esc(g.color || 'var(--dim)')}">@${esc(g.name)}</span>`).join('')}
      </div>
    </div>
    <div class="kb-card-foot">
      <select class="kb-sel" data-kb-move="${esc(t.id)}" aria-label="Mover status da tarefa">
        ${KANBAN_STATUSES.map((s) => `<option value="${s.id}"${s.id === stId ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}
      </select>
      <button type="button" class="icon-btn kb-edit" data-kb-edit="${esc(t.id)}" aria-label="Editar tarefa" title="Editar">${icon('edit', 'sm')}</button>
    </div>
  </article>`;
}

export const kanbanView = {
  title: 'Quadro',
  sub() {
    const S = P();
    const active = S.task.filter((t) => !t.archived && t.kind !== 'routine' && !t.done && t.status !== 'rejected').length;
    return active ? `${plural(active, 'tarefa ativa', 'tarefas ativas')}` : 'Organize suas tarefas por etapa';
  },
  render(el) {
    const S = P();
    const list = filterTasks(S);
    const cols = Object.fromEntries(KANBAN_STATUSES.map((s) => [s.id, []]));
    for (const t of list) cols[taskStatus(t)].push(t);
    for (const s of KANBAN_STATUSES) {
      if (s.id === 'done') cols[s.id].sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
      else if (s.id === 'rejected') cols[s.id].sort((a, b) => (b.rejectedAt || b._ua || 0) - (a.rejectedAt || a._ua || 0));
      else cols[s.id].sort(byPriority);
    }

    const projects = S.project.filter((p) => !p.archived).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    el.innerHTML = `
      <div class="kb-bar">
        <label class="kb-search">
          ${icon('search', 'sm')}
          <input type="search" value="${esc(filterQuery)}" placeholder="Filtrar tarefas…" data-kb-q aria-label="Filtrar tarefas no quadro">
        </label>
        <select class="kb-proj-sel" data-kb-proj aria-label="Filtrar por projeto">
          <option value="all"${filterProj === 'all' ? ' selected' : ''}>Todos os projetos</option>
          <option value="none"${filterProj === 'none' ? ' selected' : ''}>Sem projeto</option>
          ${projects.map((p) => `<option value="${esc(p.id)}"${filterProj === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
        <button type="button" class="chip${showAllDone ? ' on' : ''}" data-kb-alldone title="Mostrar todas as tarefas concluídas ou apenas os últimos 14 dias">${showAllDone ? 'Concluídas: todas' : 'Concluídas: 14 dias'}</button>
      </div>
      <div class="kb-board" data-kb-board>
        ${KANBAN_STATUSES.map((col) => {
          const items = cols[col.id];
          return `<section class="kb-col" data-kb-col="${col.id}">
            <header class="kb-col-head">
              <span class="kb-dot" data-tone="${col.tone}" aria-hidden="true"></span>
              <h2>${esc(col.label)}</h2>
              <span class="kb-count">${items.length}</span>
              ${col.id !== 'done' && col.id !== 'rejected' ? `<button type="button" class="icon-btn kb-add" data-kb-add="${col.id}" aria-label="Nova tarefa em ${esc(col.label)}" title="Nova tarefa em ${esc(col.label)}">${icon('plus', 'sm')}</button>` : ''}
            </header>
            <div class="kb-list" data-kb-list="${col.id}">
              ${items.length ? items.map((t) => cardHtml(S, t, col.id)).join('') : `<p class="kb-empty">Nenhuma tarefa</p>`}
            </div>
          </section>`;
        }).join('')}
      </div>`;

    bindKanban(el);
  },
};

function bindKanban(el) {
  const qIn = el.querySelector('[data-kb-q]');
  if (qIn) {
    qIn.oninput = () => {
      filterQuery = qIn.value;
      const pos = qIn.selectionStart;
      kanbanView.render(el);
      const next = el.querySelector('[data-kb-q]');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    };
  }
  el.querySelector('[data-kb-proj]')?.addEventListener('change', (e) => {
    filterProj = e.target.value;
    kanbanView.render(el);
  });
  el.querySelector('[data-kb-alldone]')?.addEventListener('click', () => {
    showAllDone = !showAllDone;
    kanbanView.render(el);
  });

  const move = async (id, toStatus) => {
    const cur = P().byId.get(id);
    if (!cur || taskStatus(cur) === toStatus) return;
    await setTaskStatus(id, toStatus);
    play(toStatus === 'done' ? 'complete' : 'tick');
    haptic(toStatus === 'done' ? 'done' : 'tick');
    app.refresh();
  };

  el.querySelectorAll('[data-kb-move]').forEach((sel) => {
    sel.onchange = () => move(sel.dataset.kbMove, sel.value);
  });
  el.querySelectorAll('[data-kb-open]').forEach((box) => {
    box.onclick = () => openTask(box.dataset.kbOpen);
    box.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openTask(box.dataset.kbOpen);
      }
    };
  });
  el.querySelectorAll('[data-kb-edit]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      editTask(btn.dataset.kbEdit);
    };
  });
  el.querySelectorAll('[data-kb-add]').forEach((btn) => {
    btn.onclick = async () => {
      const colId = btn.dataset.kbAdd;
      const col = KANBAN_STATUSES.find((s) => s.id === colId);
      const title = await promptDialog(`Nova tarefa em ${col?.label || 'Backlog'}`, { label: 'Título da tarefa', ok: 'Adicionar' });
      if (!title) return;
      const fields = { title, status: colId };
      if (filterProj !== 'all' && filterProj !== 'none') fields.projectId = filterProj;
      await addTask(fields);
      play('tick');
      haptic('tick');
      toast(`Adicionada em ${col?.label || 'Backlog'}.`);
      app.refresh();
    };
  });

  // Arrastar e soltar entre colunas (Desktop / Web).
  let dragId = null;
  el.querySelectorAll('[data-kb-card]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      dragId = card.dataset.kbCard;
      card.classList.add('dragging');
      e.dataTransfer?.setData('text/plain', dragId);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragend', () => {
      dragId = null;
      card.classList.remove('dragging');
      el.querySelectorAll('.kb-col.drop-on').forEach((c) => c.classList.remove('drop-on'));
    });
  });
  el.querySelectorAll('[data-kb-col]').forEach((col) => {
    col.addEventListener('dragover', (e) => {
      if (!dragId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      col.classList.add('drop-on');
    });
    col.addEventListener('dragleave', (e) => {
      if (!col.contains(e.relatedTarget)) col.classList.remove('drop-on');
    });
    col.addEventListener('drop', (e) => {
      e.preventDefault();
      col.classList.remove('drop-on');
      const id = dragId || e.dataTransfer?.getData('text/plain');
      if (id) move(id, col.dataset.kbCol);
    });
  });
}
