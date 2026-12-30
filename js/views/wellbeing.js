// Bem-estar Digital & Controle Hardened (acessível direto em Ajustes > Bem-estar).
import {
  loadWellbeingRules, saveWellbeingRules, loadHardening, saveHardening,
  loadTimeControlPrefs, saveTimeControlPrefs,
  loadProtectedBankApps, saveProtectedBankApps,
  disableAccessibilityForBanking, removeDeviceAdmin,
  defaultRule, isStrictActive, formatDuration, getUsageStats, getGuardStatus,
  openPermissionSettings, previewDimming,
} from '../core/wellbeing.js';
import { listInstalledApps } from '../core/launcher-apps.js';
import { esc } from '../lib/util.js';
import { icon, sheet, toast, bar } from '../ui/ui.js';
import { isNative, plugin } from '../native.js';

const TC_MODES = [
  ['elapsed', 'Minutos no app'],
  ['remaining', 'Tempo restante'],
  ['until_dim', 'Até escurecer'],
  ['hidden', 'Oculto'],
];

export const wellbeingView = {
  title: 'Bem-estar e Limites',
  sub: () => 'Controle hardened',
  async render(el) {
    let rules = loadWellbeingRules();
    let hardening = loadHardening();
    let tc = loadTimeControlPrefs();
    let stats = { totalMs: 0, apps: [] };
    let guard = {};

    const paint = () => {
      const strict = isStrictActive(hardening);
      const strictLeft = strict ? formatDuration(Math.floor((hardening.strictModeUntil - Date.now()) / 1000)) : '';
      const totalSec = Math.floor((stats.totalMs || 0) / 1000);

      el.innerHTML = `
        <section class="card wb-hero">
          <div class="grow">
            <small class="muted">Tempo de tela hoje</small>
            <div class="wb-big">${totalSec ? formatDuration(totalSec) : '0min'}</div>
          </div>
          <button type="button" class="btn small ghost" data-wb-test-dim>${icon('eyeOff', 'sm')}Testar escurecer</button>
        </section>

        <section class="set-group">
          <h2>Compatibilidade com Bancos e Pix</h2>
          <div class="set-list">
            <div class="set-row">
              ${icon('shieldLock')}
              <span class="grow">Escudo automático de bancos<small>Desliga overlays e leitura de tela em BTG, Bradesco, Nubank, Itaú, BB, Inter, Santander, Caixa, carteiras e Pix</small></span>
              <span class="badge pos">${guard.bankSafeModeActive ? 'Modo Bancos' : 'Ativo'}</span>
            </div>
            ${guard.accessibility
              ? `<button type="button" class="set-row" data-wb-bank-safe>${icon('check')}<span class="grow">Modo Compatível com Bancos<small>Desativa a Acessibilidade em 1 toque e mantém a Dynamic Island e o escurecimento ativos via Acesso de uso</small></span><span class="badge">Ativar</span></button>`
              : guard.bankSafeModeActive
                ? `<div class="set-row">${icon('check')}<span class="grow">Modo Compatível com Bancos ativo<small>Acessibilidade desligada — sem alerta de risco no BTG, Bradesco e Pix</small></span><span class="badge pos">OK</span></div>`
                : ''
            }
            <button type="button" class="set-row" data-wb-bank-apps>${icon('apps')}<span class="grow">Apps bancários protegidos extras<small>Adicione cooperativas ou bancos regionais fora da lista automática</small></span>${icon('right', 'sm')}</button>
            ${guard.deviceAdmin
              ? `<button type="button" class="set-row" data-wb-rm-admin>${icon('lock')}<span class="grow">Desativar Administrador do dispositivo<small>Alguns apps bancários também checam esta permissão</small></span><span class="badge">Desativar</span></button>`
              : ''
            }
          </div>
        </section>

        <section class="set-group">
          <h2>Permissões (Galaxy S10e · One UI)</h2>
          <div class="set-list">
            ${permRow('defaultLauncher', 'Launcher padrão', 'Tela inicial do Android', guard.isDefaultLauncher)}
            ${permRow('battery', 'Sem restrições de bateria', 'Impede a One UI de encerrar o serviço', guard.batteryUnrestricted)}
            ${permRow('usage', 'Acesso de uso', 'Métricas de tempo de tela', guard.usageAccess)}
            ${permRow('overlay', 'Sobrepor a outros apps', 'Escurecimento gradual da tela', guard.overlay)}
            ${permRow('accessibility', 'Acessibilidade (opcional)', 'Desative se seu banco alertar sobre Pix', guard.accessibility)}
            ${permRow('admin', 'Administrador do dispositivo', 'Dificulta desinstalação', guard.deviceAdmin)}
            ${permRow('microphone', 'Microfone', 'Criar tarefas por voz', guard.microphone)}
            ${permRow('calendar', 'Calendário nativo', 'Google, Samsung e Outlook', guard.calendar)}
          </div>
        </section>

        <section class="set-group">
          <div class="block-head">
            <h2>Regras e escurecimento</h2>
            <button type="button" class="btn small primary" data-wb-add>${icon('plus')}Regra</button>
          </div>
          ${!rules.length
            ? '<p class="hint">Escolha um app para escurecer lentamente a tela antes do bloqueio.</p>'
            : `<div class="set-list">${rules
                .map(
                  (r) => `<button type="button" class="set-row" data-wb-rule="${esc(r.packageName)}">
                    ${icon(r.dimEnabled ? 'eyeOff' : 'shieldLock')}
                    <span class="grow">${esc(r.label || r.packageName)}
                      <small>${r.dailyLimitMin}m/dia · ${r.sessionLimitMin}m/sessão · escurece ${r.dimDurationSec}s → bloqueia ${r.cooldownMin}m${r.schedules?.length ? ` · ${esc(r.schedules[0].start)}–${esc(r.schedules[0].end)}` : ''}</small>
                    </span>
                    ${icon('right', 'sm')}
                  </button>`,
                )
                .join('')}</div>`
          }
        </section>

        <section class="set-group">
          <h2>Controle de Tempo (Barra Superior)</h2>
          <div class="set-list">
            <label class="set-row">${icon('timer')}<span class="grow">Ativar ilha de Controle de Tempo<small>Canto superior esquerdo da barra de status (sem cobrir o relógio)</small></span><span class="toggle"><input type="checkbox" data-tc-on${tc.enabled ? ' checked' : ''}><i></i></span></label>
            <div class="set-row"><span class="grow">Exibição padrão nos apps<small>Você também pode personalizar por aplicativo</small></span><select data-tc-mode aria-label="Exibição padrão">${TC_MODES.map(([k, l]) => `<option value="${k}"${tc.defaultDisplayMode === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
            <label class="set-row">${icon('info')}<span class="grow">Resumo ao entrar no app<small>Expande rapidamente mostrando o limite da sessão e escurecimento</small></span><span class="toggle"><input type="checkbox" data-tc-entry${tc.showEntrySummary ? ' checked' : ''}><i></i></span></label>
            <label class="set-row">${icon('upcoming')}<span class="grow">Avisar tarefas agendadas<small>Expande no horário marcado com nome e ações rápidas</small></span><span class="toggle"><input type="checkbox" data-tc-tasks${tc.showTaskAlerts ? ' checked' : ''}><i></i></span></label>
            <label class="set-row">${icon('bell')}<span class="grow">Canal padrão de notificações do Lida<small>Água, ofensiva, foco e timers ao vivo com swipe horizontal</small></span><span class="toggle"><input type="checkbox" data-tc-notif${tc.useAsNotificationChannel ? ' checked' : ''}><i></i></span></label>
          </div>
        </section>

        <section class="set-group">
          <h2>Hardening anti-burla</h2>
          <div class="set-list">
            <div class="set-row">${icon('shieldLock')}<span class="grow">Filtro permanente de conteúdo adulto<small>Bloqueio embutido e inalterável (WhatsApp e YouTube são isentos)</small></span><span class="badge pos">Ativo</span></div>
            <label class="set-row">${icon('shieldLock')}<span class="grow">Guardar Configurações/Acessibilidade<small>Protege contra desativar durante bloqueio</small></span><span class="toggle"><input type="checkbox" data-h-guard${hardening.blockSettingsGuard ? ' checked' : ''}><i></i></span></label>
            <label class="set-row">${icon('lock')}<span class="grow">Fricção ao editar (${hardening.editFrictionSec}s)<small>Pausa consciente antes de relaxar regras</small></span><span class="toggle"><input type="checkbox" data-h-fric${hardening.editFrictionSec > 0 ? ' checked' : ''}><i></i></span></label>
            <div class="set-row">
              <span class="grow"><b>Modo Estrito</b><small>${strict ? `Ativo por mais ${strictLeft}` : 'Impede afrouxar regras'}</small></span>
              ${strict ? '<span class="muted">Ativo</span>' : `<div class="wb-strict-btns"><button type="button" class="btn small ghost" data-strict="1">1h</button><button type="button" class="btn small ghost" data-strict="4">4h</button><button type="button" class="btn small ghost" data-strict="24">24h</button></div>`}
            </div>
          </div>
        </section>

        ${stats.apps?.length
          ? `<section class="set-group"><h2>Mais usados hoje</h2><div class="wb-stats">
              ${stats.apps.slice(0, 8).map((a) => `<div class="wb-stat-row"><div class="wb-stat-top"><span>${esc(a.label || a.packageName)}</span><small>${formatDuration(Math.floor((a.totalMs || 0) / 1000))}</small></div>${bar(a.totalMs / (stats.apps[0]?.totalMs || 1), { cls: 'thin', label: a.label })}</div>`).join('')}
            </div></section>`
          : ''
        }`;

      el.querySelector('[data-wb-test-dim]').onclick = async () => {
        if (!isNative()) return toast('Disponível no APK Android.');
        const res = await previewDimming(8);
        if (!res?.accessibilityEnabled && !res?.overlayGranted) return toast('Ative Sobrepor a outros apps ou Acessibilidade primeiro.');
        toast('Escurecimento de teste iniciado (8s).');
      };
      el.querySelector('[data-wb-bank-safe]')?.addEventListener('click', async () => {
        if (!isNative()) return toast('Disponível no APK Android.');
        const res = await disableAccessibilityForBanking();
        if (res?.ok) {
          toast('Acessibilidade desativada! Modo Compatível com Bancos ativo.');
          setTimeout(refreshGuard, 400);
        } else if (res?.reason === 'strict') {
          toast('Modo Estrito ativo.');
        } else {
          await openPermissionSettings('accessibility');
        }
      });
      el.querySelector('[data-wb-rm-admin]')?.addEventListener('click', async () => {
        if (!isNative()) return toast('Disponível no APK Android.');
        const res = await removeDeviceAdmin();
        if (res?.ok) {
          toast('Administrador do dispositivo desativado.');
          setTimeout(refreshGuard, 400);
        } else if (res?.reason === 'strict') {
          toast('Modo Estrito ativo.');
        } else {
          await openPermissionSettings('admin');
        }
      });
      el.querySelector('[data-wb-bank-apps]')?.addEventListener('click', () => openBankAppsSheet());
      el.querySelectorAll('[data-perm]').forEach((b) => {
        b.onclick = async () => {
          if (!isNative()) return toast('Disponível no APK Android.');
          await openPermissionSettings(b.dataset.perm);
          setTimeout(refreshGuard, 350);
          setTimeout(refreshGuard, 1000);
        };
      });
      el.querySelector('[data-tc-on]')?.addEventListener('change', (e) => { tc = saveTimeControlPrefs({ enabled: e.target.checked }); });
      el.querySelector('[data-tc-mode]')?.addEventListener('change', (e) => { tc = saveTimeControlPrefs({ defaultDisplayMode: e.target.value }); });
      el.querySelector('[data-tc-entry]')?.addEventListener('change', (e) => { tc = saveTimeControlPrefs({ showEntrySummary: e.target.checked }); });
      el.querySelector('[data-tc-tasks]')?.addEventListener('change', (e) => { tc = saveTimeControlPrefs({ showTaskAlerts: e.target.checked }); });
      el.querySelector('[data-tc-notif]')?.addEventListener('change', (e) => { tc = saveTimeControlPrefs({ useAsNotificationChannel: e.target.checked }); });
      el.querySelector('[data-wb-add]').onclick = () => addRuleSheet(rules, (next) => { rules = saveWellbeingRules(next); paint(); });
      el.querySelectorAll('[data-wb-rule]').forEach((b) => {
        b.onclick = () => {
          const rule = rules.find((r) => r.packageName === b.dataset.wbRule);
          if (rule) guardedEdit(hardening, () => editRuleSheet(rule, rules, (next) => { rules = saveWellbeingRules(next); paint(); }));
        };
      });
      el.querySelector('[data-h-guard]').onchange = (e) => {
        if (!e.target.checked && isStrictActive(hardening)) { e.target.checked = true; return toast('Modo Estrito ativo.'); }
        hardening = saveHardening({ ...hardening, blockSettingsGuard: e.target.checked });
      };
      el.querySelector('[data-h-fric]').onchange = (e) => {
        if (!e.target.checked && isStrictActive(hardening)) { e.target.checked = true; return toast('Modo Estrito ativo.'); }
        hardening = saveHardening({ ...hardening, editFrictionSec: e.target.checked ? 20 : 0 });
        paint();
      };
      el.querySelectorAll('[data-strict]').forEach((b) => {
        b.onclick = () => {
          const hrs = Number(b.dataset.strict);
          hardening = saveHardening({ ...hardening, strictModeUntil: Date.now() + hrs * 3600000 });
          toast(`Modo Estrito ativado por ${hrs}h.`);
          paint();
        };
      });
    };

    const refreshGuard = async () => {
      if (!isNative() || !el.isConnected) return;
      try {
        const next = await getGuardStatus();
        if (JSON.stringify(next) !== JSON.stringify(guard)) {
          guard = next;
          if (el.isConnected) paint();
        }
      } catch { /* ignora */ }
    };
    paint();
    if (isNative()) {
      [stats, guard] = await Promise.all([getUsageStats({ days: 1 }), getGuardStatus()]);
      if (el.isConnected) paint();
      const onVis = () => {
        if (!el.isConnected) {
          document.removeEventListener('visibilitychange', onVis);
          window.removeEventListener('focus', refreshGuard);
          clearInterval(poll);
          return;
        }
        if (document.visibilityState === 'visible') refreshGuard();
      };
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('focus', refreshGuard);
      plugin('App')?.addListener?.('resume', refreshGuard).catch(() => {});
      const poll = setInterval(() => { if (!el.isConnected) clearInterval(poll); else refreshGuard(); }, 1200);
    }
  },
};

function permRow(kind, title, sub, ok) {
  return `<button type="button" class="set-row" data-perm="${kind}">
    ${icon(ok ? 'check' : 'info')}
    <span class="grow">${esc(title)}<small>${esc(sub)}</small></span>
    <span class="badge${ok ? ' pos' : ''}">${ok ? 'OK' : 'Ativar'}</span>
  </button>`;
}

function guardedEdit(hardening, onUnlock) {
  if (isStrictActive(hardening)) return toast('Modo Estrito ativo.');
  const wait = Number(hardening.editFrictionSec) || 0;
  if (wait <= 0) return onUnlock();
  let left = wait;
  let timer = 0;
  const phrase = hardening.frictionPhrase || 'Escolho conscientemente relaxar este limite';
  sheet({
    title: 'Pausa consciente',
    body: `<p class="hint">Aguarde <b data-w>${left}s</b> e digite:</p><p class="wb-phrase">${esc(phrase)}</p><input type="text" class="wb-inp" data-p autocomplete="off"><div class="sheet-actions"><span></span><button type="button" class="btn primary" data-go disabled>Continuar</button></div>`,
    onMount(sEl, close) {
      const go = sEl.querySelector('[data-go]');
      const inp = sEl.querySelector('[data-p]');
      const w = sEl.querySelector('[data-w]');
      const check = () => { go.disabled = left > 0 || inp.value.trim().toLowerCase() !== phrase.toLowerCase(); };
      timer = setInterval(() => { left = Math.max(0, left - 1); w.textContent = `${left}s`; check(); if (left === 0) clearInterval(timer); }, 1000);
      inp.oninput = check;
      go.onclick = () => { clearInterval(timer); close(); onUnlock(); };
    },
    onClose: () => clearInterval(timer),
  });
}

async function addRuleSheet(rules, saveFn) {
  const apps = isNative() ? await listInstalledApps({ includeIcons: false }) : [{ packageName: 'com.instagram.android', label: 'Instagram' }, { packageName: 'com.google.android.youtube', label: 'YouTube' }];
  const avail = apps.filter((a) => !rules.some((r) => r.packageName === a.packageName));
  sheet({
    title: 'Nova regra',
    body: `<input type="search" class="la-search" data-rsearch placeholder="Buscar aplicativo…" aria-label="Buscar aplicativo…"><div class="set-list" data-rlist></div>`,
    onMount(sEl, close) {
      const inp = sEl.querySelector('[data-rsearch]');
      const listEl = sEl.querySelector('[data-rlist]');
      const draw = () => {
        const q = (inp.value || '').trim().toLowerCase();
        const filtered = avail.filter((a) => !q || (a.label || '').toLowerCase().includes(q) || a.packageName.toLowerCase().includes(q));
        listEl.innerHTML = filtered.length
          ? filtered.map((a) => `<button type="button" class="set-row" data-pick="${esc(a.packageName)}" data-lbl="${esc(a.label)}"><span class="grow">${esc(a.label)}<small>${esc(a.packageName)}</small></span>${icon('plus', 'sm')}</button>`).join('')
          : '<p class="hint">Nenhum app encontrado.</p>';
        listEl.querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => { close(); editRuleSheet(defaultRule(b.dataset.pick, b.dataset.lbl), rules, saveFn, true); }; });
      };
      inp.oninput = draw;
      draw();
    },
  });
}

function editRuleSheet(rule, rules, saveFn, isNew = false) {
  const sch = rule.schedules?.[0] || null;
  sheet({
    title: rule.label || rule.packageName,
    body: `<form class="form" data-rf>
      <label class="field"><span>Limite diário (min)</span><input name="daily" type="number" min="0" max="600" value="${rule.dailyLimitMin}"></label>
      <label class="field"><span>Limite por sessão (min)</span><input name="session" type="number" min="0" max="180" value="${rule.sessionLimitMin}"></label>
      <label class="set-row"><span class="grow">Escurecimento gradual</span><span class="toggle"><input type="checkbox" name="dim"${rule.dimEnabled ? ' checked' : ''}><i></i></span></label>
      <label class="field"><span>Duração do escurecimento (s)</span><input name="dimSec" type="number" min="10" max="300" value="${rule.dimDurationSec}"></label>
      <label class="field"><span>Bloqueio após escurecer (min)</span><input name="cool" type="number" min="1" max="240" value="${rule.cooldownMin}"></label>
      <label class="field"><span>Controle de Tempo neste app</span><select name="dmode">
        <option value="default"${(rule.displayMode || 'default') === 'default' ? ' selected' : ''}>Usar padrão global</option>
        ${TC_MODES.map(([k, l]) => `<option value="${k}"${rule.displayMode === k ? ' selected' : ''}>${l}</option>`).join('')}
      </select></label>
      <label class="set-row"><span class="grow">Bloquear em horário fixo</span><span class="toggle"><input type="checkbox" name="schOn"${sch ? ' checked' : ''}><i></i></span></label>
      <div class="field-row" data-schbox${sch ? '' : ' hidden'}>
        <label class="field"><span>Início do bloqueio</span><input name="schStart" type="time" value="${esc(sch?.start || '23:00')}"></label>
        <label class="field"><span>Fim do bloqueio</span><input name="schEnd" type="time" value="${esc(sch?.end || '07:00')}"></label>
      </div>
      <div class="sheet-actions">${isNew ? '<span></span>' : '<button type="button" class="btn danger ghost" data-rdel>Excluir</button>'}<button class="btn primary">Salvar</button></div>
    </form>`,
    onMount(sEl, close) {
      const f = sEl.querySelector('[data-rf]');
      const schBox = sEl.querySelector('[data-schbox]');
      f.schOn.onchange = () => { schBox.hidden = !f.schOn.checked; };
      sEl.querySelector('[data-rdel]')?.addEventListener('click', () => { saveFn(rules.filter((r) => r.packageName !== rule.packageName)); close(); });
      f.onsubmit = (e) => {
        e.preventDefault();
        const schedules = f.schOn.checked ? [{ start: f.schStart.value || '23:00', end: f.schEnd.value || '07:00', days: [0, 1, 2, 3, 4, 5, 6] }] : [];
        const nextRule = { ...rule, dailyLimitMin: Math.max(0, Number(f.daily.value) || 0), sessionLimitMin: Math.max(0, Number(f.session.value) || 0), dimEnabled: f.dim.checked, dimDurationSec: Math.max(10, Number(f.dimSec.value) || 60), cooldownMin: Math.max(1, Number(f.cool.value) || 15), displayMode: f.dmode.value || 'default', schedules, enabled: true };
        saveFn(isNew ? [...rules, nextRule] : rules.map((r) => (r.packageName === rule.packageName ? nextRule : r)));
        close();
        toast('Regra salva.');
      };
    },
  });
}

async function openBankAppsSheet() {
  let installed = [];
  if (isNative()) {
    installed = await listInstalledApps({ includeIcons: false });
  }
  const selected = new Set(loadProtectedBankApps());
  sheet({
    title: 'Apps bancários protegidos extras',
    body: `<p class="hint" style="margin-bottom:.75rem">BTG, Bradesco, Nubank, Itaú, BB, Inter, Santander, Caixa, PicPay, Mercado Pago e carteiras já ficam protegidos automaticamente. Marque aqui outros bancos ou apps de 2FA.</p>
      <input type="search" class="la-search" data-bs-q placeholder="Buscar aplicativo…">
      <div class="la-picker" data-bs-list></div>
      <div class="sheet-actions"><span></span><button type="button" class="btn primary" data-bs-save>Salvar</button></div>`,
    onMount(sEl, close) {
      const q = sEl.querySelector('[data-bs-q]');
      const listEl = sEl.querySelector('[data-bs-list]');
      const draw = () => {
        const term = (q.value || '').trim().toLowerCase();
        const rows = installed.filter((a) => !term || (a.label || '').toLowerCase().includes(term) || (a.packageName || '').toLowerCase().includes(term));
        if (!rows.length) {
          listEl.innerHTML = `<p class="hint" style="padding:.8rem 0">${isNative() ? 'Nenhum aplicativo encontrado.' : 'Disponível no APK Android.'}</p>`;
          return;
        }
        listEl.innerHTML = rows.slice(0, 80).map((a) => {
          const on = selected.has(a.packageName);
          return `<button type="button" class="la-pick-row${on ? ' added' : ''}" data-bp="${esc(a.packageName)}">
            <span class="grow">${esc(a.label || a.packageName)}<small>${esc(a.packageName)}</small></span>
            <span class="badge${on ? ' pos' : ''}">${on ? 'Protegido' : 'Marcar'}</span>
          </button>`;
        }).join('');
        listEl.querySelectorAll('[data-bp]').forEach((b) => {
          b.onclick = () => {
            const p = b.dataset.bp;
            if (selected.has(p)) selected.delete(p);
            else selected.add(p);
            draw();
          };
        });
      };
      q.oninput = draw;
      sEl.querySelector('[data-bs-save]').onclick = () => {
        saveProtectedBankApps([...selected]);
        close();
        toast('Lista de bancos protegidos atualizada.');
      };
      draw();
    },
  });
}
