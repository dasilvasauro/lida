// Ajustes: conta, aparência, sons, vibração, lembretes e sobre.
import { app, P, personal, displayName, setPref } from '../state.js';
import { THEMES, THEME_ORDER, themeName, isFreeTheme, FONTS, FONT_ORDER, SIZES, applyAppearance, storedAppearance, swatch, storedGlassPrefs, saveGlassPrefs, applyGlassPrefs, WALLPAPER_PRESETS } from '../ui/theme.js';
import { soundPrefs, setSoundPrefs, play, preview, PACKS, PACK_ORDER } from '../core/sound.js';
import { hapticsOn, setHaptics, hapticsSupported, haptic } from '../ui/haptics.js';
import * as notify from '../core/notify.js';
import { isNative, hasPlugin, plugin, call } from '../native.js';
import { googleAvailable } from '../core/cloud.js';
import { esc, fmtInt, fmtDate, plural, LOC } from '../lib/util.js';
import { icon, toast, confirmDialog, promptDialog, sheet, newTag } from '../ui/ui.js';
import { avatar, openAvatar } from './common.js';
import { MODUS, useItemEvent, THEME_PRICES, ownsPack } from '../core/game.js';
import { WD_LETTER, WD_SHORT } from '../lib/util.js';
import { CHANGELOG, KIND_LABEL } from '../core/changelog.js';
import { isDesktop, glassOn, setGlass } from '../desktop.js';
import { openSync, syncRowText } from './sync.js';
import { connectFiles, reconnectFiles, disconnectFiles, anyFilesProvider } from './cloudfiles.js';
import { providerName } from '../core/providers.js';
import { checkUpdate, updaterAvailable } from './update.js';
import { FLAVOR, isLauncher } from '../flavor.js';
import { loadRestPrefs, saveRestPrefs, setRestLock, hasRestLockConfigured, REST_CLOCK_STYLES } from '../core/rest.js';
import { wellbeingView } from './wellbeing.js';
import { openExternal } from '../core/net.js';
import { TONES, TONE_ORDER, MAX_ALARMS, alarmCount, alarmStyle, defaultTone } from '../core/alarms.js';
import { testAlarm, nativeAlarms } from './alarm.js';
import { tr, lang, setLang, LANGS } from '../core/i18n.js';
import { STREAK_GOALS, streakGoal } from '../core/streak.js';
import { createRecovery } from './recovery.js';
import { today } from '../lib/clock.js';
import { b64big } from '../lib/crypto.js';
import { helpQ, openManual } from '../ui/help.js';
import { startTour } from '../ui/tour.js';

const toggle = (name, on, label) => `<span class="toggle"><input type="checkbox" data-${name}${on ? ' checked' : ''} aria-label="${esc(label)}"><i></i></span>`;
// Para linhas que não são <label> (têm outro controle dentro): o próprio botão vira o rótulo.
const toggleL = (name, on, label) => `<label class="toggle"><input type="checkbox" data-${name}${on ? ' checked' : ''} aria-label="${esc(label)}"><i></i></label>`;

function themeOwned(id, S) {
  if (isFreeTheme(id)) return true;
  const u = THEMES[id]?.unlock || {};
  if (u.level && S.money.level >= u.level) return true;
  return (S.walletMeta.themes || []).includes(id);
}
function lockLabel(id) {
  const u = THEMES[id]?.unlock || {};
  if (u.level) return `${icon('lock')}Nível ${u.level}`;
  if (u.shop) return `${icon('coin')}${fmtInt(THEME_PRICES[id] || 0)} na Loja`; // mesmo preço da Loja (core/game.js)
  return '';
}

// Seções dos Ajustes (cada uma é uma página: #ajustes-<chave>).
const CATS = {
  launcher: { name: 'Launcher e visual', icon: 'apps', launcher: true, sub: () => 'Páginas, desfoque, papel de parede e configuração inicial' },
  bemestar: { name: 'Bem-estar e limites', icon: 'shieldLock', launcher: true, sub: () => 'Tempo de uso, escurecimento e proteção contra burlas' },
  descanso: { name: 'Tela de descanso', icon: 'moon', launcher: true, sub: () => 'Cafeína, Always-On e bloqueio independente' },
  voz: { name: 'Voz e dicionário', icon: 'mic', launcher: true, sub: () => 'Atalhos inteligentes e aprendizado ao criar tarefas' },
  conta: { name: 'Conta e sincronização', icon: 'user', sub: () => (app.demo ? 'Modo demo' : `${app.mode === 'cloud' ? 'Conta Google' : app.mode === 'files' ? providerName(app.syncKind) : 'Somente neste aparelho'}${app.rwrap ? '' : ' · falta a chave de recuperação'}`) },
  aparencia: { name: 'Aparência e idioma', icon: 'palette', sub: () => `${themeName(storedAppearance().theme)} · ${FONTS[storedAppearance().font]?.name || ''} · ${LANGS[lang()]}` },
  jogo: { name: 'Jogo', icon: 'trophy', sub: () => 'Estilo de jogo, punições, dias de folga e meta da ofensiva' },
  sons: { name: 'Sons e vibração', icon: 'volume', sub: () => (soundPrefs().on ? 'Sons ligados' : 'Sons desligados') },
  lembretes: { name: 'Lembretes', icon: 'bell', sub: () => (notify.notifyPrefs().on ? 'Ligados' : 'Desligados') },
  alarmes: { name: 'Alarmes', icon: 'timer', sub: (S) => `${alarmCount(S)} de ${MAX_ALARMS} ligados` },
  foco: { name: 'Foco', icon: 'target', sub: () => 'Notificação do foco e relógio flutuante' },
  dados: { name: 'Backup e exportação', icon: 'download', sub: () => 'Backup .lida, planilha (CSV) e JSON' },
  sobre: { name: 'Sobre o Lida', icon: 'info', sub: () => `Versão ${app.version}` },
};

export const settingsView = {
  cat: '',
  get title() {
    return CATS[this.cat]?.name || 'Ajustes';
  },
  sub: () => '',
  render(el) {
    const S = P();
    const ap = storedAppearance();
    const sp = soundPrefs();
    const np = notify.notifyPrefs();
    const name = displayName() || (app.mode === 'cloud' ? 'Sua conta' : 'Você');
    const sub = app.demo ? 'Modo demo: dados de exemplo, só neste navegador' : app.mode === 'cloud' ? app.user?.email || 'Conta Google' : app.mode === 'files' ? `${providerName(app.syncKind)}${app.syncAccount ? ` · ${app.syncAccount}` : ''}` : 'Somente neste aparelho';
    const requirePass = localStorage.getItem('lida.requirePass') === '1';

    const cat = CATS[settingsView.cat] && (!CATS[settingsView.cat].launcher || isLauncher()) ? settingsView.cat : '';
    const gp = isLauncher() ? storedGlassPrefs() : null;
    const rp = isLauncher() ? loadRestPrefs() : null;
    // Índice: o perfil, as seções (cada uma abre a sua página) e sair/bloquear.
    const rows = Object.entries(CATS)
      .filter(([k, c]) => (k !== 'foco' || isNative()) && (!c.launcher || isLauncher()))
      .map(([k, c]) => `<a class="set-row" href="#ajustes-${k}">${icon(c.icon)}<span class="grow">${c.name}<small>${esc(c.sub(S))}</small></span>${icon('right', 'sm')}</a>`)
      .join('');
    el.innerHTML = `
      <div class="set-index" data-setindex${cat ? ' hidden' : ''}>
        <div class="set-list"><div class="set-user"><button type="button" class="av-edit" data-avatar aria-label="Trocar a foto de perfil">${avatar(52)}<i>${icon('edit', 'sm')}</i></button><div class="grow"><b>${esc(name)}</b><span>${esc(sub)}</span></div><button type="button" class="btn small" data-name>${icon('edit')}Nome</button></div></div>
        <div class="set-list">${rows}</div>
        <div class="set-list"><button type="button" class="set-row" data-manual>${icon('help')}<span class="grow">Ajuda e manual<small>Como funciona cada parte do Lida, e o tour de boas-vindas</small></span>${icon('right', 'sm')}</button></div>
        <div class="set-list">
        ${app.demo ? `<button type="button" class="set-row" data-demo>${icon('flask')}<span class="grow">Sair do modo demo<small>Volta para a tela inicial. Os dados de exemplo continuam guardados.</small></span></button>` : ''}
        ${!app.demo ? `<button type="button" class="set-row danger-text" data-exit>${icon(app.mode === 'cloud' ? 'logout' : 'lock')}<span class="grow">${app.mode === 'cloud' ? 'Sair da conta' : 'Bloquear agora'}</span></button>` : ''}
        </div>
      </div>
      ${isLauncher() ? launcherSettingsHtml(gp, rp) : ''}
      <section class="set-group" data-cat="conta"><h2>Conta</h2><div class="set-list">
        ${app.sync ? `<button type="button" class="set-row" data-syncrow>${icon('cloud')}<span class="grow">Sincronização<small>${esc(syncRowText() || '')}</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo && app.mode === 'local' && googleAvailable() ? `<button type="button" class="set-row" data-connect>${icon('cloud')}<span class="grow">Conectar conta Google<small>Sincronize entre aparelhos. Os dados continuam cifrados com a sua senha.</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo && app.mode === 'local' && anyFilesProvider() ? `<button type="button" class="set-row" data-files-connect>${icon('cloud')}<span class="grow">Sincronizar pela sua nuvem<small>Dropbox, OneDrive ou Nextcloud/WebDAV. Os arquivos vão cifrados com a sua senha.</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo && app.mode === 'cloud' && anyFilesProvider() ? `<button type="button" class="set-row" data-files-move>${icon('swap')}<span class="grow">Mover a sincronização para a sua nuvem<small>Sai do servidor do Lida e passa para o seu Dropbox, OneDrive ou Nextcloud.</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo && app.mode === 'files' ? `<button type="button" class="set-row" data-files-manage>${icon('cloud')}<span class="grow">${esc(providerName(app.syncKind))}<small>${app.sync ? `${esc(app.syncAccount || 'Conectado')}${app.sync.getStatus() === 'denied' ? ' · precisa conectar de novo' : ''}` : 'Desconectado neste aparelho: toque para conectar'}</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo ? `<label class="set-row">${icon('lock')}<span class="grow">Pedir senha ao abrir<small>Mais privacidade em aparelhos compartilhados</small></span>${toggle('reqpass', requirePass, 'Pedir senha ao abrir')}</label>
        <button type="button" class="set-row" data-pass>${icon('edit')}<span class="grow">Alterar senha</span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row${app.rwrap ? '' : ' attn'}" data-recovery>${icon('shield')}<span class="grow">Chave de recuperação<small>${app.rwrap ? 'Criada. Se perdeu o código, gere outro (o anterior deixa de valer)' : 'Ainda não criada: sem ela, esquecer a senha significa perder os dados'}</small></span>${icon('right', 'sm')}</button>` : ''}
      </div></section>

      <section class="set-group" data-cat="aparencia"><h2>Idioma</h2><div class="set-list">
        <label class="set-row">${icon('globe')}<span class="grow">Idioma do app<small>Language · Idioma</small></span><select data-lang aria-label="Idioma do app" translate="no">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}"${lang() === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      </div></section>

      <section class="set-group" data-cat="aparencia"><h2>Tema</h2>
        <div class="themes">${THEME_ORDER.map((id) => {
          const owned = themeOwned(id, S);
          const on = ap.theme === id;
          return `<button type="button" class="theme-opt${on ? ' on' : ''}${owned ? '' : ' locked'}" data-theme="${id}" aria-pressed="${on}"${owned ? '' : ' aria-disabled="true"'}>${swatch(id)}<span>${esc(themeName(id))}${THEMES[id]?.isNew ? newTag() : ''}</span>${id === 'sistema' ? '<small>Segue o aparelho</small>' : owned ? '' : `<small>${lockLabel(id)}</small>`}</button>`;
        }).join('')}</div>
        ${isDesktop() ? `<div class="set-list set-after"><label class="set-row">${icon('sparkles')}<span class="grow">Barra lateral translúcida<small>O fundo da barra fica transparente e o KDE desfoca o que está atrás (veja no README como ligar o desfoque no KWin)</small></span>${toggle('glass', glassOn(), 'Barra lateral translúcida')}</label></div>` : ''}
      </section>

      <section class="set-group" data-cat="aparencia"><h2>Fonte</h2>
        <div class="fonts">${FONT_ORDER.map((id) => {
          const f = FONTS[id];
          const on = ap.font === id;
          return `<button type="button" class="font-opt${on ? ' on' : ''}" data-font="${id}" aria-pressed="${on}"><span class="aa" style="font-family:${esc(f.stack)}">Aa</span><span class="grow"><b style="font-family:${esc(f.stack)}">${esc(f.name)}</b><small>${esc(f.note)}</small></span>${on ? icon('check') : ''}</button>`;
        }).join('')}</div>
        <div class="field size-field"><span>Tamanho do texto</span>
          <div class="seg small" role="radiogroup" aria-label="Tamanho do texto">${Object.entries(SIZES).map(([k, v]) => `<button type="button" role="radio" aria-checked="${ap.size === k}" class="${ap.size === k ? 'on' : ''}" data-size="${k}">${v.name}</button>`).join('')}</div></div>
      </section>

      <section class="set-group" data-cat="jogo"><h2>Jogo</h2><div class="set-list">
        <div class="set-row col"><span class="grow">Estilo de jogo (Modus Operandi) ${helpQ('modus')}<small>${S.prefs.modus ? (S.money.items.changeModus > 0 ? 'Você tem um "Novo estilo de jogo": pode trocar uma vez.' : 'Para trocar, compre "Novo estilo de jogo" na Loja.') : 'Escolha uma vez. Trocar depois custa um item da Loja.'}</small></span>
          <div class="modus">${Object.entries(MODUS).map(([k, m]) => `<button type="button" class="modus-opt${S.prefs.modus === k ? ' on' : ''}" data-modus="${k}" aria-pressed="${S.prefs.modus === k}">${icon(m.icon)}<b>${m.name}</b><small>${m.desc}</small></button>`).join('')}</div></div>
        <label class="set-row">${icon('flag')}<span class="grow">Punições<small>Tarefa que vence tira XP e ouro (sem nunca baixar de nível)</small></span>${toggle('punish', S.prefs.punishments !== false, 'Punições')}</label>
        <div class="set-row col"><span class="grow">Dias de folga<small>Dias de folga não são cobrados no IPL; o que você fizer neles conta a favor</small></span>
          <div class="wdays small">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" data-dayoff value="${d}"${(S.prefs.daysOff || []).includes(d) ? ' checked' : ''}><span title="${WD_SHORT[d]}">${WD_LETTER[d]}</span></label>`).join('')}</div></div>
        <div class="set-row col"><span class="grow">Meta da ofensiva ${helpQ('ofensiva')}<small>Quanto do que estava programado no dia (tarefas e hábitos) precisa ser feito para o dia contar na ofensiva</small></span>
          <div class="seg small" role="radiogroup" aria-label="Meta da ofensiva">${STREAK_GOALS.map((g) => `<button type="button" role="radio" aria-checked="${streakGoal(S) === g}" class="${streakGoal(S) === g ? 'on' : ''}" data-sgoal="${g}">${g}%</button>`).join('')}</div></div>
      </div></section>

      <section class="set-group" data-cat="sons"><h2>Sons e vibração</h2><div class="set-list">
        <label class="set-row">${icon(sp.on ? 'volume' : 'mute')}<span class="grow">Sons<small>Ao concluir tarefas, ganhar XP e subir de nível</small></span>${toggle('sound', sp.on, 'Sons')}</label>
        <div class="set-row"${sp.on ? '' : ' hidden'}><span class="grow">Volume<input type="range" min="0.1" max="1" step="0.05" value="${sp.volume}" data-volume aria-label="Volume dos sons"></span><button type="button" class="btn small" data-hear>Ouvir</button></div>
        <div class="set-row"${sp.on ? '' : ' hidden'}><span class="grow">Conjunto de sons<small>Mais conjuntos na Loja</small></span><select data-pack aria-label="Conjunto de sons">${PACK_ORDER.filter((k) => ownsPack(k, S)).map((k) => `<option value="${k}"${(sp.pack || 'classic') === k ? ' selected' : ''}>${esc(PACKS[k].name)}${PACKS[k].isNew ? ' · Novo' : ''}</option>`).join('')}</select></div>
        ${hapticsSupported() || isNative() ? `<label class="set-row">${icon('phone')}<span class="grow">Vibração<small>Um toque leve ao marcar e concluir</small></span>${toggle('haptics', hapticsOn(), 'Vibração')}</label>` : ''}
      </div></section>

      <section class="set-group" data-cat="lembretes"><h2>Lembretes</h2><div class="set-list" data-notify>
        <label class="set-row">${icon('bell')}<span class="grow">Lembretes<small>${isNative() ? 'Agendados no próprio celular: funcionam sem internet e com o app fechado' : 'No navegador, chegam enquanto o Lida estiver aberto (mesmo em outra aba)'}</small></span>${toggle('notify', np.on, 'Lembretes')}</label>
        <div data-notify-more${np.on ? '' : ' hidden'}>
          <label class="set-row"><span class="grow">Tarefas com horário<small>Com botões Concluir e Lembrar em 1 h</small></span>${toggle('ntasks', np.tasks, 'Lembretes de tarefas')}</label>
          <div class="set-row sub"${np.tasks ? '' : ' hidden'}><span class="grow">Antecedência<small>Padrão; cada tarefa pode ter a sua</small></span><select data-nbefore aria-label="Antecedência dos lembretes">${notify.REMIND_BEFORE.map(([v, l]) => `<option value="${v}"${Number(np.before || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="set-row sub"${np.tasks ? '' : ' hidden'}><span class="grow">Tarefas atrasadas<small>Avisa de novo se continuar aberta</small></span><select data-nlateafter aria-label="Quanto tempo depois avisar do atraso"${np.late ? '' : ' disabled'}>${[15, 30, 60, 120].map((v) => `<option value="${v}"${Number(np.lateAfter || 30) === v ? ' selected' : ''}>${v < 60 ? `${v} min` : `${v / 60} h`} depois</option>`).join('')}</select>${toggleL('nlate', np.late, 'Avisar de tarefas atrasadas')}</div>
          <div class="set-row"><span class="grow">Hábitos pendentes<small>Lista o que falta marcar no dia, para não perder a sequência</small></span><input type="time" value="${esc(np.habitsAt)}" data-habitsat aria-label="Horário do lembrete de hábitos"${np.habits ? '' : ' disabled'}>${toggleL('nhabits', np.habits, 'Lembrete de hábitos')}</div>
          <div class="set-row"><span class="grow">Caixa de entrada<small>Quando houver tarefas sem data nem projeto esperando</small></span><input type="time" value="${esc(np.inboxAt)}" data-inboxat aria-label="Horário do lembrete da caixa de entrada"${np.inbox ? '' : ' disabled'}>${toggleL('ninbox', np.inbox, 'Lembrete da caixa de entrada')}</div>
          <div class="set-row"><span class="grow">Resumo da manhã<small>O que tem para hoje, logo cedo</small></span><input type="time" value="${esc(np.morningAt)}" data-morningat aria-label="Horário do resumo da manhã"${np.morning ? '' : ' disabled'}>${toggleL('nmorning', np.morning, 'Resumo da manhã')}</div>
          <div class="set-row"><span class="grow">Fechamento do dia<small>Um aviso para revisar o dia e planejar o seguinte</small></span><input type="time" value="${esc(np.dailyAt)}" data-dailyat aria-label="Horário do fechamento do dia"${np.daily ? '' : ' disabled'}>${toggleL('ndaily', np.daily, 'Fechamento do dia')}</div>
          <label class="set-row"><span class="grow">Lembrar de beber água<small>A cada ${np.waterEvery} h, das ${esc(np.waterFrom)} às ${esc(np.waterTo)}, até bater a meta. Com botão "Bebi um copo"</small></span>${toggle('nwater', np.water, 'Lembretes de água')}</label>
          <label class="set-row"><span class="grow">Avisar com o app aberto<small>Mostra o lembrete no topo da tela, com os mesmos botões, se você estiver usando o Lida na hora</small></span>${toggle('ninapp', np.inApp !== false, 'Avisos com o app aberto')}</label>
          <div class="set-row"><span class="grow">Som<small>Campainha de bicicleta${isNative() ? '' : ' (na web, toca com o Lida aberto)'}</small></span><button type="button" class="btn small" data-bell>${icon('volume')}Ouvir</button></div>
          <div class="set-row" data-perm hidden></div>
          <button type="button" class="set-row" data-test>${icon('bell')}<span class="grow">Enviar um lembrete de teste<small>Chega em 5 segundos</small></span></button>
        </div>
      </div></section>

      ${
        isNative()
          ? `<section class="set-group" data-cat="foco"><h2>Foco</h2><div class="set-list" data-focusset>
        <label class="set-row">${icon('target')}<span class="grow">Notificação do foco<small>Tarefa em foco, Pomodoro e modo foco ficam numa notificação fixa com a contagem. No Android 16, também como chip na barra de status</small></span>${toggle('nlive', np.live !== false, 'Notificação do foco')}</label>
        <button type="button" class="set-row" data-liverow hidden>${icon('bolt')}<span class="grow">Live Update<small data-livenote>Verificando…</small></span>${icon('right', 'sm')}</button>
        <label class="set-row">${icon('timer')}<span class="grow">Relógio flutuante<small data-ovnote>Ao minimizar o Lida com um cronômetro rodando, um relógio fica por cima dos outros apps. Arraste para mover; toque para voltar</small></span>${toggle('noverlay', false, 'Relógio flutuante')}</label>
      </div></section>`
          : ''
      }

      <section class="set-group" data-cat="alarmes"><h2>Alarmes</h2><div class="set-list" data-alarmset>
        <div class="set-row col"><span class="grow">Aparência do alarme<small>A tela do alarme usa a fonte escolhida. Escolha as cores do tema ou um visual AMOLED, preto e minimalista</small></span>
          <div class="seg small" role="radiogroup">${[['theme', 'Cores do tema'], ['amoled', 'AMOLED']].map(([k, l]) => `<button type="button" role="radio" aria-checked="${alarmStyle(S) === k}" class="${alarmStyle(S) === k ? 'on' : ''}" data-astyle="${k}">${l}</button>`).join('')}</div></div>
        <label class="set-row">${icon('bell')}<span class="grow">Toque padrão<small>Para alarmes novos. Cada alarme pode ter o seu</small></span><select data-atone>${TONE_ORDER.map((k) => `<option value="${k}"${defaultTone(S) === k ? ' selected' : ''}>${esc(tr(TONES[k].name))}</option>`).join('')}</select></label>
        <button type="button" class="set-row" data-atest>${icon('timer')}<span class="grow">Testar o alarme<small>${nativeAlarms() ? 'Toca em 3 segundos (bloqueie a tela para ver por cima do bloqueio)' : 'Mostra a tela do alarme agora'}</small></span></button>
        <div class="set-row"><span class="grow">Alarmes ligados<small>Em tarefas com horário, rotinas e hábitos (no editor de cada um)</small></span><span class="val">${alarmCount(S)} de ${MAX_ALARMS}</span></div>
        <button type="button" class="set-row" data-afull hidden>${icon('info')}<span class="grow">Liberar a tela cheia<small>Sem isto, o Android mostra o alarme só como notificação</small></span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row" data-aover hidden>${icon('info')}<span class="grow">Abrir por cima de tudo<small>Libere "Sobrepor a outros apps": sem isto, com o celular em uso o alarme aparece só no topo da tela</small></span>${icon('right', 'sm')}</button>
      </div></section>

      <section class="set-group" data-cat="dados"><h2>Backup</h2><div class="set-list">
        <button type="button" class="set-row" data-bkexp>${icon('download')}<span class="grow">Exportar backup<small>Um arquivo .lida com todos os seus dados, cifrado com uma senha que você escolhe</small></span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row" data-bkimp>${icon('upload')}<span class="grow">Importar backup<small>Junta com o que já está aqui: serve para restaurar e para trocar de aparelho ou de versão do Lida</small></span>${icon('right', 'sm')}</button>
        <input type="file" accept=".lida,application/octet-stream,application/json" data-bkfile hidden>
      </div></section>
      <section class="set-group" data-cat="dados"><h2>Exportar para outros apps</h2><div class="set-list">
        <button type="button" class="set-row" data-exp="tasks">${icon('list')}<span class="grow">Tarefas em planilha (CSV)<small>Abre no Excel, LibreOffice ou Planilhas Google: título, data, horário, prioridade, projeto, etiquetas e descrição</small></span>${icon('download', 'sm')}</button>
        <button type="button" class="set-row" data-exp="habits">${icon('repeat')}<span class="grow">Hábitos dia a dia (CSV)<small>Cada registro de hábito, com a quantidade e a meta</small></span>${icon('download', 'sm')}</button>
        <button type="button" class="set-row" data-exp="json">${icon('box')}<span class="grow">Tudo (JSON)<small>Todos os seus dados em texto aberto, para guardar ou levar para outro programa. Sem cifra: guarde com cuidado</small></span>${icon('download', 'sm')}</button>
      </div></section>

      <section class="set-group" data-cat="sobre"><h2>Sobre</h2><div class="set-list">
        ${updaterAvailable() ? `<button type="button" class="set-row" data-checkupd>${icon('download')}<span class="grow">Procurar atualização<small>O Lida também procura sozinho, uma vez por dia</small></span>${icon('right', 'sm')}</button>` : ''}
        <button type="button" class="set-row" data-changelog>${icon('sparkles')}<span class="grow">Novidades e correções<small>O que mudou em cada versão</small></span>${icon('right', 'sm')}</button>
        <div class="set-row"><span class="grow">${FLAVOR === 'libre' ? 'Lida Libre' : FLAVOR === 'launcher' ? 'Lida Launcher' : 'Lida'}<small>Versão ${esc(app.version)}${isNative() ? ' · Android' : ''}</small></span><span class="val">${plural(personal.stats().live, 'registro', 'registros')}</span></div>
        <button type="button" class="set-row" data-source>${icon('open')}<span class="grow">Código-fonte<small>Software livre, licença GPL-3.0</small></span>${icon('right', 'sm')}</button>
      </div></section>`;

    const groups = [...el.querySelectorAll('.set-group[data-cat]')];
    const solo = groups.filter((g) => g.dataset.cat === cat).length === 1; // seção única: o título da página basta
    groups.forEach((g) => {
      g.hidden = g.dataset.cat !== cat;
      g.classList.toggle('solo', solo);
    });
    bind(el, S);
    if (isLauncher()) bindLauncherSettings(el, cat, () => settingsView.render(el));
    permRow(el);
  },
};

function bind(el, S) {
  const rerender = () => settingsView.render(el);
  const ap = () => storedAppearance();

  el.querySelectorAll('[data-theme]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.theme;
      if (!themeOwned(id, S)) return toast(THEMES[id]?.unlock?.level ? `Este tema é liberado no nível ${THEMES[id].unlock.level}.` : 'Este tema está à venda na Loja.', THEMES[id]?.unlock?.level ? {} : { action: 'Ver na Loja', onAction: () => app.nav('loja') });
      applyAppearance({ ...ap(), theme: id });
      haptic('tick');
      rerender();
    }),
  );
  el.querySelectorAll('[data-font]').forEach((b) =>
    b.addEventListener('click', () => {
      applyAppearance({ ...ap(), font: b.dataset.font });
      haptic('tick');
      rerender();
    }),
  );
  el.querySelectorAll('[data-size]').forEach((b) =>
    b.addEventListener('click', () => {
      applyAppearance({ ...ap(), size: b.dataset.size });
      rerender();
    }),
  );

  el.querySelector('[data-changelog]').onclick = () => openChangelog();
  el.querySelector('[data-bkexp]').onclick = () => backupExport();
  const bkfile = el.querySelector('[data-bkfile]');
  el.querySelector('[data-bkimp]').onclick = () => bkfile.click();
  bkfile.onchange = async () => {
    const f = bkfile.files[0];
    bkfile.value = '';
    if (f) await backupImport(f);
  };
  el.querySelector('[data-checkupd]')?.addEventListener('click', () => checkUpdate({ manual: true }));
  el.querySelector('[data-syncrow]')?.addEventListener('click', () => openSync());
  el.querySelector('[data-avatar]').onclick = () => openAvatar(() => app.refresh?.());
  el.querySelector('[data-glass]')?.addEventListener('change', (e) => setGlass(e.target.checked));
  el.querySelector('[data-sound]').onchange = (e) => {
    setSoundPrefs({ on: e.target.checked });
    if (e.target.checked) play('complete');
    rerender();
  };
  el.querySelector('[data-pack]').onchange = (e) => {
    setSoundPrefs({ pack: e.target.value });
    preview(e.target.value);
  };
  el.querySelector('[data-volume]').onchange = (e) => {
    setSoundPrefs({ volume: Number(e.target.value) });
    play('complete');
  };
  el.querySelector('[data-hear]').onclick = () => {
    play('complete');
    setTimeout(() => play('coin'), 450);
    setTimeout(() => play('levelup'), 1000);
  };
  el.querySelector('[data-haptics]')?.addEventListener('change', (e) => {
    setHaptics(e.target.checked);
    if (e.target.checked) haptic('done');
  });

  el.querySelector('[data-notify]').addEventListener('change', async (e) => {
    const t = e.target;
    if (t.matches('[data-notify]')) {
      if (t.checked) {
        const p = await notify.requestPermission();
        if (p !== 'granted') {
          t.checked = false;
          return toast(p === 'unsupported' ? 'Este navegador não mostra notificações.' : 'Permissão negada. Libere as notificações do Lida nas configurações do aparelho.', { ms: 5000 });
        }
      }
      notify.setNotifyPrefs({ on: t.checked });
    } else if (t.matches('[data-ntasks]')) notify.setNotifyPrefs({ tasks: t.checked });
    else if (t.matches('[data-ndaily]')) notify.setNotifyPrefs({ daily: t.checked });
    else if (t.matches('[data-dailyat]')) notify.setNotifyPrefs({ dailyAt: t.value || '21:00' });
    else if (t.matches('[data-nmorning]')) notify.setNotifyPrefs({ morning: t.checked });
    else if (t.matches('[data-morningat]')) notify.setNotifyPrefs({ morningAt: t.value || '08:00' });
    else if (t.matches('[data-nwater]')) notify.setNotifyPrefs({ water: t.checked });
    else if (t.matches('[data-nbefore]')) notify.setNotifyPrefs({ before: Number(t.value) || 0 });
    else if (t.matches('[data-nlate]')) notify.setNotifyPrefs({ late: t.checked });
    else if (t.matches('[data-nlateafter]')) notify.setNotifyPrefs({ lateAfter: Number(t.value) || 30 });
    else if (t.matches('[data-nhabits]')) notify.setNotifyPrefs({ habits: t.checked });
    else if (t.matches('[data-habitsat]')) notify.setNotifyPrefs({ habitsAt: t.value || '19:00' });
    else if (t.matches('[data-ninbox]')) notify.setNotifyPrefs({ inbox: t.checked });
    else if (t.matches('[data-inboxat]')) notify.setNotifyPrefs({ inboxAt: t.value || '10:00' });
    else if (t.matches('[data-ninapp]')) notify.setNotifyPrefs({ inApp: t.checked });

    else return;
    app.actions.reschedule();
    rerender();
  });
  el.querySelector('[data-bell]')?.addEventListener('click', () => play('bike'));
  // Foco (APK): notificação fixa e relógio flutuante.
  const fs = el.querySelector('[data-focusset]');
  if (fs) {
    const ov = fs.querySelector('[data-noverlay]');
    const paintOv = (r) => {
      ov.checked = !!r?.on && !!r?.granted;
      fs.querySelector('[data-ovnote]').textContent = r?.on && !r?.granted ? 'Falta liberar "Sobrepor a outros apps" para o Lida nas configurações do Android. Depois volte aqui.' : 'Ao minimizar o Lida com um cronômetro rodando, um relógio fica por cima dos outros apps. Arraste para mover; toque para voltar';
    };
    notify.overlayStatus().then(paintOv);
    // Live Update: só no Android 16+. Mostra se está liberada e se a notificação atual foi promovida.
    const lr = fs.querySelector('[data-liverow]');
    notify.liveStatus().then((r) => {
      if (!r?.supported) return;
      lr.hidden = false;
      const maker = r.maker || '';
      const where = maker.includes('samsung') ? 'na barra de status e na Now Bar' : /xiaomi|redmi|poco/.test(maker) ? 'na barra de status e na ilha' : 'na barra de status';
      lr.querySelector('[data-livenote]').textContent =
        r.allowed === false
          ? `Desligada para o Lida. Toque para liberar e ver o tempo ${where}.`
          : r.promoted === false
            ? `Liberada, mas o Android não promoveu a notificação atual. Toque para revisar.`
            : r.promoted
              ? `Ativa: o tempo aparece ${where}.`
              : `Liberada: com um cronômetro rodando, o tempo aparece ${where}.`;
    });
    lr.onclick = () => notify.openLiveSettings();
    fs.addEventListener('change', async (e) => {
      const t = e.target;
      if (t.matches('[data-nlive]')) {
        notify.setNotifyPrefs({ live: t.checked });
        app.actions.syncLive?.();
      } else if (t.matches('[data-noverlay]')) {
        const r = await notify.setOverlay(t.checked);
        if (t.checked && r && !r.granted) toast('Libere "Sobrepor a outros apps" para o Lida e volte ao app.', { ms: 5000 });
        paintOv(r);
      }
    });
    // Ao voltar das configurações do Android, confere a permissão de novo.
    document.addEventListener('visibilitychange', () => !document.hidden && fs.isConnected && notify.overlayStatus().then(paintOv));
  }
  el.querySelector('[data-test]').onclick = async () => {
    await notify.testNotification();
    toast('Lembrete de teste agendado para daqui a 5 segundos.');
  };

  const savePrefs = async (fields) => {
    const prev = personal.get('prefs');
    await personal.save('prefs', { ...(prev ? stripView(prev) : {}), ...fields }, 'prefs');
  };
  el.querySelectorAll('[data-modus]').forEach((b) =>
    b.addEventListener('click', async () => {
      const k = b.dataset.modus;
      const cur = P().prefs.modus;
      if (cur === k) return;
      if (cur) {
        if (!(P().money.items.changeModus > 0)) return toast('Para trocar de estilo, compre "Novo estilo de jogo" na Loja.', { action: 'Loja', onAction: () => app.nav('loja') });
        if (!(await confirmDialog(`Trocar para ${MODUS[k].name}? Isso usa o seu "Novo estilo de jogo".`, { ok: 'Trocar', title: 'Estilo de jogo' }))) return;
        await personal.saveMany([useItemEvent('changeModus', k)]);
      }
      await savePrefs({ modus: k });
      haptic('done');
      toast(`Estilo: ${MODUS[k].name}. ${MODUS[k].desc}`, { ms: 4500 });
    }),
  );
  el.querySelector('[data-punish]').onchange = (e) => savePrefs({ punishments: e.target.checked });
  el.querySelectorAll('[data-sgoal]').forEach((b) => (b.onclick = () => savePrefs({ streakGoal: Number(b.dataset.sgoal) }).then(rerender)));
  el.querySelectorAll('[data-dayoff]').forEach((c) => (c.onchange = () => savePrefs({ daysOff: [...el.querySelectorAll('[data-dayoff]:checked')].map((x) => Number(x.value)) })));

  el.querySelector('[data-name]').onclick = async () => {
    const v = await promptDialog('Como podemos chamar você?', { label: 'Nome', value: displayName() });
    if (v == null) return;
    const prefs = personal.get('prefs');
    await personal.save('prefs', { ...(prefs ? stripView(prefs) : {}), name: v || undefined }, 'prefs');
  };
  el.querySelector('[data-connect]')?.addEventListener('click', () => app.actions.connectGoogle());
  el.querySelectorAll('[data-astyle]').forEach((b) => (b.onclick = () => (setPref('alarmStyle', b.dataset.astyle), settingsView.render(el))));
  el.querySelector('[data-atone]')?.addEventListener('change', (e) => setPref('alarmTone', e.target.value));
  el.querySelector('[data-lang]')?.addEventListener('change', (e) => {
    setLang(e.target.value);
    location.reload(); // os textos e datas são montados no idioma ao abrir
  });
  el.querySelector('[data-atest]')?.addEventListener('click', () => testAlarm(defaultTone()));
  if (nativeAlarms())
    plugin('LidaAlarm')
      .status()
      .then((r) => {
        const b = el.querySelector('[data-afull]');
        if (b && !r.fullScreen) {
          b.hidden = false;
          b.onclick = () => plugin('LidaAlarm').openFullScreenSettings();
        }
        const o = el.querySelector('[data-aover]');
        if (o && r.overlay === false) {
          o.hidden = false;
          o.onclick = () => plugin('LidaAlarm').openOverlaySettings();
        }
      })
      .catch(() => {});
  el.querySelector('[data-source]')?.addEventListener('click', () => openExternal('https://github.com/dasilvasauro/lida'));
  el.querySelector('[data-files-connect]')?.addEventListener('click', () => connectFiles());
  el.querySelector('[data-files-move]')?.addEventListener('click', () => connectFiles({ moving: true }));
  el.querySelector('[data-files-manage]')?.addEventListener('click', () => manageFiles());
  el.querySelector('[data-reqpass]')?.addEventListener('change', (e) => app.actions.setRequirePass(e.target.checked));
  el.querySelector('[data-pass]')?.addEventListener('click', () => app.actions.changePass());
  el.querySelectorAll('[data-exp]').forEach((b) => (b.onclick = () => exportOpen(b.dataset.exp)));
  el.querySelector('[data-recovery]')?.addEventListener('click', () => createRecovery());
  el.querySelector('[data-manual]')?.addEventListener('click', () => openManual(null, { onTour: () => startTour(app.nav) }));
  el.querySelector('[data-demo]')?.addEventListener('click', () => app.actions.toggleDemo());
  el.querySelector('[data-exit]')?.addEventListener('click', async () => {
    if (app.mode !== 'cloud') return app.actions.lock();
    if (await confirmDialog('Sair da conta neste aparelho? Os dados locais são apagados daqui, mas continuam salvos na nuvem.', { ok: 'Sair', danger: true, title: 'Sair da conta' })) app.actions.signOut();
  });
}

const stripView = (v) => Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'id' && !k.startsWith('_')));

// Estado da permissão e, no Android 12+, dos alarmes exatos.
async function permRow(el) {
  const row = el.querySelector('[data-perm]');
  if (!row || !notify.notifyPrefs().on) return;
  const p = await notify.permission();
  const exact = await notify.exactAlarm();
  if (p !== 'granted') {
    row.hidden = false;
    row.innerHTML = `${icon('info')}<span class="grow">Notificações bloqueadas<small>Libere as notificações do Lida nas configurações do ${isNative() ? 'Android' : 'navegador'}.</small></span>`;
  } else if (exact === 'denied') {
    row.hidden = false;
    row.innerHTML = `${icon('info')}<span class="grow">Horário aproximado<small>Sem a permissão "Alarmes e lembretes", o Android pode atrasar os lembretes em alguns minutos.</small></span><button type="button" class="btn small" data-exact>Permitir</button>`;
    row.querySelector('[data-exact]').onclick = () => notify.openExactAlarmSettings();
  }
}


// Novidades e correções (js/core/changelog.js), da versão mais nova para a mais antiga.
export function openChangelog() {
  // As versões novas trazem o texto em inglês e espanhol (r.en, r.es); as antigas ficam em português.
  const loc = (r) => r[lang()] || r;
  sheet({
    title: 'Novidades e correções',
    body: `<div class="changelog">${CHANGELOG.map(
      (r, i) => `<section class="cl-ver${i === 0 ? ' latest' : ''}"><header><b translate="no">${esc(loc(r).title)}</b><small>${esc(r.v)} · ${fmtDate(r.date)}${r.v === app.version ? ' · esta versão' : ''}</small></header>
        <ul>${r.items.map(([k, t], j) => `<li class="cl-${k}"><span class="cl-kind">${KIND_LABEL[k]}</span><p translate="no">${esc(r[lang()]?.items[j] || t)}</p></li>`).join('')}</ul></section>`,
    ).join('')}</div>`,
  });
}

/* ---------- Backup .lida ---------- */
async function backupExport() {
  const pass = await promptDialog('Senha do backup', { label: 'Crie uma senha para este arquivo (pode ser a mesma do Lida). Sem ela, ninguém abre o backup, nem você.', type: 'password', ok: 'Exportar' });
  if (pass == null) return;
  if (pass.length < 6) return toast('Use pelo menos 6 caracteres.');
  toast('Preparando o backup…');
  try {
    const { exportBackup } = await import('../core/backup.js');
    const { name, text } = await exportBackup(pass);
    const where = await saveFile(name, text);
    toast(where ? `Backup salvo em ${where}.` : 'Backup pronto.', { ms: 6000 });
  } catch (e) {
    toast(e?.message || 'Não consegui criar o backup.');
  }
}

async function exportOpen(kind) {
  const E = await import('../core/export.js');
  const S = P();
  const d = today();
  const [name, text, mime] =
    kind === 'tasks' ? [`lida-tarefas-${d}.csv`, E.tasksCsv(S), 'text/csv'] : kind === 'habits' ? [`lida-habitos-${d}.csv`, E.habitsCsv(S), 'text/csv'] : [`lida-dados-${d}.json`, E.allJson(personal.allRecords(), { version: app.version }), 'application/json'];
  try {
    const where = await saveFile(name, text, mime);
    toast(where ? `Arquivo salvo em ${where}.` : 'Arquivo pronto.', { ms: 6000 });
  } catch (e) {
    toast(e?.message || 'Não consegui salvar o arquivo.');
  }
}

async function backupImport(file) {
  const text = await file.text();
  const B = await import('../core/backup.js');
  let head;
  try {
    head = B.readBackupHeader(text);
  } catch (e) {
    return toast(e.message);
  }
  const when = head.at ? new Date(head.at).toLocaleString(LOC, { dateStyle: 'short', timeStyle: 'short' }) : '';
  const pass = await promptDialog('Importar backup', { label: `Backup de ${when} (${head.count || '?'} registros, versão ${head.app || '?'}). Digite a senha dele.`, type: 'password', ok: 'Importar' });
  if (pass == null) return;
  try {
    const r = await B.importBackup(text, pass);
    toast(`Backup importado: ${fmtInt(r.count)} registros juntados com os daqui.`, { ms: 6000 });
    app.refresh?.();
  } catch (e) {
    toast(e.message);
  }
}

// Salva um arquivo de texto: no Android, em Downloads; no computador e na web, pelo navegador.
async function saveFile(name, text, mime = 'application/octet-stream') {
  if (hasPlugin('LidaApp')) {
    // base64 do texto em UTF-8 (acentos)
    const r = await plugin('LidaApp').saveFile({ name, mime, data: b64big(new TextEncoder().encode(text)) });
    return r?.where || null;
  }
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return isDesktop() ? `Downloads/${name}` : null;
}

// Nuvem própria conectada: conectar de novo (acesso venceu, senha de app trocada) ou desconectar.
function manageFiles() {
  const name = providerName(app.syncKind);
  sheet({
    title: name,
    body: `<p class="sheet-text">${app.syncAccount ? `Conectado como <b>${esc(app.syncAccount)}</b>. ` : ''}Os dados ficam na pasta Aplicativos/Lida (ou na pasta que você indicou), cifrados com a sua senha.</p>
      <div class="set-list">
        <button type="button" class="set-row" data-re>${icon('refresh')}<span class="grow">Conectar de novo<small>Se o acesso venceu ou você trocou a senha de app</small></span></button>
        <button type="button" class="set-row danger-text" data-off>${icon('logout')}<span class="grow">Desconectar<small>Para de sincronizar neste aparelho. Nada é apagado.</small></span></button>
      </div>`,
    onMount(el, close) {
      el.querySelector('[data-re]').onclick = () => (close(), reconnectFiles());
      el.querySelector('[data-off]').onclick = async () => {
        close();
        if (await confirmDialog(`Parar de sincronizar com o ${name} neste aparelho? Os dados continuam aqui e na nuvem.`, { ok: 'Desconectar', danger: true, title: 'Desconectar' })) disconnectFiles();
      };
    },
  });
}

/* ---------- Seções exclusivas do Lida Launcher (sem importar launcher.js!) ---------- */
function launcherSettingsHtml(gp, rp) {
  const lockLabels = { none: 'Desativado', pin: 'PIN (até 8 dígitos)', pattern: 'Sequência 3x3', password: 'Senha longa' };
  return `
    <section class="set-group" data-cat="launcher"><h2>Launcher e visual</h2><div class="set-list">
      <button type="button" class="set-row" data-ln-default>${icon('home')}<span class="grow">Definir como tela inicial<small data-ln-defnote>Verificando…</small></span>${icon('right', 'sm')}</button>
      <label class="set-row">${icon('sparkles')}<span class="grow">Transparência e desfoque<small>Superfícies translúcidas sobre o papel de parede</small></span>${toggle('ln-glass', gp.enabled, 'Transparência e desfoque')}</label>
      <div class="set-row col"><span class="grow">Fundo do Launcher<small>Use a imagem da Tela de Descanso embaçada, o papel de parede do Android ou a cor sólida do tema</small></span>
        <div class="seg small" role="radiogroup">${[['rest', 'Descanso embaçado'], ['system', 'Sistema'], ['solid', 'Sólido']].map(([k, l]) => `<button type="button" role="radio" aria-checked="${gp.bgMode === k}" class="${gp.bgMode === k ? 'on' : ''}" data-ln-bg="${k}">${l}</button>`).join('')}</div></div>
      <div class="set-row"${gp.bgMode === 'solid' ? ' hidden' : ''}><span class="grow">Intensidade do desfoque (${gp.blurPx}px)<input type="range" min="4" max="40" step="2" value="${gp.blurPx}" data-ln-blur aria-label="Intensidade do desfoque"></span></div>
      <div class="set-row"${gp.bgMode === 'solid' ? ' hidden' : ''}><span class="grow">Escurecimento do fundo (${gp.dimPct}%)<input type="range" min="0" max="85" step="5" value="${gp.dimPct}" data-ln-dim aria-label="Escurecimento do fundo"></span></div>
      <div class="set-row col"><span class="grow">Estilo do papel de parede<small>Também usado na Tela de Descanso</small></span>
        <div class="wb-strict-btns" style="flex-wrap:wrap">${Object.entries(WALLPAPER_PRESETS).map(([k, v]) => `<button type="button" class="btn small ${gp.preset === k ? 'primary' : 'ghost'}" data-ln-preset="${k}">${esc(v.name)}</button>`).join('')}</div></div>
      <button type="button" class="set-row" data-ln-wppick>${icon('palette')}<span class="grow">Escolher foto própria<small>Compartilhada entre o Launcher e a Tela de Descanso</small></span>${icon('right', 'sm')}</button>
      <input type="file" accept="image/*" data-ln-wpfile hidden>
      <button type="button" class="set-row" data-ln-wpclear>${icon('trash')}<span class="grow">Remover foto própria<small>Volta para o estilo selecionado acima</small></span></button>
      <button type="button" class="set-row" data-ln-pages>${icon('sliders')}<span class="grow">Ordenar e ocultar páginas<small>Ou segure os pontinhos na base da tela inicial</small></span>${icon('right', 'sm')}</button>
      <button type="button" class="set-row" data-ln-onboard>${icon('sparkles')}<span class="grow">Reabrir configuração inicial<small>Visual, permissões do aparelho e apps essenciais</small></span>${icon('right', 'sm')}</button>
    </div></section>

    <section class="set-group" data-cat="bemestar"><div data-wb-mount></div></section>

    <section class="set-group" data-cat="descanso"><h2>Tela de descanso</h2><div class="set-list">
      <div class="set-row"><span class="grow">Estilo do relógio<small>Você também pode trocar direto na Tela de Descanso</small></span><select data-rs-cstyle aria-label="Estilo do relógio">${REST_CLOCK_STYLES.map(([k, l]) => `<option value="${k}"${(rp.clockStyle || 'digital') === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <label class="set-row">${icon('moon')}<span class="grow">Modo Cafeína<small>Mantém a tela acesa enquanto a Tela de Descanso está aberta (o botão Power continua bloqueando)</small></span>${toggle('rs-caf', rp.caffeine, 'Modo Cafeína')}</label>
      <div class="set-row"><span class="grow">Escurecer para Always-On<small>Tempo até entrar no modo preto Always-On</small></span><select data-rs-dim aria-label="Tempo para escurecer">${[[0, 'Nunca'], [10, '10 s'], [15, '15 s'], [30, '30 s'], [60, '1 min'], [120, '2 min']].map(([v, l]) => `<option value="${v}"${Number(rp.dimAfterSec) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="set-row"><span class="grow">Brilho no Always-On<small>Automático pelo sensor de luz, brilho do sistema ou fixo</small></span><select data-rs-bmode aria-label="Brilho no Always-On">${[['sensor', 'Sensor de luz'], ['system', 'Igual ao sistema'], ['manual', 'Manual']].map(([k, l]) => `<option value="${k}"${(rp.aodBrightnessMode || 'sensor') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="set-row"${(rp.aodBrightnessMode || 'sensor') === 'manual' ? '' : ' hidden'}><span class="grow">Brilho manual (${rp.aodBrightnessPct || 15}%)<input type="range" min="1" max="100" step="1" value="${rp.aodBrightnessPct || 15}" data-rs-bpct aria-label="Brilho manual no Always-On"></span></div>
      <div class="set-row"><span class="grow">Pedir segurança após<small>Mostra o cadeado animado e exige o método abaixo</small></span><select data-rs-lock aria-label="Tempo para bloquear">${[[0, 'Nunca'], [15, '15 s'], [30, '30 s'], [60, '1 min'], [180, '3 min'], [300, '5 min']].map(([v, l]) => `<option value="${v}"${Number(rp.lockAfterSec) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <button type="button" class="set-row" data-rs-cfg>${icon('lock')}<span class="grow">Segurança da Tela de Descanso<small>${esc(hasRestLockConfigured(rp) ? lockLabels[rp.lockType] || rp.lockType : 'Desativada (independente da senha do cofre)')}</small></span>${icon('right', 'sm')}</button>
      <label class="set-row">${icon('fingerprint')}<span class="grow">Desbloquear com digital<small>Usa a biometria do aparelho quando disponível</small></span>${toggle('rs-bio', rp.biometric !== false, 'Desbloquear com digital')}</label>
      <div class="set-row"><span class="grow">Entrar por inatividade<small>Abre a Tela de Descanso após ficar parado no Launcher</small></span><select data-rs-auto aria-label="Tempo para entrar por inatividade">${[[0, 'Nunca'], [1, '1 min'], [2, '2 min'], [5, '5 min'], [10, '10 min']].map(([v, l]) => `<option value="${v}"${Number(rp.autoEnterMin || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="set-row"><span class="grow">Ativar pelo botão Power<small>Substitui a tela de bloqueio; na One UI, desative "Bloquear instantaneamente com tecla Lateral" para manter a digital</small></span><select data-rs-power aria-label="Ativar pelo botão Power">${[['off', 'Desativado (padrão Android)'], ['wake', 'Ao religar a tela'], ['immediate', 'Always-On no 1º clique (2º apaga)']].map(([k, l]) => `<option value="${k}"${(rp.powerRestMode || (rp.lockOnScreenWake ? 'wake' : 'off')) === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <label class="set-row">${icon('palette')}<span class="grow">Desfocar foto na Tela de Descanso<small>Por padrão a foto aparece nítida, sem desfoque</small></span>${toggle('rs-blur', !!rp.blurPhoto, 'Desfocar foto na Tela de Descanso')}</label>
      <label class="set-row">${icon('moon')}<span class="grow">Duplo toque na tela inicial<small>Além de puxar a tela para baixo no topo, dois toques em área vazia abrem o Descanso</small></span>${toggle('rs-dtap', rp.doubleTapRest !== false, 'Duplo toque na tela inicial')}</label>
      <button type="button" class="set-row" data-rs-open>${icon('moon')}<span class="grow">Abrir Tela de Descanso agora<small>Teste o visual, o escurecimento e o bloqueio</small></span>${icon('right', 'sm')}</button>
    </div></section>

    <section class="set-group" data-cat="voz"><h2>Voz e dicionário inteligente</h2><div class="set-list">
      <button type="button" class="set-row" data-vz-dict>${icon('book')}<span class="grow">Abrir dicionário inteligente<small>Atalhos personalizados e associações aprendidas com o uso</small></span>${icon('right', 'sm')}</button>
      <div class="set-row">${icon('mic')}<span class="grow">Reconhecimento nativo do celular<small>Na tela inicial, toque no microfone ao lado da barra para ditar tarefas usando o motor do próprio Android.</small></span></div>
    </div></section>`;
}

function bindLauncherSettings(el, cat, rerender) {
  if (cat === 'bemestar') {
    const mount = el.querySelector('[data-wb-mount]');
    if (mount) wellbeingView.render(mount);
  }
  const defNote = el.querySelector('[data-ln-defnote]');
  if (defNote && isNative()) {
    call('LidaLauncher', 'isDefaultLauncher').then((r) => {
      defNote.textContent = r?.isDefault ? 'Já é o launcher padrão do aparelho' : 'Toque para escolher o Lida Launcher como tela inicial';
    }).catch(() => { defNote.textContent = 'Configurações de tela inicial do Android'; });
  } else if (defNote) {
    defNote.textContent = 'Disponível no APK Android';
  }
  el.querySelector('[data-ln-default]')?.addEventListener('click', () => {
    if (isNative()) call('LidaLauncher', 'openDefaultLauncherSettings').catch(() => {});
    else toast('Disponível no APK Android.');
  });
  const applyBg = (patch) => {
    const next = saveGlassPrefs(patch);
    applyGlassPrefs(next);
    app.actions.applyLauncherBackground?.();
    return next;
  };
  el.querySelector('[data-ln-glass]')?.addEventListener('change', (e) => { applyBg({ enabled: e.target.checked }); rerender(); });
  el.querySelectorAll('[data-ln-bg]').forEach((b) => b.addEventListener('click', () => { applyBg({ bgMode: b.dataset.lnBg }); rerender(); }));
  el.querySelector('[data-ln-blur]')?.addEventListener('change', (e) => { applyBg({ blurPx: Number(e.target.value) }); rerender(); });
  el.querySelector('[data-ln-dim]')?.addEventListener('change', (e) => { applyBg({ dimPct: Number(e.target.value) }); rerender(); });
  el.querySelectorAll('[data-ln-preset]').forEach((b) => b.addEventListener('click', () => { applyBg({ preset: b.dataset.lnPreset }); rerender(); }));
  const wpFile = el.querySelector('[data-ln-wpfile]');
  el.querySelector('[data-ln-wppick]')?.addEventListener('click', () => wpFile?.click());
  wpFile?.addEventListener('change', () => {
    const f = wpFile.files?.[0];
    wpFile.value = '';
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result === 'string') {
        await app.actions.saveCustomWallpaper?.(reader.result);
        toast('Papel de parede atualizado.');
      }
    };
    reader.readAsDataURL(f);
  });
  el.querySelector('[data-ln-wpclear]')?.addEventListener('click', async () => {
    await app.actions.saveCustomWallpaper?.('');
    toast('Foto própria removida.');
  });
  el.querySelector('[data-ln-pages]')?.addEventListener('click', () => app.actions.openPageOrganizer?.());
  el.querySelector('[data-ln-onboard]')?.addEventListener('click', () => app.actions.openOnboarding?.());

  el.querySelector('[data-rs-cstyle]')?.addEventListener('change', (e) => saveRestPrefs({ clockStyle: e.target.value }));
  el.querySelector('[data-rs-caf]')?.addEventListener('change', (e) => saveRestPrefs({ caffeine: e.target.checked }));
  el.querySelector('[data-rs-dim]')?.addEventListener('change', (e) => saveRestPrefs({ dimAfterSec: Number(e.target.value) }));
  el.querySelector('[data-rs-bmode]')?.addEventListener('change', (e) => { saveRestPrefs({ aodBrightnessMode: e.target.value }); rerender(); });
  el.querySelector('[data-rs-bpct]')?.addEventListener('change', (e) => { saveRestPrefs({ aodBrightnessPct: Number(e.target.value) }); rerender(); });
  el.querySelector('[data-rs-lock]')?.addEventListener('change', (e) => saveRestPrefs({ lockAfterSec: Number(e.target.value) }));
  el.querySelector('[data-rs-bio]')?.addEventListener('change', (e) => saveRestPrefs({ biometric: e.target.checked }));
  el.querySelector('[data-rs-auto]')?.addEventListener('change', (e) => saveRestPrefs({ autoEnterMin: Number(e.target.value) }));
  el.querySelector('[data-rs-power]')?.addEventListener('change', (e) => {
    const mode = e.target.value;
    saveRestPrefs({ powerRestMode: mode, lockOnScreenWake: mode !== 'off' });
  });
  el.querySelector('[data-rs-blur]')?.addEventListener('change', (e) => saveRestPrefs({ blurPhoto: e.target.checked }));
  el.querySelector('[data-rs-dtap]')?.addEventListener('change', (e) => saveRestPrefs({ doubleTapRest: e.target.checked }));
  el.querySelector('[data-rs-cfg]')?.addEventListener('click', () => openRestLockSheet(rerender));
  el.querySelector('[data-rs-open]')?.addEventListener('click', () => app.actions.openRestScreen?.());
  el.querySelector('[data-vz-dict]')?.addEventListener('click', () => app.actions.openDictionary?.());
}

function openRestLockSheet(onSaved) {
  const cur = loadRestPrefs();
  let mode = cur.lockType || 'pin';
  let seq = [];
  sheet({
    title: 'Segurança da Tela de Descanso',
    body: `<p class="sheet-text">Esta senha é independente da senha do cofre do Lida.</p>
      <div class="seg small" data-rmode style="margin-bottom:.9rem">
        ${[['none', 'Nenhuma'], ['pin', 'PIN'], ['pattern', '3x3'], ['password', 'Senha']].map(([k, l]) => `<button type="button" data-m="${k}" class="${mode === k ? 'on' : ''}">${l}</button>`).join('')}
      </div>
      <div data-rbox></div>`,
    onMount(sEl, close) {
      const box = sEl.querySelector('[data-rbox]');
      const draw = () => {
        sEl.querySelectorAll('[data-rmode] button').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
        if (mode === 'none') {
          box.innerHTML = '<button type="button" class="btn primary wide" data-rsave>Desativar bloqueio</button>';
          box.querySelector('[data-rsave]').onclick = async () => { await setRestLock('none', ''); close(); onSaved(); toast('Bloqueio da Tela de Descanso desativado.'); };
        } else if (mode === 'pin') {
          box.innerHTML = `<form class="form" data-rf>
            <label class="field"><span>Novo PIN (4 a 8 números)</span><input name="v" type="password" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" required></label>
            <button class="btn primary wide">Salvar PIN</button></form>`;
          box.querySelector('[data-rf]').onsubmit = async (e) => {
            e.preventDefault();
            const r = await setRestLock('pin', e.target.v.value.trim());
            if (r?.error) return toast(r.error);
            close(); onSaved(); toast('PIN salvo.');
          };
        } else if (mode === 'password') {
          box.innerHTML = `<form class="form" data-rf>
            <label class="field"><span>Nova senha longa (ao menos 4 caracteres)</span><input name="v" type="password" minlength="4" required></label>
            <button class="btn primary wide">Salvar senha</button></form>`;
          box.querySelector('[data-rf]').onsubmit = async (e) => {
            e.preventDefault();
            const r = await setRestLock('password', e.target.v.value);
            if (r?.error) return toast(r.error);
            close(); onSaved(); toast('Senha salva.');
          };
        } else if (mode === 'pattern') {
          seq = [];
          box.innerHTML = `<p class="hint" style="margin-bottom:.6rem">Toque em pelo menos 3 quadrados na ordem desejada.</p>
            <div class="ru-grid3" style="margin:0 auto .8rem;justify-content:center">${Array.from({ length: 9 }, (_, i) => `<button type="button" class="ru-sq" data-sq="${i}" style="border-color:var(--line);color:var(--text);background:var(--surface-2)"></button>`).join('')}</div>
            <div class="sheet-actions"><button type="button" class="btn ghost" data-rclear>Limpar</button><button type="button" class="btn primary" data-rsave>Salvar sequência</button></div>`;
          const paintSq = () => {
            box.querySelectorAll('[data-sq]').forEach((btn) => {
              const idx = seq.indexOf(Number(btn.dataset.sq));
              btn.classList.toggle('on', idx >= 0);
              btn.textContent = idx >= 0 ? String(idx + 1) : '';
            });
          };
          box.querySelectorAll('[data-sq]').forEach((btn) => {
            btn.onclick = () => {
              const id = Number(btn.dataset.sq);
              if (!seq.includes(id)) { seq.push(id); paintSq(); }
            };
          });
          box.querySelector('[data-rclear]').onclick = () => { seq = []; paintSq(); };
          box.querySelector('[data-rsave]').onclick = async () => {
            const r = await setRestLock('pattern', seq.join('-'));
            if (r?.error) return toast(r.error);
            close(); onSaved(); toast('Sequência 3x3 salva.');
          };
        }
      };
      sEl.querySelectorAll('[data-rmode] button').forEach((b) => { b.onclick = () => { mode = b.dataset.m; draw(); }; });
      draw();
    },
  });
}
