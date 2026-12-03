// Sons do Lida.
// Todos são sintetizados na hora com a Web Audio API: nenhum arquivo para baixar, funcionam offline
// e no APK. São curtos, suaves e com volume baixo por padrão.
// Preferências do aparelho (não sincronizadas): ligado/desligado, volume e conjunto de sons.
import { isEssential, lsKey } from '../edition.js';

const keySound = () => lsKey('sound');

export const SOUND_PACKS = {
  padrao: { name: 'Padrão', desc: 'Equilibrado e nítido (original do Lida)', pitch: 1, wave: 'sine', altWave: 'triangle', durMul: 1, gainMul: 1 },
  suave: { name: 'Suave', desc: 'Notas mais graves e calmas para foco', pitch: 0.78, wave: 'sine', altWave: 'sine', durMul: 1.25, gainMul: 0.85 },
  cristal: { name: 'Cristal', desc: 'Toques agudos e leves como sino de vidro', pitch: 1.26, wave: 'sine', altWave: 'sine', durMul: 1.15, gainMul: 0.9 },
  minimal: { name: 'Minimalista', desc: 'Cliques discretos e ultra-curtos', pitch: 1.05, wave: 'triangle', altWave: 'sine', durMul: 0.55, gainMul: 0.7 },
  retro: { name: 'Retrô', desc: 'Timbre clássico inspirado em sintetizadores 8-bit', pitch: 1, wave: 'triangle', altWave: 'square', durMul: 0.85, gainMul: 0.65 },
};
export const SOUND_PACK_ORDER = ['padrao', 'suave', 'cristal', 'minimal', 'retro'];
export const soundPackUnlocked = () => true; // Todos os conjuntos de sons liberados (garantido no Essential).

let ctx = null;
let master = null;

export function soundPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(keySound()) || '{}');
    const pack = SOUND_PACKS[raw.pack] ? raw.pack : 'padrao';
    return { on: true, volume: 0.6, ...raw, pack };
  } catch {
    return { on: true, volume: 0.6, pack: 'padrao' };
  }
}
export function setSoundPrefs(p) {
  const next = { ...soundPrefs(), ...p };
  if (!SOUND_PACKS[next.pack]) next.pack = 'padrao';
  try {
    localStorage.setItem(keySound(), JSON.stringify(next));
  } catch {
    /* sem armazenamento */
  }
  if (master) master.gain.value = next.volume * 0.5;
  return next;
}

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = soundPrefs().volume * 0.5;
    // Compressor leve: vários sons seguidos não estouram.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 4;
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// O navegador só libera áudio depois de um toque do usuário: o primeiro toque "acorda" o contexto.
export function initSound() {
  const wake = () => {
    if (soundPrefs().on) audio();
    window.removeEventListener('pointerdown', wake, true);
    window.removeEventListener('keydown', wake, true);
  };
  window.addEventListener('pointerdown', wake, true);
  window.addEventListener('keydown', wake, true);
}

function activePack() {
  return SOUND_PACKS[soundPrefs().pack] || SOUND_PACKS.padrao;
}

// Uma nota com envelope (ataque curto, decaimento exponencial), adaptada ao conjunto de sons ativo.
function note(freq, { at = 0, dur = 0.18, type = 'sine', gain = 0.35, to = null, attack = 0.006 } = {}) {
  const c = ctx;
  const pk = activePack();
  const f = freq * pk.pitch;
  const d = Math.max(0.03, dur * pk.durMul);
  const gVal = Math.max(0.001, gain * pk.gainMul);
  const wave = type === 'triangle' ? pk.altWave : pk.wave;
  const t = c.currentTime + at;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = wave;
  o.frequency.setValueAtTime(f, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to * pk.pitch, t + d);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gVal, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + d + 0.02);
}

// Escala pentatônica (soa bem em qualquer sequência): usada no progresso de sprints e metas.
const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760];

const SOUNDS = {
  // Tarefa concluída: "plim" de duas notas subindo.
  complete() {
    note(880, { dur: 0.12, gain: 0.28 });
    note(1318.51, { at: 0.07, dur: 0.22, gain: 0.3 });
    note(2637, { at: 0.07, dur: 0.12, gain: 0.05 });
  },
  // Desmarcar: uma nota curta, mais grave.
  uncheck() {
    note(523.25, { dur: 0.09, gain: 0.18, type: 'triangle' });
  },
  // Subtarefa ou item de rotina: um clique agudo bem curto.
  tick() {
    note(1567.98, { dur: 0.05, gain: 0.14, type: 'triangle' });
  },
  // Progresso (sprint, meta de hábito): sobe na escala conforme a fração concluída (0–1).
  progress({ fraction = 0 } = {}) {
    const i = Math.min(PENTA.length - 1, Math.round(fraction * (PENTA.length - 1)));
    note(PENTA[i], { dur: 0.14, gain: 0.26 });
    if (fraction >= 1) note(PENTA[i] * 1.5, { at: 0.08, dur: 0.3, gain: 0.22 });
  },
  // Ouro ou XP recebido.
  coin() {
    note(1318.51, { dur: 0.07, gain: 0.2, type: 'triangle' });
    note(1975.53, { at: 0.06, dur: 0.18, gain: 0.2, type: 'triangle' });
  },
  // Subiu de nível: arpejo maior com brilho no fim.
  levelup() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => note(f, { at: i * 0.09, dur: 0.32, gain: 0.26, type: 'triangle' }));
    note(2093, { at: 0.36, dur: 0.6, gain: 0.08 });
    note(1046.5, { at: 0.36, dur: 0.7, gain: 0.18 });
  },
  // Foco / power-up ativado: subida rápida.
  powerup() {
    note(440, { dur: 0.22, gain: 0.2, to: 1320, type: 'triangle' });
    note(1760, { at: 0.18, dur: 0.16, gain: 0.12 });
  },
  // Compra na loja.
  purchase() {
    note(987.77, { dur: 0.08, gain: 0.2, type: 'triangle' });
    note(1318.51, { at: 0.07, dur: 0.08, gain: 0.2, type: 'triangle' });
    note(1975.53, { at: 0.14, dur: 0.24, gain: 0.18 });
  },
  // Punição ou falha: descida grave e curta, sem drama.
  penalty() {
    note(330, { dur: 0.22, gain: 0.22, to: 220 });
  },
  // Copo de água: gota.
  water() {
    note(1250, { dur: 0.12, gain: 0.25, to: 480 });
    note(900, { at: 0.06, dur: 0.08, gain: 0.08, to: 1300 });
  },
  // Fim de um ciclo do Pomodoro: sino com harmônicos.
  bell() {
    note(880, { dur: 1.6, gain: 0.3, attack: 0.004 });
    note(1760, { dur: 0.9, gain: 0.08, attack: 0.004 });
    note(2640, { dur: 0.5, gain: 0.04, attack: 0.004 });
  },
  // Erro de validação.
  error() {
    note(311.13, { dur: 0.1, gain: 0.2, type: 'triangle' });
    note(277.18, { at: 0.11, dur: 0.14, gain: 0.2, type: 'triangle' });
  },
};

export const SOUND_NAMES = [...Object.keys(SOUNDS), 'bike'];

// Campainha de bicicleta das notificações (o mesmo arquivo usado pelo Android).
let bell = null;
function bike() {
  try {
    bell ||= new Audio('sounds/sino_bicicleta.wav');
    bell.volume = Math.min(1, soundPrefs().volume);
    bell.currentTime = 0;
    bell.play().catch(() => {});
  } catch {
    /* sem áudio */
  }
}

export function play(name, opts) {
  const p = soundPrefs();
  if (!p.on) return;
  if (isEssential() && ['coin', 'levelup', 'purchase', 'penalty'].includes(name)) return;
  if (name === 'bike') return bike();
  if (!SOUNDS[name]) return;
  if (!audio()) return;
  try {
    SOUNDS[name](opts);
  } catch {
    /* áudio indisponível */
  }
}
