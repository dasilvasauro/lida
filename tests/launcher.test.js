// Testes unitários das funcionalidades do Lida Launcher (NLP v2, temas, toolkit, apps e bem-estar).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLauncherForTest, isLauncher, getEdition, appName, dbName, lsKey } from '../js/edition.js';
import { THEMES, THEME_ORDER, isFreeTheme } from '../js/ui/theme.js';
import { parseNatural, createDictionary, setAlias, learnFromTask, rejectSuggestion, listLearnedRules } from '../js/core/nlp.js';
import { evalCalc, createAlarm, nextAlarmMs, createTimer, startTimer, pauseTimer, timerRemainingMs, defaultStopwatch, toggleStopwatch, lapStopwatch, nextPomoPhase, defaultPomo } from '../js/core/toolkit.js';
import { defaultAppsConfig, addPinnedApp, removePinnedApp, renameAppAlias, createFolder, moveAppToFolder, deleteFolder, displayAppName, groupedApps } from '../js/core/launcher-apps.js';
import { defaultRule, computeDimState, isInSchedule, isStrictActive, MAX_DIM_ALPHA } from '../js/core/wellbeing.js';

const PROJECTS = [
  { id: 'p1', name: 'Casa' },
  { id: 'p2', name: 'Trabalho' },
  { id: 'p3', name: 'Saúde' },
];
const TAGS = [
  { id: 't1', name: 'contas' },
  { id: 't2', name: 'foco' },
];

test('edition: modo launcher compartilha banco do Lida padrão', () => {
  setLauncherForTest(true);
  try {
    assert.equal(isLauncher(), true);
    assert.equal(getEdition(), 'standard');
    assert.equal(appName(), 'Lida Launcher');
    assert.equal(dbName(), 'lida3');
    assert.equal(lsKey('paint'), 'lida.paint');
  } finally {
    setLauncherForTest(null);
  }
});

test('temas: Claríssimo e Escuríssimo são gratuitos e minimalistas', () => {
  assert.equal(THEMES.clarissimo.bg, '#ffffff');
  assert.equal(THEMES.clarissimo.scheme, 'light');
  assert.equal(THEMES.escurissimo.bg, '#000000');
  assert.equal(THEMES.escurissimo.scheme, 'dark');
  assert.ok(THEME_ORDER.includes('clarissimo'));
  assert.ok(THEME_ORDER.includes('escurissimo'));
  assert.equal(isFreeTheme('clarissimo'), true);
  assert.equal(isFreeTheme('escurissimo'), true);
});

test('nlp: reconhece preposições, intervalo, duração e preserva título natural', () => {
  const r = parseNatural('Reunião com João das 14h às 15h30 amanhã urgente no projeto Trabalho', {
    today: '2026-12-29',
    projects: PROJECTS,
    tags: TAGS,
  });
  assert.equal(r.title, 'Reunião com João');
  assert.equal(r.due, '2026-12-30');
  assert.equal(r.time, '14:00');
  assert.equal(r.duration, 90);
  assert.equal(r.kind, 'timed');
  assert.equal(r.priority, 'P0');
  assert.equal(r.projectId, 'p2');
});

test('nlp: reconhece repetições ricas e data por extenso', () => {
  const r1 = parseNatural('Revisar orçamento a cada 3 dias', { today: '2026-12-29', projects: PROJECTS, tags: TAGS });
  assert.deepEqual(r1.recurrence, { type: 'daily', every: 3 });

  const r2 = parseNatural('Pagar aluguel todo dia 5 de todo mês', { today: '2026-12-29', projects: PROJECTS, tags: TAGS });
  assert.deepEqual(r2.recurrence, { type: 'monthly', dayOfMonth: 5, every: 1 });

  const r3 = parseNatural('Dentista 15 de janeiro 10h', { today: '2026-12-29', projects: PROJECTS, tags: TAGS });
  assert.equal(r3.due, '2027-01-15');
  assert.equal(r3.time, '10:00');
});

test('nlp: dicionário aprende padrões e respeita rejeição', () => {
  let dict = createDictionary();
  dict = setAlias(dict, 'academia', { time: '07:00', projectName: 'Saúde' });
  const rAlias = parseNatural('Ir para academia amanhã', { today: '2026-12-29', projects: PROJECTS, tags: TAGS, dictionary: dict });
  assert.equal(rAlias.time, '07:00');
  assert.equal(rAlias.projectId, 'p3');

  dict = learnFromTask(dict, { title: 'Comprar remédio', projectId: 'p3', priority: 'P1' }, { projects: PROJECTS, tags: TAGS });
  dict = learnFromTask(dict, { title: 'Buscar remédio', projectId: 'p3', priority: 'P1' }, { projects: PROJECTS, tags: TAGS });
  const rules = listLearnedRules(dict);
  assert.ok(rules.some((x) => x.token === 'remedio' && x.suggestions.projectName === 'Saúde'));

  const rLearned = parseNatural('Trocar remédio', { today: '2026-12-29', projects: PROJECTS, tags: TAGS, dictionary: dict });
  assert.equal(rLearned.projectId, 'p3');
  assert.equal(rLearned.priority, 'P1');

  dict = rejectSuggestion(dict, 'remedio', 'projectName');
  const rAfterReject = parseNatural('Trocar remédio', { today: '2026-12-29', projects: PROJECTS, tags: TAGS, dictionary: dict });
  assert.equal(rAfterReject.projectId, null);
});

test('toolkit: calculadora científica segura (DEG/RAD, fatorial, implícita)', () => {
  assert.equal(evalCalc('2+3*4').value, 14);
  assert.equal(evalCalc('sin(30)', { deg: true }).value, 0.5);
  assert.equal(evalCalc('5!').value, 120);
  assert.equal(evalCalc('2(3+4)').value, 14);
  assert.equal(evalCalc('sqrt(144)+log(100)').value, 14);
  assert.equal(evalCalc('1/0').ok, false);
});

test('toolkit: alarmes, timers, cronômetro e pomodoro', () => {
  const alm = createAlarm({ hour: 8, minute: 30, days: [1, 3, 5] });
  const base = new Date(2026, 11, 29, 9, 0, 0).getTime(); // Terça-feira
  const next = new Date(nextAlarmMs(alm, base));
  assert.equal(next.getDay(), 3); // Quarta-feira
  assert.equal(next.getHours(), 8);
  assert.equal(next.getMinutes(), 30);

  let t = createTimer({ label: 'Chá', durationSec: 120 });
  t = startTimer(t, 1000);
  assert.equal(timerRemainingMs(t, 31000), 90000);
  t = pauseTimer(t, 31000);
  assert.equal(t.running, false);
  assert.equal(t.leftMs, 90000);

  let sw = defaultStopwatch();
  sw = toggleStopwatch(sw, 0);
  sw = lapStopwatch(sw, 1500);
  assert.equal(sw.laps.length, 1);
  assert.equal(sw.laps[0].deltaMs, 1500);

  let pomo = defaultPomo();
  pomo = nextPomoPhase(pomo);
  assert.equal(pomo.phase, 'short');
  assert.equal(pomo.completedRounds, 1);
});

test('launcher-apps: pastas, modo texto e renomeação livre', () => {
  let cfg = defaultAppsConfig();
  cfg = addPinnedApp(cfg, { packageName: 'com.whatsapp', label: 'WhatsApp' });
  cfg = renameAppAlias(cfg, 'com.whatsapp', 'Comunicação');
  cfg = createFolder(cfg, 'Essenciais');
  const fid = cfg.folders[0].id;
  cfg = moveAppToFolder(cfg, 'com.whatsapp', fid);
  const g = groupedApps(cfg);
  assert.equal(g.loose.length, 0);
  assert.equal(g.folders[0].apps.length, 1);
  assert.equal(displayAppName(g.folders[0].apps[0]), 'Comunicação');

  cfg = deleteFolder(cfg, fid);
  assert.equal(groupedApps(cfg).loose.length, 1);
  cfg = removePinnedApp(cfg, 'com.whatsapp');
  assert.equal(groupedApps(cfg).loose.length, 0);
});

test('wellbeing: escurecimento gradual, bloqueio, horários e modo estrito', () => {
  const rule = defaultRule('com.instagram.android', 'Instagram');
  rule.dailyLimitMin = 30;
  rule.sessionLimitMin = 10;
  rule.dimEnabled = true;
  rule.dimDurationSec = 60;
  rule.cooldownMin = 15;

  const ok = computeDimState({ sessionElapsedSec: 120, dailyUsedSec: 300, rule, nowMs: 1000 });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.alpha, 0);

  const midDim = computeDimState({ sessionElapsedSec: 570, dailyUsedSec: 600, rule, nowMs: 1000 });
  assert.equal(midDim.state, 'dimming');
  assert.equal(midDim.alpha, Math.round(0.5 * MAX_DIM_ALPHA * 1000) / 1000);

  const blocked = computeDimState({ sessionElapsedSec: 605, dailyUsedSec: 605, rule, nowMs: 1000 });
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.cooldownLeftSec, 900);

  const night = new Date(2026, 11, 29, 23, 30);
  assert.equal(isInSchedule([{ start: '22:00', end: '07:00', days: [0, 1, 2, 3, 4, 5, 6] }], night), true);
  assert.equal(isStrictActive({ strictModeUntil: 5000 }, 1000), true);
  assert.equal(isStrictActive({ strictModeUntil: 500 }, 1000), false);
});

test('boot: settings.js e launcher.js carregam sem erro de ciclo/TDZ', async () => {
  const settings = await import('../js/views/settings.js');
  const launcher = await import('../js/views/launcher.js');
  assert.equal(typeof settings.settingsView?.render, 'function');
  assert.equal(typeof launcher.mountLauncherShell, 'function');
});
