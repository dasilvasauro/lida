// Motor de linguagem natural (NLP v2) + normalizador de voz em português do Lida Launcher.
import { addDays, weekday, norm, pad, parseISO, isoOf } from '../lib/util.js';

const WD = {
  domingo: 0, dom: 0,
  segunda: 1, seg: 1,
  terca: 2, ter: 2,
  quarta: 3, qua: 3,
  quinta: 4, qui: 4,
  sexta: 5, sex: 5,
  sabado: 6, sab: 6,
};
const WD_RE = '(domingo|segunda|terca|quarta|quinta|sexta|sabado|dom|seg|ter|qua|qui|sex|sab)(?:-feira)?';
const MONTH_MAP = {
  janeiro: 1, jan: 1, fevereiro: 2, fev: 2, marco: 3, mar: 3, abril: 4, abr: 4,
  maio: 5, mai: 5, junho: 6, jun: 6, julho: 7, jul: 7, agosto: 8, ago: 8,
  setembro: 9, set: 9, outubro: 10, out: 10, novembro: 11, nov: 11, dezembro: 12, dez: 12,
};
const MONTH_RE = '(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)';

const STOPWORDS = new Set([
  'para', 'com', 'sem', 'por', 'que', 'dos', 'das', 'nos', 'nas', 'uma', 'uns', 'umas',
  'isso', 'esse', 'essa', 'este', 'esta', 'como', 'mais', 'menos', 'muito', 'muita',
  'sobre', 'entre', 'apos', 'antes', 'depois', 'ate', 'desde', 'pelo', 'pela', 'pelos',
  'pelas', 'num', 'numa', 'seu', 'sua', 'seus', 'suas', 'meu', 'minha', 'meus', 'minhas',
  'hoje', 'amanha', 'ontem', 'dia', 'dias', 'semana', 'mes', 'ano', 'hora', 'horas',
  'min', 'minuto', 'minutos', 'todo', 'toda', 'todos', 'todas', 'cada', 'vez', 'vezes',
  'fazer', 'ver', 'ir', 'dar', 'ter', 'ser', 'estar', 'nao', 'sim', 'mas', 'ou', 'e',
]);

export const DEFAULT_ALIASES = {
  manha: { time: '08:00' },
  'meio-dia': { time: '12:00' },
  'meio dia': { time: '12:00' },
  tarde: { time: '14:00' },
  'fim do dia': { time: '18:00' },
  noite: { time: '20:00' },
  'meia-noite': { time: '23:59' },
  'meia noite': { time: '23:59' },
  madrugada: { time: '04:00' },
};

const DICT_KEY = 'lida.nlp.dict.v1';

function fold(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const SPOKEN_NUM = {
  uma: 1, um: 1, duas: 2, dois: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9,
  dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16,
  dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50,
};

// Normaliza frases faladas no reconhecimento de voz do Android:
//   "duas e meia da tarde" -> "14:30", "dez da manhã" -> "10:00", "vinte minutos" -> "20 minutos"
export function normalizeSpokenPt(raw) {
  let s = ` ${String(raw ?? '').trim()} `;
  // Converte "X e meia da tarde/noite/manhã"
  s = s.replace(/\b(\d{1,2}|uma|um|duas|dois|tres|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\s+e\s+meia\s+da\s+(tarde|noite)\b/gi, (_, h) => {
    let n = /^\d+$/.test(h) ? Number(h) : SPOKEN_NUM[fold(h)] || 0;
    if (n >= 1 && n < 12) n += 12;
    return `${pad(n)}:30`;
  });
  s = s.replace(/\b(\d{1,2}|uma|um|duas|dois|tres|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\s+e\s+meia(?:\s+da\s+manha|\s+da\s+manhã)?\b/gi, (_, h) => {
    const n = /^\d+$/.test(h) ? Number(h) : SPOKEN_NUM[fold(h)] || 0;
    return `${pad(n)}:30`;
  });
  // "X da tarde / da noite" -> 24h
  s = s.replace(/\b(\d{1,2}|uma|um|duas|dois|tres|três|quatro|cinco|seis|sete|oito|nove|dez|onze)\s*(?:h|horas?)?\s+da\s+(tarde|noite)\b/gi, (_, h) => {
    let n = /^\d+$/.test(h) ? Number(h) : SPOKEN_NUM[fold(h)] || 0;
    if (n >= 1 && n < 12) n += 12;
    return `${pad(n)}:00`;
  });
  // "X da manhã" -> HH:00
  s = s.replace(/\b(\d{1,2}|uma|um|duas|dois|tres|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\s*(?:h|horas?)?\s+da\s+(?:manha|manhã)\b/gi, (_, h) => {
    const n = /^\d+$/.test(h) ? Number(h) : SPOKEN_NUM[fold(h)] || 0;
    return `${pad(n)}:00`;
  });
  // Números falados antes de unidades de tempo
  s = s.replace(/\b(uma|um|duas|dois|três|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta)\s+(minuto|minutos|hora|horas|dia|dias|semana|semanas)\b/gi, (_, w, u) => {
    const n = SPOKEN_NUM[fold(w)];
    return n != null ? `${n} ${u}` : `${w} ${u}`;
  });
  return s.replace(/\s+/g, ' ').trim();
}

function nextWeekday(today, wd, includeToday = false) {
  const cur = weekday(today);
  let diff = (wd - cur + 7) % 7;
  if (diff === 0 && !includeToday) diff = 7;
  return addDays(today, diff);
}

function lastDayOfMonth(iso) {
  const [y, m] = iso.split('-').map(Number);
  return isoOf(new Date(y, m, 0));
}

function firstBusinessDayOfNextMonth(iso) {
  const [y, m] = iso.split('-').map(Number);
  const dt = new Date(y, m, 1);
  while (dt.getDay() === 0 || dt.getDay() === 6) dt.setDate(dt.getDate() + 1);
  return isoOf(dt);
}

function nextMonthSameDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(y, m + 1, 0).getDate();
  return isoOf(new Date(y, m, Math.min(d, last)));
}

const fmtHHMM = (h, m) => `${pad(h)}:${pad(m)}`;

/* ---------- Dicionário adaptativo ---------- */
export function createDictionary() {
  return { aliases: { ...DEFAULT_ALIASES }, learned: {} };
}

export function loadDictionary() {
  try {
    const raw = localStorage.getItem(DICT_KEY);
    if (!raw) return createDictionary();
    const parsed = JSON.parse(raw);
    return {
      aliases: { ...DEFAULT_ALIASES, ...(parsed.aliases || {}) },
      learned: parsed.learned && typeof parsed.learned === 'object' ? parsed.learned : {},
    };
  } catch {
    return createDictionary();
  }
}

export function saveDictionary(dict) {
  try {
    localStorage.setItem(DICT_KEY, JSON.stringify(dict));
  } catch {
    /* sem armazenamento */
  }
  return dict;
}

export function setAlias(dict, phrase, rule) {
  const k = fold(phrase).replace(/\s+/g, ' ').trim();
  if (!k) return dict;
  const clean = {};
  if (rule?.time) clean.time = rule.time;
  if (rule?.priority) clean.priority = rule.priority;
  if (rule?.projectName) clean.projectName = rule.projectName;
  if (Array.isArray(rule?.tags) && rule.tags.length) clean.tags = rule.tags;
  if (rule?.recurrence) clean.recurrence = rule.recurrence;
  if (rule?.duration) clean.duration = Number(rule.duration);
  dict.aliases = { ...(dict.aliases || {}), [k]: clean };
  return dict;
}

export function removeAlias(dict, phrase) {
  const k = fold(phrase).replace(/\s+/g, ' ').trim();
  if (dict?.aliases) delete dict.aliases[k];
  return dict;
}

function tokenizeTitle(title) {
  return [...new Set(
    fold(title)
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t)),
  )];
}

function bumpStat(bucket, field, value) {
  if (!value) return;
  const key = String(value);
  bucket[field] ||= {};
  bucket[field][key] = (bucket[field][key] || 0) + 1;
}

export function learnFromTask(dict, task, { projects = [], tags = [] } = {}) {
  const d = dict || createDictionary();
  d.learned ||= {};
  const tokens = tokenizeTitle(task?.title || '');
  if (!tokens.length) return d;
  const projName = task?.projectId ? projects.find((p) => p.id === task.projectId)?.name : task?.projectName;
  const tagNames = (task?.tags || []).map((tid) => tags.find((tg) => tg.id === tid)?.name).filter(Boolean);
  for (const tok of tokens) {
    d.learned[tok] ||= { count: 0, fields: {} };
    const entry = d.learned[tok];
    entry.count = (entry.count || 0) + 1;
    entry.updatedAt = Date.now();
    if (projName) bumpStat(entry.fields, 'projectName', projName);
    if (task?.priority && task.priority !== 'P4') bumpStat(entry.fields, 'priority', task.priority);
    if (task?.time) bumpStat(entry.fields, 'time', task.time);
    for (const tn of tagNames) bumpStat(entry.fields, 'tag', tn);
  }
  return d;
}

export function rejectSuggestion(dict, token, field) {
  const k = fold(token).trim();
  const entry = dict?.learned?.[k];
  if (!entry) return dict;
  if (field && entry.fields?.[field]) delete entry.fields[field];
  else delete dict.learned[k];
  return dict;
}

function pickLearned(entry, field, minCount = 2, minRatio = 0.6) {
  if (!entry || entry.count < minCount) return null;
  const counts = entry.fields?.[field];
  if (!counts) return null;
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return null;
  const [bestVal, bestCount] = entries[0];
  const total = entries.reduce((a, [, c]) => a + c, 0);
  if (bestCount >= minCount && bestCount / Math.max(total, 1) >= minRatio) return bestVal;
  return null;
}

export function listLearnedRules(dict) {
  const out = [];
  for (const [token, entry] of Object.entries(dict?.learned || {})) {
    const row = { token, count: entry.count || 0, suggestions: {} };
    for (const f of ['projectName', 'priority', 'time', 'tag']) {
      const val = pickLearned(entry, f);
      if (val) row.suggestions[f] = val;
    }
    if (Object.keys(row.suggestions).length) out.push(row);
  }
  return out.sort((a, b) => b.count - a.count);
}

const WDS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
function shortRecLabel(r) {
  if (!r) return '';
  if (r.type === 'daily') return r.every > 1 ? `A cada ${r.every} dias` : 'Todo dia';
  if (r.type === 'weekly') {
    const ds = [...(r.weekdays || [])].sort((a, b) => a - b);
    if (ds.length === 5 && ds.join() === '1,2,3,4,5') return 'Dias úteis';
    if (ds.length === 2 && ds.join() === '0,6') return 'Fins de semana';
    if (r.every > 1) return `A cada ${r.every} sem`;
    return ds.length ? `Toda ${ds.map((d) => WDS_SHORT[d]).join(', ')}` : 'Semanal';
  }
  if (r.type === 'monthly') return r.every > 1 ? `A cada ${r.every} meses` : r.dayOfMonth ? `Dia ${r.dayOfMonth}/mês` : 'Mensal';
  if (r.type === 'yearly') return 'Anual';
  return 'Repete';
}

function shortDateLabel(iso, today) {
  if (iso === today) return 'Hoje';
  if (iso === addDays(today, 1)) return 'Amanhã';
  if (iso === addDays(today, 2)) return 'Depois de amanhã';
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/* ---------- Parser principal ---------- */
export function parseNatural(input, { today, nowDate = null, projects = [], tags = [], dictionary = null, spoken = false } = {}) {
  const baseDate = nowDate || new Date();
  const normalized = spoken ? normalizeSpokenPt(input) : String(input ?? '');
  let text = ` ${normalized.normalize('NFC')} `;
  const out = {
    title: '',
    due: null,
    time: null,
    duration: null,
    kind: null,
    priority: null,
    projectId: null,
    projectName: null,
    tags: [],
    newTags: [],
    recurrence: null,
    tokens: [],
    chips: [],
  };
  const dict = dictionary || { aliases: DEFAULT_ALIASES, learned: {} };
  const addChip = (kind, label, raw = '', extra = {}) => out.chips.push({ kind, label, raw: raw.trim(), ...extra });

  const take = (re, fn) => {
    const f = fold(text);
    const m = re.exec(f);
    if (!m) return false;
    const raw = text.slice(m.index, m.index + m[0].length);
    if (fn(m, raw) === false) return false;
    out.tokens.push(raw.trim());
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    return true;
  };

  /* 1. Repetições (mais específicas antes das genéricas) */
  take(/\s(?:todo )?dia (\d{1,2}) (?:de )?todo mes(?=\s)/, (m, raw) => {
    const dom = Number(m[1]);
    if (dom < 1 || dom > 31) return false;
    out.recurrence = { type: 'monthly', dayOfMonth: dom, every: 1 };
    addChip('recurrence', shortRecLabel(out.recurrence), raw);
  });
  take(/\stodo mes (?:no )?dia (\d{1,2})(?=\s)/, (m, raw) => {
    const dom = Number(m[1]);
    if (dom < 1 || dom > 31) return false;
    out.recurrence = { type: 'monthly', dayOfMonth: dom, every: 1 };
    addChip('recurrence', shortRecLabel(out.recurrence), raw);
  });
  if (!out.recurrence) {
    take(/\s(todos os dias|todo dia|diariamente)(?=\s)/, (_, raw) => {
      out.recurrence = { type: 'daily', every: 1 };
      addChip('recurrence', shortRecLabel(out.recurrence), raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(?:a cada|de) (\d{1,3})(?: em \1)? dias?(?=\s)/, (m, raw) => {
      const n = Number(m[1]);
      if (n < 1 || n > 365) return false;
      out.recurrence = { type: 'daily', every: n };
      addChip('recurrence', shortRecLabel(out.recurrence), raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(dias uteis|todo dia util|de segunda a sexta(?:-feira)?)(?=\s)/, (_, raw) => {
      out.recurrence = { type: 'weekly', weekdays: [1, 2, 3, 4, 5], every: 1 };
      addChip('recurrence', 'Dias úteis', raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(todo fim de semana|todos os fins de semana|fins de semana)(?=\s)/, (_, raw) => {
      out.recurrence = { type: 'weekly', weekdays: [0, 6], every: 1 };
      addChip('recurrence', 'Fins de semana', raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(quinzenalmente|a cada duas semanas|de duas em duas semanas)(?=\s)/, (_, raw) => {
      out.recurrence = { type: 'weekly', every: 2, weekdays: [weekday(today)] };
      addChip('recurrence', 'A cada 2 sem', raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(?:a cada|de) (\d{1,2})(?: em \1)? semanas?(?=\s)/, (m, raw) => {
      const n = Number(m[1]);
      if (n < 1 || n > 52) return false;
      out.recurrence = { type: 'weekly', every: n, weekdays: [weekday(today)] };
      addChip('recurrence', shortRecLabel(out.recurrence), raw);
    });
  }
  const ONE_WD = `${WD_RE}s?`;
  if (!out.recurrence) {
    take(new RegExp(`\\s(?:toda|todo|todas as|todos os) (${ONE_WD}(?:(?:, ?| e )${ONE_WD})*)(?=\\s)`), (m, raw) => {
      const days = [...new Set([...m[1].matchAll(new RegExp(WD_RE, 'g'))].map((x) => WD[x[1]]))].sort((a, b) => a - b);
      if (!days.length) return false;
      out.recurrence = { type: 'weekly', weekdays: days, every: 1 };
      out.due = days.map((d) => nextWeekday(today, d, true)).sort()[0];
      addChip('recurrence', shortRecLabel(out.recurrence), raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(toda semana|semanalmente)(?=\s)/, (_, raw) => {
      out.recurrence = { type: 'weekly', weekdays: [weekday(out.due || today)], every: 1 };
      addChip('recurrence', 'Semanal', raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(?:a cada|de) (\d{1,2})(?: em \1)? meses?(?=\s)/, (m, raw) => {
      const n = Number(m[1]);
      if (n < 1 || n > 24) return false;
      out.recurrence = { type: 'monthly', every: n, dayOfMonth: Number((out.due || today).slice(8)) };
      addChip('recurrence', shortRecLabel(out.recurrence), raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(todo mes|mensalmente)(?=\s)/, (_, raw) => {
      out.recurrence = { type: 'monthly', every: 1, dayOfMonth: Number((out.due || today).slice(8)) };
      addChip('recurrence', 'Mensal', raw);
    });
  }
  if (!out.recurrence) {
    take(/\s(todo ano|anualmente)(?=\s)/, (_, raw) => {
      const base = out.due || today;
      out.recurrence = { type: 'yearly', every: 1, dayOfMonth: Number(base.slice(8)), monthOfYear: Number(base.slice(5, 7)) - 1 };
      addChip('recurrence', 'Anual', raw);
    });
  }

  /* 2. Intervalo "das HHh às HHh" */
  take(/\s(?:das|de) (\d{1,2})(?::(\d{2})|h(\d{2})?)?\s+(?:as|a|ate(?: as)?)\s+(\d{1,2})(?::(\d{2})|h(\d{2})?)?(?=\s)/, (m, raw) => {
    const h1 = Number(m[1]);
    const m1 = Number(m[2] || m[3] || 0);
    const h2 = Number(m[4]);
    const m2 = Number(m[5] || m[6] || 0);
    if (h1 > 23 || m1 > 59 || h2 > 23 || m2 > 59) return false;
    const startMin = h1 * 60 + m1;
    let endMin = h2 * 60 + m2;
    if (endMin <= startMin) endMin += 24 * 60;
    out.time = fmtHHMM(h1, m1);
    out.duration = endMin - startMin;
    out.kind = 'timed';
    addChip('time', `${out.time} (${out.duration}m)`, raw);
  });

  /* 3. Duração "por/durante N min/h" */
  take(/\s(?:por|durante) (\d{1,3})\s*(min|mins|minuto|minutos|h|hr|hrs|hora|horas)(?=\s)/, (m, raw) => {
    const val = Number(m[1]);
    const isHour = /^h/.test(m[2]);
    const dur = isHour ? val * 60 : val;
    if (dur < 1 || dur > 720) return false;
    out.duration = dur;
    out.kind = 'timed';
    addChip('duration', isHour ? `${val}h` : `${val} min`, raw);
  });

  /* 4. Datas relativas e com preposições */
  take(/\s(?:daqui a|em) (\d{1,3})\s*(min|mins|minuto|minutos|h|hr|hrs|hora|horas)(?=\s)/, (m, raw) => {
    const val = Number(m[1]);
    const isHour = /^h/.test(m[2]);
    const future = new Date(baseDate.getTime() + val * (isHour ? 3600000 : 60000));
    out.due = isoOf(future);
    out.time = fmtHHMM(future.getHours(), future.getMinutes());
    addChip('due', `${shortDateLabel(out.due, today)} ${out.time}`, raw);
  });
  take(/\s(?:para |ate )?(?:daqui a|em) (\d{1,3}) semanas?(?=\s)/, (m, raw) => {
    out.due = addDays(today, Number(m[1]) * 7);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?(?:daqui a|em) (\d{1,3}) dias?(?=\s)/, (m, raw) => {
    out.due = addDays(today, Number(m[1]));
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?ultimo dia (?:do |deste )?mes(?=\s)/, (_, raw) => {
    out.due = lastDayOfMonth(today);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?primeiro dia util(?: do proximo mes| do mes que vem)?(?=\s)/, (_, raw) => {
    out.due = firstBusinessDayOfNextMonth(today);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?(?:no )?mes que vem(?=\s)/, (_, raw) => {
    out.due = nextMonthSameDay(today);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?(?:no |neste )?fim de semana(?=\s)/, (_, raw) => {
    out.due = nextWeekday(today, 6, false);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?(depois de amanha)(?=\s)/, (_, raw) => {
    out.due = addDays(today, 2);
    addChip('due', 'Depois de amanhã', raw);
  });
  take(/\s(?:para |ate )?(amanha)(?=\s)/, (_, raw) => {
    out.due = addDays(today, 1);
    addChip('due', 'Amanhã', raw);
  });
  take(/\s(?:para |ate )?(hoje)(?=\s)/, (_, raw) => {
    out.due = today;
    addChip('due', 'Hoje', raw);
  });
  take(/\s(?:para |ate )?(?:na )?(proxima semana|semana que vem)(?=\s)/, (_, raw) => {
    out.due = nextWeekday(today, 1, false);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(new RegExp(`\\s(?:(?:para|ate)\\s+)?(?:(?:na|no|nesta|neste|proxima|proximo)\\s+)?${WD_RE}(?=\\s)`), (m, raw) => {
    if (out.due) return false;
    out.due = nextWeekday(today, WD[m[1]], false);
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(new RegExp(`\\s(?:para |ate |no )?(?:dia )?(\\d{1,2}) de ${MONTH_RE}(?: de (\\d{2,4}))?(?=\\s)`), (m, raw) => {
    const d = Number(m[1]);
    const mo = MONTH_MAP[m[2]];
    if (!mo || d < 1 || d > 31) return false;
    let y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number(today.slice(0, 4));
    let iso = `${y}-${pad(mo)}-${pad(d)}`;
    if (!m[3] && iso < today) iso = `${y + 1}-${pad(mo)}-${pad(d)}`;
    out.due = iso;
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate |no dia )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/, (m, raw) => {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    if (d < 1 || d > 31 || mo < 1 || mo > 12) return false;
    let y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number(today.slice(0, 4));
    let iso = `${y}-${pad(mo)}-${pad(d)}`;
    if (!m[3] && iso < today) iso = `${y + 1}-${pad(mo)}-${pad(d)}`;
    out.due = iso;
    addChip('due', shortDateLabel(out.due, today), raw);
  });
  take(/\s(?:para |ate )?(?:no )?dia (\d{1,2})(?=\s)/, (m, raw) => {
    const d = Number(m[1]);
    if (d < 1 || d > 31) return false;
    let [y, mo] = today.split('-').map(Number);
    if (d < Number(today.slice(8))) mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
    out.due = `${y}-${pad(mo)}-${pad(Math.min(d, new Date(y, mo, 0).getDate()))}`;
    addChip('due', shortDateLabel(out.due, today), raw);
  });

  /* 5. Horários */
  if (!out.time) {
    take(/\s(?:por volta das?|antes das?|ate as?|as|a)?\s*(\d{1,2})(?::(\d{2})|h(\d{2})?)(?=\s)/, (m, raw) => {
      const h = Number(m[1]);
      const min = Number(m[2] || m[3] || 0);
      if (h > 23 || min > 59) return false;
      out.time = fmtHHMM(h, min);
      addChip('time', out.time, raw);
    });
  }
  if (!out.time) {
    take(/\s(?:por volta das?|antes das?|ate as?|as) (\d{1,2})(?=\s)/, (m, raw) => {
      const h = Number(m[1]);
      if (h > 23) return false;
      out.time = fmtHHMM(h, 0);
      addChip('time', out.time, raw);
    });
  }

  /* 6. Prioridade */
  take(/\sp([0-4])(?=\s)/, (m, raw) => {
    out.priority = `P${m[1]}`;
    addChip('priority', out.priority, raw);
  });
  if (!out.priority) {
    take(/\s(urgente|critico|critica|prioridade maxima)(?=\s)/, (_, raw) => {
      out.priority = 'P0';
      addChip('priority', 'P0', raw);
    });
  }
  if (!out.priority) {
    take(/\s(importante|alta prioridade|prioridade alta)(?=\s)/, (_, raw) => {
      out.priority = 'P1';
      addChip('priority', 'P1', raw);
    });
  }

  /* 7. #projeto e @etiqueta */
  take(/\s#([\w\u00C0-\u024F-]+)(?=\s)/, (m, raw) => {
    const key = norm(m[1].replace(/_/g, ' '));
    const p = projects.find((x) => norm(x.name) === key) || projects.find((x) => norm(x.name).startsWith(key));
    if (!p) return false;
    out.projectId = p.id;
    out.projectName = p.name;
    addChip('project', `#${p.name}`, raw);
  });
  let guard = 0;
  while (guard++ < 8 && take(/\s@([\w\u00C0-\u024F-]+)(?=\s)/, (_, raw) => {
    const name = raw.trim().slice(1);
    const t = tags.find((x) => norm(x.name) === norm(name));
    if (t) out.tags.push(t.id);
    else out.newTags.push(name);
    addChip('tag', `@${t ? t.name : name}`, raw);
  }));

  /* 8. Projeto por preposição */
  if (!out.projectId && projects.length) {
    take(/\s(?:no projeto|projeto) ([\w\u00C0-\u024F-]+)(?=\s)/, (m, raw) => {
      const key = norm(m[1]);
      const p = projects.find((x) => norm(x.name) === key || norm(x.name).startsWith(key));
      if (!p) return false;
      out.projectId = p.id;
      out.projectName = p.name;
      addChip('project', `#${p.name}`, raw);
    });
  }
  if (!out.projectId && projects.length) {
    const sorted = [...projects].sort((a, b) => (b.name || '').length - (a.name || '').length);
    for (const p of sorted) {
      const pn = fold(p.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!pn) continue;
      if (take(new RegExp(`\\s(?:em|no|na) ${pn}(?=\\s)`), (_, raw) => {
        out.projectId = p.id;
        out.projectName = p.name;
        addChip('project', `#${p.name}`, raw);
      })) break;
    }
  }

  /* 9. Aliases personalizados */
  const aliases = dict.aliases || {};
  const aliasKeys = Object.keys(aliases).sort((a, b) => b.length - a.length);
  for (const key of aliasKeys) {
    const rule = aliases[key];
    if (!rule) continue;
    const escaped = fold(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\s(?:de |a |ao |na |no |pela |pelo )?${escaped}(?=\\s)`);
    const f = fold(text);
    const m = re.exec(f);
    if (!m) continue;
    let applied = false;
    if (rule.time && !out.time) {
      out.time = rule.time;
      addChip('time', rule.time, text.slice(m.index, m.index + m[0].length), { learned: !DEFAULT_ALIASES[key], field: 'time', token: key });
      applied = true;
    }
    if (rule.priority && !out.priority) {
      out.priority = rule.priority;
      addChip('priority', rule.priority, text.slice(m.index, m.index + m[0].length), { learned: true, field: 'priority', token: key });
      applied = true;
    }
    if (rule.projectName && !out.projectId) {
      const p = projects.find((x) => norm(x.name) === norm(rule.projectName));
      if (p) {
        out.projectId = p.id;
        out.projectName = p.name;
        addChip('project', `#${p.name}`, text.slice(m.index, m.index + m[0].length), { learned: true, field: 'projectName', token: key });
        applied = true;
      }
    }
    if (rule.duration && !out.duration) {
      out.duration = Number(rule.duration);
      out.kind = 'timed';
      addChip('duration', `${out.duration} min`, text.slice(m.index, m.index + m[0].length), { learned: true, field: 'duration', token: key });
      applied = true;
    }
    if (rule.recurrence && !out.recurrence) {
      out.recurrence = rule.recurrence;
      addChip('recurrence', shortRecLabel(out.recurrence), text.slice(m.index, m.index + m[0].length), { learned: true, field: 'recurrence', token: key });
      applied = true;
    }
    if (applied) {
      const raw = text.slice(m.index, m.index + m[0].length);
      out.tokens.push(raw.trim());
      text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    }
  }

  out.title = text.replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').trim();

  /* 10. Inferências aprendidas */
  const titleTokens = tokenizeTitle(out.title);
  for (const tok of titleTokens) {
    const entry = dict.learned?.[tok];
    if (!entry) continue;
    if (!out.projectId) {
      const pn = pickLearned(entry, 'projectName');
      if (pn) {
        const p = projects.find((x) => norm(x.name) === norm(pn));
        if (p) {
          out.projectId = p.id;
          out.projectName = p.name;
          addChip('project', `#${p.name}`, tok, { learned: true, field: 'projectName', token: tok });
        }
      }
    }
    if (!out.priority) {
      const pr = pickLearned(entry, 'priority');
      if (pr) {
        out.priority = pr;
        addChip('priority', pr, tok, { learned: true, field: 'priority', token: tok });
      }
    }
    if (!out.time) {
      const tm = pickLearned(entry, 'time');
      if (tm) {
        out.time = tm;
        addChip('time', tm, tok, { learned: true, field: 'time', token: tok });
      }
    }
    const tn = pickLearned(entry, 'tag');
    if (tn) {
      const tg = tags.find((x) => norm(x.name) === norm(tn));
      if (tg && !out.tags.includes(tg.id)) {
        out.tags.push(tg.id);
        addChip('tag', `@${tg.name}`, tok, { learned: true, field: 'tag', token: tok });
      }
    }
  }

  if (out.recurrence && !out.due) out.due = today;
  if (out.time && !out.due) out.due = today;
  return out;
}

export function describeAliasRule(rule) {
  const parts = [];
  if (rule?.time) parts.push(`às ${rule.time}`);
  if (rule?.duration) parts.push(`${rule.duration} min`);
  if (rule?.priority) parts.push(rule.priority);
  if (rule?.projectName) parts.push(`#${rule.projectName}`);
  if (rule?.recurrence) parts.push(shortRecLabel(rule.recurrence));
  return parts.join(' · ') || 'sem regra';
}

export { parseISO };
