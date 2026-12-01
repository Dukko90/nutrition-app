// Nutrition Panel - PWA collegata al foglio Google tramite Apps Script.
// Nessuna dipendenza: tutto lo stato vive in localStorage e nel foglio.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('np:' + key);
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('np:' + key, JSON.stringify(value)); } catch { /* quota o modalità privata */ }
  },
};

/* ------------------------------------------------------------------ */
/* Stato                                                               */
/* ------------------------------------------------------------------ */

/* Obiettivi: ognuno è { min, max }, entrambi facoltativi.
   solo min = quota da superare, solo max = quota da non superare, entrambi = intervallo. */
function normGoal(x) {
  const v = n => (n === null || n === undefined || n === '' || !isFinite(Number(n)) || Number(n) <= 0 ? null : Number(n));
  if (x && typeof x === 'object') return { min: v(x.min), max: v(x.max) };
  return { min: null, max: v(x) }; // formato vecchio: un numero = tetto
}
function normGoals(g = {}) {
  return { kcal: normGoal(g.kcal), p: normGoal(g.p), c: normGoal(g.c), l: normGoal(g.l) };
}
function hasGoal(g) { return g.min !== null || g.max !== null; }
function goalRef(g) { return g.max ?? g.min; }
function goalText(g) {
  if (g.min !== null && g.max !== null) return `${fmt(g.min)}–${fmt(g.max)}`;
  if (g.min !== null) return `≥ ${fmt(g.min)}`;
  if (g.max !== null) return `≤ ${fmt(g.max)}`;
  return '';
}
/** 'under' sotto il minimo, 'over' sopra il massimo, 'ok' dentro, null senza obiettivo */
function goalState(v, g) {
  if (!hasGoal(g)) return null;
  if (g.min !== null && v < g.min) return 'under';
  if (g.max !== null && v > g.max) return 'over';
  return 'ok';
}
function goalStatusText(v, g) {
  const st = goalState(v, g);
  if (st === 'under') return `mancano ${fmt(g.min - v)}`;
  if (st === 'over') return `+${fmt(v - g.max)} oltre`;
  if (st === 'ok') return g.max !== null ? `restano ${fmt(g.max - v)}` : 'raggiunto ✓';
  return '';
}

const APP_VERSION = '2026-12-01.2';
const DAY_START_H = 5; // il giorno del diario cambia alle 5 del mattino (vedi todayStr)
const DEFAULT_PASTI = ['Stabili', 'Colazione', 'Pasto 1', 'Pasto 2', 'Varie', 'Bonus'];

const state = {
  cfg: store.get('cfg', { url: '', token: '' }),
  foods: store.get('foods', []),
  pasti: store.get('pasti', DEFAULT_PASTI),
  preferiti: store.get('preferiti', []),  // abituali fissati a mano nel foglio (Impostazioni F:H)
  usati: store.get('usati', {}),          // abituali automatici dal foglio: { pasto: [{ alimento, quantita, giorni }] }
  obiettivi: normGoals(store.get('obiettivi', {})),
  days: store.get('days', {}),          // { 'YYYY-MM-DD': [entry, ...] } dal server
  outbox: store.get('outbox', []),      // operazioni in attesa
  recent: store.get('recent', []),      // nomi usati di recente
  template: store.get('template', []),  // template di inizio giorno: [{ pasto, alimento, quantita }]
  stimati: store.get('stimati', {}),    // giorni segnati a mano: { 'YYYY-MM-DD': true | false }
  histStime: store.get('histStime', true), // Storico: includere i giorni stimati nelle medie
  pesi: store.get('pesi', {}),          // pesate: { 'YYYY-MM-DD': { peso, vita, nota } } dal foglio + modifiche in coda
  pesoDays: store.get('pesoDays', 90),  // Storico, card Peso: periodo mostrato (giorni)
  date: todayStr(),
  view: 'day',
  histDays: 14,
  syncing: false,
  inflight: null,                       // operazione della coda in invio in questo momento
};
let byName = indexFoods(state.foods);

function indexFoods(foods) {
  const m = new Map();
  foods.forEach(f => m.set(norm(f.nome), f));
  return m;
}

/* ------------------------------------------------------------------ */
/* Utilità                                                             */
/* ------------------------------------------------------------------ */

function pad(n) { return String(n).padStart(2, '0'); }
/* Il giorno del diario cambia alle 5 del mattino, non a mezzanotte: prima delle 5 vale ancora il giorno prima.
   Stessa regola nello script (oggi_) e nella Dashboard del foglio (C2). Ora di inizio: DAY_START_H, in alto. */
function todayStr() {
  const d = new Date();
  if (d.getHours() < DAY_START_H) d.setDate(d.getDate() - 1);
  return dateStr(d);
}
function dateStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
function nowTime() { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}
/** Creatina: alimenti il cui nome inizia con "Creatina" (come nello script e nella Dashboard). */
function isCreatina(nome) { return norm(nome).startsWith('creatina'); }
function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
}
function r1(n) { return Math.round((n || 0) * 10) / 10; }
/** Arrotonda una quantità al centesimo (i passi possono essere 0,25). */
function rq(n) { return Math.round((n || 0) * 100) / 100; }
function fmt(n, dec = 0) {
  return (n || 0).toLocaleString('it-IT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
/** Quantità senza decimali inutili: 100, 1,5, 0,25. */
function fmtQ(n) { return (Number(n) || 0).toLocaleString('it-IT', { maximumFractionDigits: 2 }); }
/** Numero scritto dall'utente, anche con la virgola. */
function numIn(v) { const n = Number(String(v ?? '').trim().replace(',', '.')); return isFinite(n) ? n : 0; }
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function monthName(k) {
  const s = new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function prettyDate(s) {
  const t = todayStr();
  if (s === t) return 'Oggi';
  if (s === addDays(t, -1)) return 'Ieri';
  if (s === addDays(t, 1)) return 'Domani';
  return parseDate(s).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
}
/** I quattro riquadri kcal / proteine / carbo / lipidi (anteprime e schede). */
function previewHtml(m) {
  return `<div><b>${fmt(m.kcal)}</b><span>kcal</span></div>
    <div><b>${fmt(m.p, 1)}</b><span>proteine</span></div>
    <div><b>${fmt(m.c, 1)}</b><span>carbo</span></div>
    <div><b>${fmt(m.l, 1)}</b><span>lipidi</span></div>`;
}
/** Chip dei pasti, con quello scelto acceso. */
function mealChipsHtml(sel) {
  return `<div class="chips" id="mealChips">${state.pasti.map(p => `<button class="chip${p === sel ? ' on' : ''}" data-p="${esc(p)}">${esc(p)}</button>`).join('')}</div>`;
}
/** Le parole cercate sono tutte nel nome (accenti e maiuscole non contano). */
function matchesAll(nome, words) {
  const n = norm(nome);
  return words.every(w => n.includes(w));
}
function compute(food, qty) {
  const f = (Number(qty) || 0) / (food.qta || 1);
  return {
    kcal: food.kcal * f, p: food.p * f, c: food.c * f, l: food.l * f,
    ins: (food.ins || 0) * f, sat: (food.sat || 0) * f,
  };
}
/** Alimento del catalogo di una voce, solo se ha ancora la stessa unità (altrimenti i valori si scalano dalla voce). */
function foodOf(entry) {
  const f = byName.get(norm(entry.alimento));
  return f && (!entry.unita || f.unita === entry.unita) ? f : null;
}
/** Valori di una voce per una nuova quantità: dall'alimento, o in proporzione ai valori della voce. */
function entryValues(entry, qty) {
  const food = foodOf(entry);
  if (food) return roundAll(compute(food, qty));
  const f = entry.quantita ? Number(qty) / entry.quantita : 0;
  return roundAll({ kcal: entry.kcal * f, p: entry.p * f, c: entry.c * f, l: entry.l * f, ins: (entry.ins || 0) * f, sat: (entry.sat || 0) * f });
}
function roundAll(m) {
  return { kcal: r1(m.kcal), p: r1(m.p), c: r1(m.c), l: r1(m.l), ins: r1(m.ins), sat: r1(m.sat) };
}
function pushRecent(nome) {
  state.recent = [nome, ...state.recent.filter(n => n !== nome)].slice(0, 15);
  store.set('recent', state.recent);
}
function sum(entries) {
  return entries.reduce((a, e) => ({
    kcal: a.kcal + (e.kcal || 0), p: a.p + (e.p || 0), c: a.c + (e.c || 0), l: a.l + (e.l || 0),
  }), { kcal: 0, p: 0, c: 0, l: 0 });
}
/* Stime: alimenti di categoria "Stime" (pasti liberi stimati a occhio) e giorni stimati */
function isStima(food) { return Boolean(food) && norm(food.categoria) === 'stime'; }
function stimeFoods() {
  return state.foods.filter(isStima).sort((a, b) => a.qta - b.qta || a.nome.localeCompare(b.nome));
}
/**
 * Stato "stimato" di un giorno: automatico se c'è una voce di categoria Stime (quantità > 0),
 * ma il segno messo a mano (sì o no) vince sempre.
 */
function dayStima(date, entries = entriesFor(date)) {
  const auto = entries.some(e => Number(e.quantita) > 0 && isStima(byName.get(norm(e.alimento))));
  const manuale = Object.prototype.hasOwnProperty.call(state.stimati, date) ? state.stimati[date] : null;
  return { auto, manuale, stimato: manuale === null ? auto : manuale };
}
/** Segna (true), toglie (false) o riporta all'automatico (null) il flag del giorno. */
function setStimato(date, value) {
  if (value === null) delete state.stimati[date]; else state.stimati[date] = value;
  store.set('stimati', state.stimati);
  queue({ type: 'stima', date, stimato: value });
  render();
  flush();
}
function toggleStimato(date) {
  const st = dayStima(date);
  const want = !st.stimato;
  setStimato(date, want === st.auto ? null : want);
  toast(want ? 'Giorno segnato come stimato' : 'Giorno non più stimato', {
    label: 'Annulla', fn: () => setStimato(date, st.manuale),
  });
}

function defaultMeal() {
  const h = new Date().getHours();
  // tra mezzanotte e le 5 si è ancora nella sera del giorno prima
  const want = h < DAY_START_H ? 'Pasto 2' : h < 11 ? 'Colazione' : h < 15 ? 'Pasto 1' : h < 19 ? 'Varie' : 'Pasto 2';
  return state.pasti.includes(want) ? want : state.pasti[0];
}

let toastTimer, toastFade;
/** Nasconde l'avviso con una rapida dissolvenza. */
function hideToast() {
  const t = $('#toast');
  clearTimeout(toastTimer);
  if (t.hidden) return;
  t.classList.add('out');
  clearTimeout(toastFade);
  toastFade = setTimeout(() => { t.hidden = true; t.classList.remove('out'); }, 250);
}
function toast(msg, action) {
  const t = $('#toast');
  clearTimeout(toastFade);
  t.classList.remove('out');
  t.innerHTML = esc(msg) + (action ? ` <button>${esc(action.label)}</button>` : '');
  t.hidden = false;
  if (action) $('button', t).onclick = () => { hideToast(); action.fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2800);
}

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

function configured() { return Boolean(state.cfg.url && state.cfg.token); }

/** Chiamata allo script. Sempre in POST, anche per le letture: così il token non finisce mai in un URL. */
async function api(action, body = {}) {
  const res = await fetch(state.cfg.url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // niente preflight CORS
    body: JSON.stringify({ ...body, action, token: state.cfg.token }),
  });
  return parse(res);
}

/**
 * Errore restituito dallo script. retry = errore passeggero (token, foglio occupato):
 * l'operazione resta in coda invece di essere scartata.
 */
class ServerError extends Error {
  constructor(msg, retry = false) { super(msg); this.retry = retry; }
}

async function parse(res) {
  if (!res.ok) throw new Error('HTTP ' + res.status);
  let data;
  // pagina non JSON (quota, login Google, URL sbagliato): errore passeggero, la coda non si svuota
  try { data = await res.json(); } catch { throw new Error('Risposta non valida dallo script (URL corretto?)'); }
  if (!data.ok) {
    const msg = data.error || 'Errore sconosciuto';
    // gli script pubblicati prima di "retry" non lo mandano: riconosco i casi dal messaggio
    throw new ServerError(msg, data.retry ?? /token|lock|occupato|scheda mancante/i.test(msg));
  }
  return data;
}

/** Testo d'errore per l'utente; se lo script non conosce l'azione, serve pubblicarne la versione nuova. */
function errText(err, what) {
  return /sconosciuta/i.test(err.message) ? `${what}: serve la nuova versione dello script` : err.message;
}

/* ------------------------------------------------------------------ */
/* Sincronizzazione                                                    */
/* ------------------------------------------------------------------ */

function saveOutbox() { store.set('outbox', state.outbox); updateSyncDot(); }

/** Un'operazione in coda che si può ancora fondere o togliere (non quella in invio). */
function free(o) { return o !== state.inflight; }

function queue(op) {
  // Accorpa le operazioni sulla stessa voce ancora in coda, ma non quella già in invio.
  if (op.type === 'template') {
    // conta solo l'ultima versione del template
    state.outbox = state.outbox.filter(o => !free(o) || o.type !== 'template');
  }
  if (op.type === 'stima') {
    // conta solo l'ultima scelta per lo stesso giorno
    state.outbox = state.outbox.filter(o => !free(o) || o.type !== 'stima' || o.date !== op.date);
  }
  if (op.type === 'peso') {
    // conta solo l'ultima versione della pesata dello stesso giorno
    state.outbox = state.outbox.filter(o => !free(o) || o.type !== 'peso' || o.date !== op.date);
  }
  if (op.type === 'passo') {
    // conta solo l'ultimo passo scelto per lo stesso alimento
    state.outbox = state.outbox.filter(o => !free(o) || o.type !== 'passo' || norm(o.nome) !== norm(op.nome));
  }
  if (op.type === 'delete') {
    // gli aggiornamenti ancora in coda di una voce che sparisce non servono più
    state.outbox = state.outbox.filter(o => !free(o) || !(o.type === 'update' && o.id === op.id));
    const add = state.outbox.find(o => free(o) && o.type === 'add' && o.entry.id === op.id);
    if (add) {
      // mai arrivata al foglio: basta toglierla dalla coda
      state.outbox = state.outbox.filter(o => o !== add);
      saveOutbox();
      return;
    }
  }
  if (op.type === 'update') {
    const add = state.outbox.find(o => free(o) && o.type === 'add' && o.entry.id === op.id);
    if (add) { Object.assign(add.entry, op.patch, op.local || {}); saveOutbox(); return; }
    // un altro aggiornamento della stessa voce ancora in coda (non quello in invio): lo unisco
    const prev = state.outbox.find(o => free(o) && o.type === 'update' && o.id === op.id);
    if (prev) {
      Object.assign(prev.patch, op.patch);
      prev.local = Object.assign(prev.local || {}, op.local || {});
      saveOutbox();
      return;
    }
  }
  state.outbox.push(op);
  saveOutbox();
}

async function flush() {
  if (state.syncing || !configured() || !state.outbox.length || !navigator.onLine) { updateSyncDot(); return; }
  state.syncing = true;
  updateSyncDot();
  // tolgo l'operazione per identità: nel frattempo la coda può essere cambiata
  const done = op => { state.outbox = state.outbox.filter(o => o !== op); saveOutbox(); };
  try {
    while (state.outbox.length) {
      const op = state.outbox[0];
      state.inflight = op;
      try {
        if (op.type === 'add') {
          const data = await api('add', { entries: [op.entry] });
          replaceEntry(op.entry.date, data.entries[0]);
        } else if (op.type === 'update') {
          const data = await api('update', { id: op.id, ...op.patch });
          replaceEntry(data.entry.date, data.entry);
        } else if (op.type === 'reorder') {
          await api('reorder', { items: op.items });
          // la risposta di un aggiornamento precedente può aver riportato l'ordine vecchio
          const byId = new Map(op.items.map(it => [it.id, it.ordine]));
          for (const d of Object.keys(state.days)) for (const e of state.days[d]) if (byId.has(e.id)) e.ordine = byId.get(e.id);
          dayChanged(op.date);
          store.set('days', state.days);
        } else if (op.type === 'template') {
          await api('setTemplate', { items: op.items });
        } else if (op.type === 'passo') {
          await api('setPasso', { nome: op.nome, passo: op.passo });
        } else if (op.type === 'stima') {
          await api('setStimato', { date: op.date, stimato: op.stimato });
        } else if (op.type === 'peso') {
          await api('setPeso', { date: op.date, peso: op.peso, vita: op.vita, nota: op.nota });
        } else if (op.type === 'delete') {
          await api('delete', { id: op.id });
          for (const d of Object.keys(state.days)) {
            const n = state.days[d].length;
            state.days[d] = state.days[d].filter(e => e.id !== op.id);
            if (state.days[d].length !== n) dayChanged(d);
          }
          store.set('days', state.days);
        }
        done(op);
      } catch (err) {
        if (err instanceof ServerError && !err.retry) {
          // Il server ha rifiutato l'operazione: la scarto per non bloccare la coda.
          done(op);
          const what = { template: 'Template salvato solo sul telefono', passo: 'Passo non salvato nel foglio',
            stima: 'Giorno stimato salvato solo sul telefono', peso: 'Peso salvato solo sul telefono' }[op.type];
          toast(what && /sconosciuta/i.test(err.message) ? errText(err, what) : 'Non salvato: ' + err.message);
        } else {
          // rete assente o errore passeggero (token, foglio occupato): l'operazione resta in coda
          if (err instanceof ServerError) toast('Sincronizzazione in pausa: ' + err.message);
          break;
        }
      }
    }
  } finally {
    state.inflight = null;
    state.syncing = false;
    updateSyncDot();
    render();
  }
}

function replaceEntry(date, entry) {
  const list = state.days[date] || (state.days[date] = []);
  const i = list.findIndex(e => e.id === entry.id);
  if (i >= 0) list[i] = entry; else list.push(entry);
  dayChanged(date);
  store.set('days', trimDays(state.days));
}

/* Un giorno caricato dal foglio mentre una modifica veniva confermata può arrivare "vecchio"
   (letto prima della modifica): conto le modifiche confermate e in quel caso lo ricarico. */
const dayRev = {};
function dayChanged(date) { dayRev[date] = (dayRev[date] || 0) + 1; }

function trimDays(days) {
  const keys = Object.keys(days).sort();
  while (keys.length > 60) delete days[keys.shift()];
  return days;
}

function updateSyncDot() {
  const dot = $('#syncDot');
  dot.className = 'sync-dot' + (!navigator.onLine ? ' offline' : state.outbox.length || state.syncing ? ' pending' : '');
  const qi = $('#queueInfo');
  if (qi) {
    qi.textContent = state.outbox.length
      ? `${state.outbox.length} modifiche in attesa di essere inviate al foglio.`
      : 'Tutto sincronizzato.';
  }
}

/** Voci da mostrare per un giorno: server + aggiunte in coda - eliminazioni in coda. */
function entriesFor(date) {
  const base = (state.days[date] || []).map(e => ({ ...e }));
  const map = new Map(base.map(e => [e.id, e]));
  for (const op of state.outbox) {
    if (op.type === 'add' && op.entry.date === date) map.set(op.entry.id, { ...op.entry, pending: true });
    if (op.type === 'delete') map.delete(op.id);
    if (op.type === 'update' && map.has(op.id)) {
      const e = map.get(op.id);
      Object.assign(e, op.patch, op.local || {}, { pending: true });
    }
    if (op.type === 'reorder') {
      for (const it of op.items) if (map.has(it.id)) map.get(it.id).ordine = it.ordine;
    }
  }
  return [...map.values()];
}

/** Voci di un pasto nell'ordine scelto (quelle senza ordine restano nell'ordine di inserimento). */
function mealEntries(entries, pasto) {
  return entries
    .map((e, i) => ({ e, i }))
    .filter(x => x.e.pasto === pasto)
    .sort((a, b) => ((a.e.ordine ?? a.i) - (b.e.ordine ?? b.i)) || (a.i - b.i))
    .map(x => x.e);
}

function nextOrder(date, pasto) {
  const list = mealEntries(entriesFor(date), pasto);
  // conto anche le voci vuote del template spostate a mano in questo pasto
  const ghosts = Object.values(ghostPos(date)).filter(p => p.pasto === pasto && p.ordine !== null).map(p => p.ordine);
  const all = list.map((e, i) => e.ordine ?? i).concat(ghosts);
  return all.length ? Math.max(...all) + 1 : 0;
}

/* Le voci vuote del template non hanno una riga nel foglio: la loro posizione nel diario
   di oggi (pasto e ordine, sulla stessa scala della colonna Ordine) resta sul telefono. */
function ghostPos(date) {
  const g = store.get('ghostPos', {});
  return g.date === date && g.pos ? g.pos : {};
}
function setGhostPos(date, pos) { store.set('ghostPos', { date, pos }); }

/** Righe di un pasto nell'ordine mostrato: voci vere e voci vuote del template insieme. */
function mealRows(entries, tmpl, pasto) {
  const reals = mealEntries(entries, pasto);
  const maxR = reals.length ? Math.max(...reals.map((e, i) => e.ordine ?? i)) : -1;
  return reals.map((e, i) => ({ e, o: e.ordine ?? i, t: 0, i }))
    .concat(tmpl.filter(g => g.pasto === pasto).map((g, i) => ({ g, o: g.ordine ?? maxR + 1, t: 1, i })))
    .sort((a, b) => (a.o - b.o) || (a.t - b.t) || (a.i - b.i));
}

/**
 * Applica un nuovo ordine a un pasto: tokens = 'e:<id>' (voce vera) o 'g:<chiave>' (voce vuota),
 * nell'ordine voluto. Le voci vere vanno nel foglio, quelle vuote restano sul telefono.
 */
function setMealSequence(date, pasto, tokens) {
  const pos = { ...ghostPos(date) };
  const ids = [];
  tokens.forEach((tk, k) => {
    if (tk.startsWith('e:')) ids.push({ id: tk.slice(2), ordine: k });
    else pos[tk.slice(2)] = { pasto, ordine: k };
  });
  setGhostPos(date, pos);
  setMealOrder(date, pasto, ids);
}

/** Salva un nuovo ordine per le voci vere di un pasto (items = [{ id, ordine }]). */
function setMealOrder(date, pasto, items) {
  const cur = new Map(entriesFor(date).map(e => [e.id, e.ordine]));
  // aggiunte ancora in coda (non quella in invio): il loro ordine si corregge lì, senza un riordino a parte
  const queuedAdds = new Set(state.outbox.filter(o => free(o) && o.type === 'add').map(o => o.entry.id));
  const changed = items.filter(it => !queuedAdds.has(it.id) && cur.get(it.id) !== it.ordine);
  const byId = new Map(items.map(it => [it.id, it.ordine]));
  // aggiorno subito le copie locali (server e aggiunte in coda)
  for (const e of state.days[date] || []) if (byId.has(e.id)) e.ordine = byId.get(e.id);
  for (const op of state.outbox) if (free(op) && op.type === 'add' && byId.has(op.entry.id)) op.entry.ordine = byId.get(op.entry.id);
  // un solo riordino in coda per pasto: unisco quello precedente non ancora inviato
  const prev = state.outbox.find(o => free(o) && o.type === 'reorder' && o.date === date && o.pasto === pasto);
  const merged = new Map((prev ? prev.items : []).map(it => [it.id, it.ordine]));
  changed.forEach(it => merged.set(it.id, it.ordine));
  state.outbox = state.outbox.filter(o => o !== prev);
  if (merged.size) queue({ type: 'reorder', date, pasto, items: [...merged].map(([id, ordine]) => ({ id, ordine })) });
  else saveOutbox();
  render();
  flush();
}

async function loadDay(date, retry = true) {
  if (!configured()) return;
  const rev = dayRev[date] || 0;
  try {
    const data = await api('day', { date });
    // nel frattempo una modifica di quel giorno è stata confermata: la risposta può essere vecchia
    if ((dayRev[date] || 0) !== rev) { if (retry) await loadDay(date, false); return; }
    state.days[date] = data.entries;
    store.set('days', trimDays(state.days));
    if (date === state.date) render();
  } catch (err) {
    if (err instanceof ServerError) toast(err.message);
  }
}

async function loadCatalog(showToast = false) {
  if (!configured()) return false;
  try {
    const data = await api('bootstrap');
    state.foods = data.foods;
    // passi cambiati sul telefono e non ancora nel foglio
    for (const o of state.outbox) {
      if (o.type !== 'passo') continue;
      const f = state.foods.find(x => norm(x.nome) === norm(o.nome));
      if (f) f.passo = o.passo;
    }
    state.pasti = data.pasti.length ? data.pasti : DEFAULT_PASTI;
    state.preferiti = data.preferiti;
    if (data.usati && typeof data.usati === 'object') state.usati = data.usati; // gli script vecchi non li mandano
    state.obiettivi = normGoals(data.obiettivi);
    if (data.giorniStimati && typeof data.giorniStimati === 'object') {
      // giorni segnati a mano nel foglio, più le scelte ancora in coda
      state.stimati = { ...data.giorniStimati };
      for (const o of state.outbox) {
        if (o.type !== 'stima') continue;
        if (o.stimato === null) delete state.stimati[o.date]; else state.stimati[o.date] = o.stimato;
      }
      store.set('stimati', state.stimati);
    }
    applyServerPesi(data.pesi); // gli script vecchi non le mandano: allora restano quelle sul telefono
    byName = indexFoods(state.foods);
    store.set('foods', state.foods);
    store.set('pasti', state.pasti);
    store.set('preferiti', state.preferiti);
    store.set('usati', state.usati);
    store.set('obiettivi', state.obiettivi);
    // il template del foglio vince, salvo una modifica ancora in coda
    if (Array.isArray(data.template) && !state.outbox.some(o => o.type === 'template')) {
      state.template = data.template;
      store.set('template', state.template);
    }
    store.set('catalogAt', Date.now());
    if (showToast) toast(`Catalogo aggiornato: ${state.foods.length} voci`);
    render();
    return true;
  } catch (err) {
    if (showToast || err instanceof ServerError) toast('Catalogo: ' + err.message);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Azioni sul diario                                                   */
/* ------------------------------------------------------------------ */

function addEntry(food, qty, pasto, date = state.date) {
  const entry = {
    id: uid(), date, ora: date === todayStr() ? nowTime() : '', pasto,
    alimento: food.nome, quantita: Number(qty), unita: food.unita,
    ...roundAll(compute(food, qty)),
    ordine: nextOrder(date, pasto),
  };
  queue({ type: 'add', entry });
  // una stima segna il giorno come stimato: tolgo un eventuale "no" messo a mano
  if (isStima(food) && Number(qty) > 0 && state.stimati[date] === false) {
    delete state.stimati[date];
    store.set('stimati', state.stimati);
    queue({ type: 'stima', date, stimato: null });
  }
  pushRecent(food.nome);
  render();
  flush();
  return entry;
}

/** Chiave della voce del template che corrisponde a una voce di oggi (stesso alimento e pasto), se c'è. */
function tplKeyFor(entry) {
  if (entry.date !== todayStr()) return null;
  const pos = ghostPos(entry.date);
  const t = state.template.find(t => {
    const k = t.pasto + '|' + norm(t.alimento);
    return norm(t.alimento) === norm(entry.alimento) && (pos[k] ? pos[k].pasto : t.pasto) === entry.pasto;
  });
  return t ? t.pasto + '|' + norm(t.alimento) : null;
}

/**
 * Elimina una voce. Se è anche nel template torna voce vuota nello stesso punto.
 * quiet: niente avviso quando la voce resta visibile come voce vuota (− o quantità 0).
 */
function deleteEntry(entry, quiet = false) {
  const k = tplKeyFor(entry);
  if (k) {
    const pos = { ...ghostPos(entry.date) };
    pos[k] = { pasto: entry.pasto, ordine: entry.ordine ?? null };
    setGhostPos(entry.date, pos);
  }
  queue({ type: 'delete', id: entry.id });
  render();
  flush();
  if (quiet && k) return;
  toast(`${entry.alimento} eliminato`, {
    label: 'Annulla',
    fn: () => {
      const copy = { ...entry, id: uid(), pending: undefined, ...entryValues(entry, entry.quantita) };
      queue({ type: 'add', entry: copy });
      render();
      flush();
    },
  });
}

function updateEntry(entry, qty, pasto) {
  const patch = { quantita: Number(qty), pasto };
  if (pasto !== entry.pasto) patch.ordine = nextOrder(entry.date, pasto);
  // come nello script: dall'alimento, o in proporzione se nel frattempo ha cambiato unità
  const local = entry.quantita || foodOf(entry) ? entryValues(entry, qty) : {};
  // aggiorno subito anche la copia locale
  const list = state.days[entry.date] || [];
  const i = list.findIndex(e => e.id === entry.id);
  if (i >= 0) Object.assign(list[i], patch, local);
  queue({ type: 'update', id: entry.id, patch, local });
  render();
  flush();
}

async function copyMeal(pasto, fromDate) {
  const to = state.date;
  // il giorno da copiare lo rileggo dal foglio se c'è rete, altrimenti uso la copia sul telefono
  if (configured() && navigator.onLine) await loadDay(fromDate);
  const src = mealEntries(entriesFor(fromDate), pasto).filter(e => Number(e.quantita) > 0);
  if (!src.length) { toast(`Nessuna voce in ${pasto} ${prettyDate(fromDate).toLowerCase()}`); return; }
  src.forEach(e => {
    const food = foodOf(e);
    if (food) { addEntry(food, e.quantita, pasto, to); return; }
    // alimento non più nel catalogo (o con un'altra unità): copio i valori della voce
    queue({ type: 'add', entry: {
      ...e, id: uid(), date: to, pasto, ora: to === todayStr() ? nowTime() : '', ordine: nextOrder(to, pasto), pending: undefined,
    } });
  });
  render();
  flush();
  toast(`${src.length} voci copiate in ${pasto}`);
}

/* ------------------------------------------------------------------ */
/* Render                                                              */
/* ------------------------------------------------------------------ */

function render() {
  $('#dateLabel').textContent = prettyDate(state.date) + (state.date === todayStr() ? '' : ' ↺');
  $('#dateLabel').title = parseDate(state.date).toLocaleDateString('it-IT', { dateStyle: 'full' });
  // durante il trascinamento il diario non si ridisegna (la voce trascinata sparirebbe): lo fa il rilascio
  if (state.view === 'day' && !drag.active) renderDay();
  if (state.view === 'book') renderBook();
  updateSyncDot();
}

function renderDay() {
  const entries = entriesFor(state.date);
  const tot = sum(entries);
  const g = state.obiettivi;

  // Anello kcal: si riempie verso il massimo (o il minimo se c'è solo quello)
  const C = 326.7;
  const gk = g.kcal;
  const ratio = hasGoal(gk) ? tot.kcal / goalRef(gk) : 0;
  const st = goalState(tot.kcal, gk);
  const ring = $('#ringFg');
  ring.style.strokeDashoffset = String(C * (1 - Math.min(ratio, 1)));
  ring.classList.toggle('over', st === 'over');
  ring.classList.toggle('ok', st === 'ok');
  ring.classList.toggle('under', st === 'under');
  $('#kcalNow').textContent = fmt(tot.kcal);
  $('#kcalSub').textContent = hasGoal(gk) ? goalStatusText(tot.kcal, gk) : 'kcal';
  $('#kcalSub').className = 'ring-sub' + (st ? ' st-' + st : '');
  $('#kcalGoal').textContent = hasGoal(gk) ? goalText(gk) : '';

  // Macro
  const macros = [
    ['Proteine', 'p', 'var(--p)'], ['Carboidrati', 'c', 'var(--c)'], ['Lipidi', 'l', 'var(--l)'],
  ];
  $('#macros').innerHTML = macros.map(([label, k, color]) => {
    const goal = g[k];
    const v = tot[k];
    const has = hasGoal(goal);
    const ref = has ? goalRef(goal) : 0;
    const pct = has ? Math.min(v / ref * 100, 100) : 0;
    const st = goalState(v, goal);
    // tacca del minimo quando c'è un intervallo
    const tick = goal.min !== null && goal.max !== null ? `<u style="left:${Math.min(goal.min / goal.max * 100, 100)}%"></u>` : '';
    return `<div class="macro">
      <div class="mrow"><span>${label}</span><b>${fmt(v)}${has ? ' / ' + goalText(goal) : ''} g</b></div>
      <div class="bar"><i style="width:${pct}%;background:${st === 'over' ? 'var(--danger)' : color}"></i>${tick}</div>
      ${has ? `<div class="mst st-${st}">${goalStatusText(v, goal)}</div>` : ''}
    </div>`;
  }).join('');

  // Giorno stimato
  const est = dayStima(state.date, entries);
  const flag = $('#dayFlag');
  flag.className = 'day-flag' + (est.stimato ? ' on' : '');
  flag.innerHTML = est.stimato
    ? `<span class="df-main">≈ Giorno stimato</span><span class="df-sub">${est.manuale === true ? 'segnato a mano' : 'contiene una stima'} · tocca per togliere</span>`
    : `<span class="df-main">≈ Segna come stimato</span>${est.manuale === false && est.auto ? '<span class="df-sub">tolto a mano</span>' : ''}`;
  flag.onclick = () => toggleStimato(state.date);
  renderPesoRow();

  // Pasti
  const known = new Set(state.pasti);
  const extra = [...new Set(entries.map(e => e.pasto).filter(p => p && !known.has(p)))];
  const meals = [...state.pasti, ...extra];
  const tmpl = templateFor(state.date, entries);
  $('#meals').innerHTML = meals.map(p => {
    const list = mealEntries(entries, p);
    const t = sum(list);
    const realRow = e => `<div class="entry${e.pending ? ' pending' : ''}${Number(e.quantita) > 0 ? '' : ' zero'}" data-id="${esc(e.id)}" role="button" tabindex="0">
          <div class="nm"><div>${esc(e.alimento)}</div><div class="q">${e.ora ? esc(e.ora) : '&nbsp;'}</div></div>
          <div class="qctl">
            <button class="qb" data-d="-1" aria-label="Diminuisci">−</button>
            <span class="qv">${fmtQ(e.quantita)}<small>${esc(e.unita)}</small></span>
            <button class="qb" data-d="1" aria-label="Aumenta">+</button>
          </div>
          <span class="k">${fmt(e.kcal)}</span></div>`;
    const ghostRow = g => `<div class="entry ghost" data-gk="${esc(g.key)}" role="button" tabindex="0">
          <div class="nm"><div>${esc(g.alimento)}</div><div class="q">${g.quantita ? `abituale ${fmtQ(g.quantita)} ${esc(g.unita)}` : 'dal template'}</div></div>
          <div class="qctl">
            <button class="qb" data-d="-1" aria-label="Diminuisci" disabled>−</button>
            <span class="qv">0<small>${esc(g.unita)}</small></span>
            <button class="qb" data-d="1" aria-label="Aumenta">+</button>
          </div>
          <span class="k">0</span></div>`;
    const rows = mealRows(entries, tmpl, p).map(x => (x.e ? realRow(x.e) : ghostRow(x.g))).join('') || `<div class="meal-empty">Vuoto</div>`;
    return `<div class="card meal" data-meal="${esc(p)}">
      <div class="meal-head"><h3>${esc(p)}</h3><span class="kc">${list.length ? fmt(t.kcal) + ' kcal' : ''}</span>
        <button class="mini" data-act="repeat" title="Copia da ieri">↻ ieri</button>
        <button class="mini" data-act="add">+</button></div>
      ${rows}</div>`;
  }).join('');
  $('#emptyHint').hidden = entries.length > 0 || tmpl.length > 0;

  // un tocco tra i pulsanti non deve aprire il dettaglio
  $$('#meals .entry:not(.ghost) .qctl').forEach(c => { c.onclick = ev => ev.stopPropagation(); });
  $$('#meals .entry:not(.ghost) .qb').forEach(b => {
    b.onclick = ev => {
      ev.stopPropagation();
      const e = entries.find(x => x.id === b.closest('.entry').dataset.id);
      if (e) nudgeEntry(e, Number(b.dataset.d));
    };
  });
  $$('#meals .entry:not(.ghost)').forEach(b => {
    b.onclick = () => {
      if (drag.justDropped) return;
      const e = entries.find(x => x.id === b.dataset.id);
      if (e) openEdit(e);
    };
  });
  $$('#meals .entry.ghost').forEach(b => {
    const g = tmpl.find(x => x.key === b.dataset.gk);
    b.onclick = () => {
      if (drag.justDropped) return;
      const food = byName.get(norm(g.alimento));
      if (!food) { toast(`${g.alimento} non è più nel catalogo`); return; }
      openQty(food, g.pasto, null, null, null, g.quantita);
    };
    $('.qb[data-d="1"]', b).onclick = ev => { ev.stopPropagation(); nudgeGhost(g); };
    // a 0 non c'è niente da togliere; il tocco non deve aprire il foglio
    $('.qctl', b).onclick = ev => ev.stopPropagation();
  });
  $$('#meals .meal').forEach(card => {
    const p = card.dataset.meal;
    const on = (act, fn) => { const b = $(`[data-act="${act}"]`, card); if (b) b.onclick = fn; };
    on('add', () => openAdd(p));
    on('repeat', () => copyMeal(p, addDays(state.date, -1)));
  });
}

/**
 * Template di inizio giorno: le voci del template (Impostazioni) a quantità 0.
 * Solo per oggi; niente righe nel foglio finché non le registri.
 * Spariscono man mano che le registri.
 */
function templateFor(date, entries) {
  if (date !== todayStr()) return [];
  const have = new Set(entries.map(e => e.pasto + '|' + norm(e.alimento)));
  const pos = ghostPos(date);
  const seen = new Set();
  const out = [];
  for (const t of state.template) {
    const k = t.pasto + '|' + norm(t.alimento);
    if (seen.has(k)) continue;
    seen.add(k);
    const p = pos[k];
    const pasto = p ? p.pasto : t.pasto;
    if (have.has(k) || have.has(pasto + '|' + norm(t.alimento))) continue;
    const food = byName.get(norm(t.alimento));
    out.push({
      key: k, pasto, ordine: p && p.ordine !== null ? p.ordine : null,
      alimento: food ? food.nome : t.alimento,
      unita: food ? food.unita : (t.unita || ''), quantita: Number(t.quantita) > 0 ? Number(t.quantita) : null,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Template di inizio giorno (Impostazioni)                            */
/* ------------------------------------------------------------------ */

function tplPayload(items) {
  return items.map(t => ({ pasto: t.pasto, alimento: t.alimento, quantita: Number(t.quantita) > 0 ? Number(t.quantita) : null }));
}

function setTemplate(items) {
  state.template = items;
  store.set('template', items);
  queue({ type: 'template', items: tplPayload(items) });
  if (state.view === 'settings') renderTemplate();
  flush();
}

function tplMeals(items) {
  const known = new Set(state.pasti);
  return [...state.pasti, ...new Set(items.map(t => t.pasto).filter(p => !known.has(p)))];
}

function renderTemplate() {
  const box = $('#tplList');
  if (!box) return;
  const items = state.template.map((t, i) => ({ t, i }));
  // un gruppo per pasto (anche vuoto, così ci si può trascinare dentro una voce)
  // tutti i pasti, anche senza voci: si vede com'è fatto il diario e ci si può trascinare dentro una voce
  box.innerHTML = (state.template.length ? '' : '<p class="muted small">Template vuoto: ogni giorno il diario parte vuoto.</p>') + tplMeals(state.template).map(p => {
    const rows = items.filter(x => x.t.pasto === p);
    return `<div class="tpl-group" data-meal="${esc(p)}"><div class="tpl-meal">${esc(p)}</div>` + (rows.length ? '' : '<div class="tpl-empty">Vuoto</div>') + rows.map(({ t, i }) => {
      const food = byName.get(norm(t.alimento));
      const u = food ? food.unita : (t.unita || '');
      const q = Number(t.quantita) || 0;
      return `<div class="entry tpl" data-i="${i}">
        <div class="nm"><div>${esc(t.alimento)}</div>${food ? '' : '<div class="q">non è nel catalogo</div>'}</div>
        <div class="qctl">
          <button class="qb" data-d="-1" aria-label="Diminuisci"${q ? '' : ' disabled'}>−</button>
          <span class="qv">${q ? fmtQ(q) : '–'}<small>${esc(u)}</small></span>
          <button class="qb" data-d="1" aria-label="Aumenta">+</button>
        </div>
        <button class="qb del" aria-label="Togli dal template">×</button></div>`;
    }).join('') + '</div>';
  }).join('');
  $$('.entry.tpl', box).forEach(row => {
    const i = Number(row.dataset.i);
    const t = state.template[i];
    $$('.qb[data-d]', row).forEach(b => {
      b.onclick = () => {
        const food = byName.get(norm(t.alimento));
        const next = rq((Number(t.quantita) || 0) + Number(b.dataset.d) * stepOf(food, food ? food.unita : t.unita));
        const items = state.template.slice();
        items[i] = { ...t, quantita: next > 0 ? next : null };
        setTemplate(items);
      };
    });
    $('.qb.del', row).onclick = () => {
      const prev = state.template;
      setTemplate(prev.filter((_, k) => k !== i));
      toast(`${t.alimento} tolto dal template`, { label: 'Annulla', fn: () => setTemplate(prev) });
    };
  });
  const d = state.date;
  $('#tplFromDay').textContent = 'Copia da ' + prettyDate(d).toLowerCase();
}

/* Trascinamento delle voci del template (pressione lunga, poi trascina; anche tra pasti) */
const tdrag = { timer: null, active: false, justDropped: false };

function endTplDrag() {
  const moved = Number(tdrag.row.dataset.i);
  const toMeal = tdrag.ph.closest('.tpl-group').dataset.meal;
  // nuovo ordine: i gruppi dall'alto in basso, ogni voce prende il pasto del suo gruppo
  const items = [];
  for (const g of $$('#tplList .tpl-group')) {
    for (const el of $$('.entry.tpl, .entry.placeholder', g)) {
      if (el === tdrag.ph) items.push({ ...state.template[moved], pasto: g.dataset.meal });
      else if (!el.classList.contains('dragging')) items.push(state.template[Number(el.dataset.i)]);
    }
  }
  const key = list => list.map(t => t.pasto + '|' + t.alimento).join('\n');
  const same = key(items) === key(state.template);
  if (same) { renderTemplate(); return; }
  setTemplate(items);
  if (toMeal !== tdrag.from.dataset.meal) toast(`Spostato in ${toMeal}`);
}

/** Aggiunge un alimento al template, in fondo alle voci del suo pasto. */
function addToTemplate(food, qty, pasto) {
  const items = state.template.slice();
  let at = items.length;
  for (let k = items.length - 1; k >= 0; k--) if (items[k].pasto === pasto) { at = k + 1; break; }
  items.splice(at, 0, { pasto, alimento: food.nome, quantita: Number(qty) > 0 ? Number(qty) : null, unita: food.unita });
  setTemplate(items);
  toast(`${food.nome} aggiunto al template (${pasto})`);
}

/** Sostituisce il template con le voci di un giorno del diario. */
function templateFromDay(date) {
  const entries = entriesFor(date);
  const label = prettyDate(date).toLowerCase();
  if (!entries.length) { toast(`Il diario di ${label} è vuoto`); return; }
  const seen = new Set();
  const items = tplMeals(entries).flatMap(p => mealEntries(entries, p))
    .filter(e => { const k = e.pasto + '|' + norm(e.alimento); if (seen.has(k)) return false; seen.add(k); return true; })
    .map(e => ({ pasto: e.pasto, alimento: e.alimento, quantita: Number(e.quantita) > 0 ? Number(e.quantita) : null, unita: e.unita }));
  const prev = state.template;
  setTemplate(items);
  toast(`Template preso dal diario di ${label}: ${items.length} voci`, { label: 'Annulla', fn: () => setTemplate(prev) });
}

/* ------------------------------------------------------------------ */
/* Pasti: aggiungere, rinominare, eliminare e riordinare               */
/* ------------------------------------------------------------------ */
/*
 * I pasti stanno nel foglio (Impostazioni B9 in giù). Rinominare o eliminare un pasto cambia anche
 * le voci già registrate (Diario e Archivio), gli abituali e il template: per questo si fa solo
 * con la connessione, dopo aver inviato le modifiche in coda, e lo script risponde con il risultato.
 */
const MAX_PASTI = 12;

/** Invia il nuovo elenco dei pasti (mappa = [{ da, a }] per rinomine ed eliminazioni) e lo applica al telefono. */
async function savePasti(pasti, mappa = []) {
  if (!configured()) { toast('Collega prima il foglio nelle Impostazioni'); return false; }
  if (!navigator.onLine) { toast('Per cambiare i pasti serve la connessione'); return false; }
  // le modifiche in coda possono avere i nomi vecchi: prima arrivano al foglio
  if (state.outbox.length) await flush();
  if (state.outbox.length) { toast('Ci sono modifiche ancora da inviare al foglio: riprova tra poco'); return false; }
  try {
    const data = await api('setPasti', { pasti, mappa });
    applyPasti(data, mappa);
    return true;
  } catch (err) {
    toast(errText(err, 'Per cambiare i pasti'));
    return false;
  }
}

/** Applica al telefono la risposta di setPasti: elenco, template, abituali e pasto delle voci già caricate. */
function applyPasti(data, mappa) {
  const m = new Map(mappa.map(x => [norm(x.da), x.a]));
  const to = p => (m.has(norm(p)) ? m.get(norm(p)) : p);
  state.pasti = data.pasti && data.pasti.length ? data.pasti : state.pasti;
  if (Array.isArray(data.template)) state.template = data.template;
  if (Array.isArray(data.preferiti)) state.preferiti = data.preferiti;
  if (m.size) {
    // abituali automatici: stessi alimenti sotto il nome nuovo del pasto (al prossimo avvio li ricalcola il foglio)
    const usati = {};
    for (const [p, list] of Object.entries(state.usati)) {
      const n = to(p);
      if (state.pasti.includes(n)) usati[n] = (usati[n] || []).concat(list);
    }
    state.usati = usati;
    store.set('usati', usati);
    for (const d of Object.keys(state.days)) {
      let changed = false;
      for (const e of state.days[d]) {
        const n = to(e.pasto);
        if (n !== e.pasto) { e.pasto = n; changed = true; }
      }
      if (changed) dayChanged(d);
    }
    // voci vuote del template spostate a mano oggi
    const gp = store.get('ghostPos', {});
    if (gp.pos) {
      const pos = {};
      for (const [k, p] of Object.entries(gp.pos)) {
        const i = k.indexOf('|');
        pos[to(k.slice(0, i)) + k.slice(i)] = { ...p, pasto: to(p.pasto) };
      }
      store.set('ghostPos', { ...gp, pos });
    }
    store.set('days', state.days);
  }
  store.set('pasti', state.pasti);
  store.set('template', state.template);
  store.set('preferiti', state.preferiti);
  // le voci spostate in un altro pasto hanno un ordine nuovo nel foglio
  if (m.size) loadDay(state.date);
  render();
  if (state.view === 'settings') renderTemplate();
}

/** Nome di pasto valido (o un messaggio d'errore). except = indice del pasto che si sta rinominando. */
function checkPastoName(nome, except = -1) {
  if (!nome) return 'Scrivi il nome del pasto';
  if (/^[=+@]/.test(nome)) return 'Il nome non può cominciare con ' + nome.charAt(0);
  const i = state.pasti.findIndex(p => norm(p) === norm(nome));
  if (i >= 0 && i !== except) return `C'è già un pasto ${state.pasti[i]}`;
  return '';
}

/** Pannello dei pasti (pulsante "✎ Gestisci i pasti" sotto il template): rinomina (scrivendo nel campo), ↑ ↓ per l'ordine, × per eliminare, + Aggiungi. */
function openPasti() {
  const list = state.pasti.slice();
  openSheet(`
    <h2>Pasti</h2>
    <p class="muted small">Nell'ordine del diario. Per rinominare un pasto scrivi nel suo campo: il nome cambia anche nelle voci già registrate, negli abituali e nel template.</p>
    <div id="pmMain">
      <div class="pm-list">${list.map((p, i) => `
        <div class="pm-row" data-i="${i}">
          <input class="pm-name" value="${esc(p)}" maxlength="40" enterkeyhint="done" autocomplete="off" aria-label="Nome del pasto ${esc(p)}">
          <button class="qb" data-mv="-1" aria-label="Sposta su"${i ? '' : ' disabled'}>↑</button>
          <button class="qb" data-mv="1" aria-label="Sposta giù"${i < list.length - 1 ? '' : ' disabled'}>↓</button>
          <button class="qb del" aria-label="Elimina ${esc(p)}"${list.length > 1 ? '' : ' disabled'}>×</button>
        </div>`).join('')}
      </div>
      ${list.length < MAX_PASTI ? `<div class="pm-add">
        <input id="pmNew" placeholder="Nuovo pasto" maxlength="40" enterkeyhint="done" autocomplete="off">
        <button class="btn" id="pmAdd">+ Aggiungi</button>
      </div>` : `<p class="muted small">Al massimo ${MAX_PASTI} pasti.</p>`}
    </div>
    <div id="pmConfirm" hidden></div>
  `, body => {
    let busy = false;
    const lock = on => { busy = on; $$('input, button', body).forEach(el => { if (on) { el.dataset.was = el.disabled ? '1' : ''; el.disabled = true; } else el.disabled = el.dataset.was === '1'; }); };
    // dopo il salvataggio riapro il pannello aggiornato, se è ancora aperto
    const run = async (pasti, mappa, msg) => {
      lock(true);
      const ok = await savePasti(pasti, mappa);
      if (ok) toast(msg);
      if (!$('#sheet').hidden && $('#pmMain')) openPasti();
    };
    $$('.pm-row', body).forEach(row => {
      const i = Number(row.dataset.i);
      const input = $('.pm-name', row);
      input.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); } };
      input.onchange = () => {
        if (busy) return;
        const nome = input.value.trim().replace(/\s+/g, ' ');
        if (nome === list[i]) { input.value = list[i]; return; }
        const err = checkPastoName(nome, i);
        if (err) { toast(err); input.value = list[i]; return; }
        const next = list.slice();
        next[i] = nome;
        run(next, [{ da: list[i], a: nome }], `${list[i]} ora si chiama ${nome}`);
      };
      $$('.qb[data-mv]', row).forEach(b => {
        b.onclick = () => {
          if (busy) return;
          const j = i + Number(b.dataset.mv);
          const next = list.slice();
          [next[i], next[j]] = [next[j], next[i]];
          run(next, [], `${list[i]} spostato ${j < i ? 'su' : 'giù'}`);
        };
      });
      $('.qb.del', row).onclick = () => { if (!busy) confirmDelete(i); };
    });
    const add = () => {
      if (busy) return;
      const inp = $('#pmNew', body);
      const nome = inp.value.trim().replace(/\s+/g, ' ');
      const err = checkPastoName(nome);
      if (err) { toast(err); return; }
      run([...list, nome], [], `Pasto ${nome} aggiunto`);
    };
    if ($('#pmAdd', body)) {
      $('#pmAdd', body).onclick = add;
      $('#pmNew', body).onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } };
    }
    // eliminazione: le voci del pasto passano in un altro, scelto qui (di solito quello prima)
    const confirmDelete = i => {
      const p = list[i];
      const others = list.filter((_, k) => k !== i);
      let target = list[i > 0 ? i - 1 : 1];
      const box = $('#pmConfirm', body);
      const draw = () => {
        box.innerHTML = `
          <p class="confirm-text"><b>Eliminare ${esc(p)}?</b><br>Le voci di ${esc(p)} già registrate, anche nei giorni passati, e i suoi alimenti del template e degli abituali passano in:</p>
          <div class="chips pm-target">${others.map(o => `<button class="chip${o === target ? ' on' : ''}" data-p="${esc(o)}">${esc(o)}</button>`).join('')}</div>
          <div class="row-btns">
            <button class="btn ghost" id="pmNo">Annulla</button>
            <button class="btn danger" id="pmYes">Sì, elimina</button>
          </div>`;
        $$('.pm-target .chip', box).forEach(c => { c.onclick = () => { target = c.dataset.p; draw(); }; });
        $('#pmNo', box).onclick = () => { box.hidden = true; $('#pmMain', body).hidden = false; };
        $('#pmYes', box).onclick = async () => {
          $('#pmYes', box).textContent = 'Elimino…';
          lock(true);
          const ok = await savePasti(others, [{ da: p, a: target }]);
          if (ok) toast(`${p} eliminato, le sue voci sono in ${target}`);
          if (!$('#sheet').hidden && $('#pmConfirm')) openPasti();
        };
      };
      draw();
      $('#pmMain', body).hidden = true;
      box.hidden = false;
    };
  });
}

/* ------------------------------------------------------------------ */
/* Peso: pesate, tendenza, mantenimento stimato, analisi settimanale   */
/* ------------------------------------------------------------------ */
/*
 * Una pesata al giorno (peso al mattino, vita facoltativa una volta a settimana, nota per i giorni anomali).
 * Tendenza: media mobile esponenziale al 10% al giorno (circa 10 giorni), stesso calcolo dello script:
 * tra due pesate distanti g giorni la nuova pesa 1 − 0,9^g.
 * Mantenimento stimato: kcal medie − Δ tendenza × 7700 / giorni (7700 kcal ≈ 1 kg di grasso).
 */
const PESO_ALFA = 0.1;
const KCAL_KG = 7700;
const PESO_RANGES = [[30, '1 mese'], [90, '3 mesi'], [180, '6 mesi'], [365, '1 anno']];
const NOTE_RAPIDE = ['Cena salata', 'Tanti carboidrati', 'Alcol', 'Viaggio', 'Malato', 'Poco sonno'];

function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
/** Lunedì della settimana di una data (yyyy-mm-dd). */
function mondayOf(s) { const d = parseDate(s); return addDays(s, -((d.getDay() + 6) % 7)); }
function fmtKg(n, dec = 1) { return fmt(n, dec); }
function fmtSigned(n, dec = 1) { const v = Number(n.toFixed(dec)); return (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v), dec); }
function shortDate(s) { return parseDate(s).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }); }

function pesoOf(date) { return state.pesi[date] || null; }
/** Pesate in ordine di data: [{ date, peso, vita, nota }]. */
function pesiList() { return Object.keys(state.pesi).sort().map(date => ({ date, ...state.pesi[date] })); }

/** Pesate dal foglio, più le modifiche ancora in coda (che vincono). */
function applyServerPesi(list) {
  if (!Array.isArray(list)) return;
  const m = {};
  list.forEach(x => { if (x && x.date) m[x.date] = { peso: x.peso || null, vita: x.vita || null, nota: x.nota || '' }; });
  for (const o of state.outbox) {
    if (o.type !== 'peso') continue;
    if (!o.peso && !o.vita && !o.nota) delete m[o.date];
    else m[o.date] = { peso: o.peso, vita: o.vita, nota: o.nota };
  }
  state.pesi = m;
  store.set('pesi', m);
}

/** Salva (o toglie, se tutto vuoto) peso, vita e nota di un giorno; va nel foglio con la coda. */
function savePeso(date, rec) {
  const r = { peso: rec.peso || null, vita: rec.vita || null, nota: String(rec.nota || '').trim() };
  if (!r.peso && !r.vita && !r.nota) delete state.pesi[date]; else state.pesi[date] = r;
  store.set('pesi', state.pesi);
  queue({ type: 'peso', date, ...r });
  render();
  if (state.view === 'history') renderHistory();
  flush();
}

/** Tendenza: { date: kg } per i giorni con una pesata. */
function trendOf(list) {
  const out = {};
  let t = null, prev = null;
  for (const x of list) {
    if (!x.peso) continue;
    t = t === null ? x.peso : t + (1 - Math.pow(1 - PESO_ALFA, Math.max(1, daysBetween(prev, x.date)))) * (x.peso - t);
    prev = x.date;
    out[x.date] = t;
  }
  return out;
}

/** Strumenti di calcolo sulle pesate: tendenza a una data (l'ultima fino a quel giorno), ultima vita, ecc. */
function pesoCtx() {
  const list = pesiList();
  const w = list.filter(x => x.peso);
  const tm = trendOf(w);
  const at = d => { let v = null; for (const x of w) { if (x.date > d) break; v = tm[x.date]; } return v; };
  const vite = list.filter(x => x.vita);
  return { list, w, tm, at, vite, first: w.length ? w[0].date : null };
}

/**
 * Mantenimento stimato sulla finestra (fine − giorni, fine]: kcal medie dei giorni registrati
 * meno la variazione del peso convertita in kcal. null se i dati non bastano.
 * La variazione è la pendenza della retta che passa meglio tra le pesate della finestra (minimi quadrati):
 * come la tendenza toglie il rumore di acqua e sale, ma non resta indietro quando cambi alimentazione.
 * dayOk(date) dice se un giorno entra nella media (registrato, non oggi, stime secondo la scelta).
 */
function mantenimento(ctx, kcalOf, dayOk, fine, giorni, minSpan) {
  if (!ctx.first) return null;
  let inizio = addDays(fine, -giorni);
  if (ctx.first > inizio) inizio = ctx.first;
  const span = daysBetween(inizio, fine);
  if (span < minSpan) return null;
  const pts = ctx.w.filter(x => x.date >= inizio && x.date <= fine);
  if (pts.length < Math.max(4, Math.ceil(span / 4))) return null;
  if (daysBetween(pts[0].date, pts[pts.length - 1].date) < span * 0.6) return null;
  const fit = pearson(pts.map(x => daysBetween(inizio, x.date)), pts.map(x => x.peso));
  const pend = fit ? fit.slope : 0; // kg al giorno (pesate tutte uguali: 0)
  const kc = [];
  for (let d = addDays(inizio, 1); d <= fine; d = addDays(d, 1)) if (dayOk(d)) kc.push(kcalOf(d));
  if (kc.length < Math.max(5, Math.round(span / 2))) return null;
  const media = kc.reduce((a, b) => a + b, 0) / kc.length;
  const delta = pend * span;
  return { kcal: media - pend * KCAL_KG, media, delta, span, giorni: kc.length, kgSett: pend * 7, inizio, fine, pesate: pts.length };
}

/** Passo tondo per le tacche di un asse: 1, 2, 2,5 o 5 per una potenza di 10, per circa n tacche. */
function niceStep(range, n) {
  const raw = range / Math.max(1, n);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(v => v >= raw) || 10 * p;
}

/** Correlazione (r) e pendenza della retta dei minimi quadrati; r = null se una delle due serie è costante. */
function pearson(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  if (!sxx) return null;
  return { r: syy ? sxy / Math.sqrt(sxx * syy) : null, slope: sxy / sxx, n };
}
function corrLabel(r) {
  const a = Math.abs(r);
  return a < 0.2 ? 'nessun legame' : a < 0.4 ? 'debole' : a < 0.6 ? 'moderato' : 'forte';
}

/** Riga del peso nel diario, sotto il riepilogo. */
function renderPesoRow() {
  const btn = $('#dayWeight');
  if (!btn) return;
  const rec = pesoOf(state.date);
  const ctx = pesoCtx();
  const isToday = state.date === todayStr();
  if (rec && (rec.peso || rec.vita || rec.nota)) {
    const t = rec.peso ? ctx.at(state.date) : null;
    const t14 = ctx.at(addDays(state.date, -14));
    const trend = t !== null && t14 !== null ? ` · ${fmtSigned((t - t14) / 2, 2)} kg/sett.` : '';
    btn.className = 'weigh on';
    btn.innerHTML = `<span class="wg-main">⚖ ${rec.peso ? fmtKg(rec.peso) + ' kg' : 'Peso non segnato'}${rec.vita ? ` · vita ${fmtKg(rec.vita)} cm` : ''}</span>
      <span class="wg-sub">${t !== null ? `tendenza ${fmtKg(t, 1)} kg${trend}` : ''}${rec.nota ? `${t !== null ? ' · ' : ''}⚑ ${esc(rec.nota)}` : ''}</span>`;
  } else {
    btn.className = 'weigh';
    btn.innerHTML = `<span class="wg-main">⚖ ${isToday ? 'Segna il peso di stamattina' : 'Segna il peso'}</span>
      <span class="wg-sub">${isToday ? 'a digiuno, dopo il bagno' : 'nessuna pesata questo giorno'}</span>`;
  }
  btn.onclick = () => openPeso(state.date);
}

/** Foglio per segnare peso, vita e nota di un giorno. */
function openPeso(date) {
  const rec = pesoOf(date) || {};
  const ctx = pesoCtx();
  const prevW = ctx.w.filter(x => x.date < date).pop();
  const prevV = ctx.vite.filter(x => x.date < date).pop();
  const lastAll = ctx.w[ctx.w.length - 1];
  const basePeso = prevW ? prevW.peso : lastAll ? lastAll.peso : null;
  const baseVita = prevV ? prevV.vita : null;
  const vitaHint = prevV
    ? `ultima: ${fmtKg(prevV.vita)} cm, ${daysBetween(prevV.date, date) === 1 ? 'ieri' : daysBetween(prevV.date, date) + ' giorni fa'}`
    : 'una volta a settimana basta';
  const vitaDue = !rec.vita && (!prevV || daysBetween(prevV.date, date) >= 7);
  openSheet(`
    <h2>⚖ Peso · ${esc(prettyDate(date))}</h2>
    <p class="muted small">Al mattino, dopo il bagno e prima di mangiare: è la misura più costante.</p>
    <label class="sec-label" for="pw">Peso</label>
    <div class="qty-row">
      <button class="step" data-f="pw" data-d="-1">−</button>
      <input id="pw" type="number" inputmode="decimal" step="any" min="0" placeholder="${basePeso ? fmtKg(basePeso) : 'kg'}" value="${rec.peso ?? ''}">
      <span class="unit">kg</span>
      <button class="step" data-f="pw" data-d="1">+</button>
    </div>
    <label class="sec-label" for="pv">Vita${vitaDue ? ' <span class="badge">da misurare</span>' : ''}</label>
    <div class="qty-row">
      <button class="step" data-f="pv" data-d="-1">−</button>
      <input id="pv" type="number" inputmode="decimal" step="any" min="0" placeholder="${baseVita ? fmtKg(baseVita) : 'cm'}" value="${rec.vita ?? ''}">
      <span class="unit">cm</span>
      <button class="step" data-f="pv" data-d="1">+</button>
    </div>
    <p class="muted small pv-hint">All'altezza dell'ombelico, rilassato · ${esc(vitaHint)}</p>
    <label class="sec-label" for="pn">Giorno anomalo? (facoltativo)</label>
    <input class="search" id="pn" type="text" maxlength="200" placeholder="Es. cena salata, viaggio…" value="${esc(rec.nota || '')}" autocomplete="off">
    <div class="chips pn-chips">${NOTE_RAPIDE.map(n => `<button class="chip" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    <button class="btn" id="pok">Salva</button>
    ${rec.peso || rec.vita || rec.nota ? '<div style="height:8px"></div><button class="btn danger" id="pdel">Elimina</button>' : ''}
  `, body => {
    const steps = { pw: [0.1, basePeso], pv: [0.5, baseVita] };
    $$('.step', body).forEach(b => {
      b.addEventListener('pointerdown', ev => ev.preventDefault());
      b.addEventListener('mousedown', ev => ev.preventDefault());
      b.onclick = () => {
        const input = $('#' + b.dataset.f, body);
        const [step, base] = steps[b.dataset.f];
        const cur = numIn(input.value) || base || 0;
        // il primo tocco su un campo vuoto parte dall'ultima misura, senza cambiarla
        input.value = input.value === '' && base ? rq(base) : Math.max(0, rq(cur + Number(b.dataset.d) * step));
      };
    });
    const note = $('#pn', body);
    const syncChips = () => {
      const have = note.value.split(',').map(x => norm(x));
      $$('.pn-chips .chip', body).forEach(c => c.classList.toggle('on', have.includes(norm(c.dataset.n))));
    };
    $$('.pn-chips .chip', body).forEach(c => {
      c.onclick = () => {
        const parts = note.value.split(',').map(x => x.trim()).filter(Boolean);
        const i = parts.findIndex(x => norm(x) === norm(c.dataset.n));
        if (i >= 0) parts.splice(i, 1); else parts.push(c.dataset.n);
        note.value = parts.join(', ');
        syncChips();
      };
    });
    note.oninput = syncChips;
    syncChips();
    $$('input[type=number]', body).forEach(i => i.addEventListener('focus', () => i.select()));
    $('#pok', body).onclick = () => {
      const peso = numIn($('#pw', body).value), vita = numIn($('#pv', body).value);
      if (peso && (peso < 20 || peso > 400)) { toast('Peso fuori scala: controlla il numero'); return; }
      if (vita && (vita < 30 || vita > 250)) { toast('Vita fuori scala: controlla il numero'); return; }
      const r = { peso: peso ? rq(peso) : null, vita: vita ? rq(vita) : null, nota: note.value.trim() };
      closeSheet();
      if (!r.peso && !r.vita && !r.nota) {
        if (rec.peso || rec.vita || rec.nota) savePeso(date, r);
        return;
      }
      savePeso(date, r);
      toast(r.peso ? `Peso salvato: ${fmtKg(r.peso)} kg` : 'Salvato');
    };
    const del = $('#pdel', body);
    if (del) {
      del.onclick = () => {
        const old = { ...rec };
        closeSheet();
        savePeso(date, {});
        toast('Pesata eliminata', { label: 'Annulla', fn: () => savePeso(date, old) });
      };
    }
  });
}

/**
 * Settimane (da lunedì) del periodo: medie dei giorni registrati, Δ della tendenza,
 * proteine per kg, vita e mantenimento stimato su 2 settimane.
 */
function settimane(ctx, days, dayOk, kcalOf, from, end) {
  const byDate = new Map(days.map(r => [r.date, r]));
  const ieri = addDays(end, -1);
  const out = [];
  for (let ms = mondayOf(from); ms <= end; ms = addDays(ms, 7)) {
    const su = addDays(ms, 6);
    const last = su < end ? su : end;
    const ok = [];
    for (let d = ms; d <= last; d = addDays(d, 1)) if (byDate.has(d) && dayOk(d)) ok.push(byDate.get(d));
    const avg = k => (ok.length ? ok.reduce((a, r) => a + (Number(r[k]) || 0), 0) / ok.length : null);
    const pesate = ctx.w.filter(x => x.date >= ms && x.date <= last);
    const tEnd = pesate.length ? ctx.at(last) : null;
    const tPrev = ctx.at(addDays(ms, -1));
    const vite = ctx.vite.filter(x => x.date >= ms && x.date <= last);
    const note = ctx.list.filter(x => x.nota && x.date >= ms && x.date <= last);
    const p = avg('p');
    const w = {
      ms, su, last, inCorso: su >= end, n: ok.length,
      kcal: avg('kcal'), p, c: avg('c'), s: ok.some(r => r.s !== undefined) ? avg('s') : null,
      peso: tEnd, delta: tEnd !== null && tPrev !== null ? tEnd - tPrev : null,
      gkg: p !== null && (tEnd ?? tPrev) ? p / (tEnd ?? tPrev) : null,
      vita: vite.length ? vite[vite.length - 1].vita : null,
      note: note.map(x => x.nota),
      mant: mantenimento(ctx, kcalOf, dayOk, last < ieri ? last : ieri, 14, 10),
    };
    if (w.n || pesate.length || vite.length) out.push(w);
  }
  return out;
}

/** Lettura di peso e vita insieme sulle ultime 4 settimane (servono misure della vita distanti almeno 3 settimane). */
function letturaVita(ctx, end) {
  if (ctx.vite.length < 2) return '';
  const vLast = ctx.vite[ctx.vite.length - 1];
  const vPrev = ctx.vite.filter(x => daysBetween(x.date, vLast.date) >= 21).pop() || ctx.vite[0];
  const gg = daysBetween(vPrev.date, vLast.date);
  if (gg < 21) return '';
  const t1 = ctx.at(vLast.date), t0 = ctx.at(vPrev.date);
  if (t1 === null || t0 === null) return '';
  const dp = (t1 - t0) / gg * 28, dv = (vLast.vita - vPrev.vita) / gg * 28;
  const p = dp > 0.4 ? 1 : dp < -0.4 ? -1 : 0, v = dv >= 1 ? 1 : dv <= -1 ? -1 : 0;
  const testo = {
    '0,-1': 'peso fermo e vita che scende: stai ricomponendo, meno grasso e più muscolo.',
    '1,0': 'peso in salita e vita stabile: probabilmente muscolo o acqua (carboidrati, creatina), non grasso.',
    '1,-1': 'peso in salita e vita che scende: con ogni probabilità muscolo e acqua.',
    '1,1': 'peso e vita in salita: è soprattutto grasso, il surplus è da ridurre.',
    '-1,-1': 'peso e vita in calo: stai perdendo grasso.',
    '-1,0': 'peso in calo e vita stabile: all\'inizio è spesso acqua, guarda la vita nelle prossime settimane.',
    '0,0': 'peso e vita stabili: sei al mantenimento.',
    '0,1': 'peso fermo e vita in salita: controlla come misuri la vita (stessa ora, stesso punto).',
    '-1,1': 'peso in calo ma vita in salita: probabilmente misure prese in modo diverso, ricontrolla.',
  }[p + ',' + v];
  return `<p class="pz-read"><b>Lettura:</b> ${testo} <span class="muted">(${fmtSigned(dp)} kg e ${fmtSigned(dv)} cm ogni 4 settimane, dal ${esc(shortDate(vPrev.date))})</span></p>`;
}

/** Grafico a linee e punti su un asse solo; xs in giorni dall'inizio. */
function lineChart({ W, H, from, end, series, yFmt, band, ticks = 3, padL = 34 }) {
  const padR = 6, padT = 8, padB = 18;
  const n = Math.max(1, daysBetween(from, end));
  const vals = series.flatMap(s => s.pts.map(p => p.v));
  if (!vals.length) return '';
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.12, band || 0.5);
  lo -= pad; hi += pad;
  // estremi allineati a tacche tonde (es. 80,5 · 81 · 81,5)
  const step = niceStep(hi - lo, ticks);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const x = d => padL + (W - padL - padR) * daysBetween(from, d) / n;
  const y = v => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
  let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">`;
  for (let v = lo; v <= hi + step / 1000; v += step) {
    svg += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${padL - 4}" y="${y(v) + 3}" text-anchor="end">${yFmt(v)}</text>`;
  }
  svg += xLabels(from, end, x, H);
  for (const s of series) {
    if (s.line && s.pts.length > 1) svg += `<polyline class="${s.cls}" points="${s.pts.map(p => `${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}"/>`;
    if (s.dots) for (const p of s.pts) svg += `<circle class="${s.cls}${p.flag ? ' flag' : ''}" cx="${x(p.d).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="${s.r || 3}"><title>${esc(p.t)}</title></circle>`;
  }
  return svg + '</svg>';
}
function xLabels(from, end, x, H) {
  const n = daysBetween(from, end);
  const step = n > 200 ? 60 : n > 100 ? 30 : n > 45 ? 14 : 7;
  let out = '';
  for (let d = end; d >= from; d = addDays(d, -step)) {
    out += `<text class="ax" x="${x(d)}" y="${H - 4}" text-anchor="${d === end ? 'end' : 'middle'}">${esc(shortDate(d))}</text>`;
  }
  return out;
}

/** Card "Peso" dello Storico. days = giorni dal foglio (fino a oggi), est(r) = giorno stimato, incl = stime nelle medie. */
function pesoCardHtml(days, est, incl, W) {
  const end = todayStr();
  const ctx = pesoCtx();
  const range = state.pesoDays;
  const from = addDays(end, -range + 1);
  const seg = `<div class="seg" id="pesoRange">${PESO_RANGES.map(([d, l]) => `<button data-d="${d}" class="${d === range ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (!ctx.list.length) {
    return `<h2>Peso</h2>
      <p class="muted small">Segna il peso dal diario (riga ⚖ sotto il riepilogo), meglio ogni mattina o almeno 3–4 volte a settimana, e la vita una volta a settimana. Qui vedrai la tendenza, quante kcal ti servono davvero per mantenere e cosa muove il tuo peso.</p>`;
  }
  const byDate = new Map(days.map(r => [r.date, r]));
  const dayOk = d => { const r = byDate.get(d); return Boolean(r) && r.kcal > 0 && d !== end && (incl || !est(r)); };
  const kcalOf = d => byDate.get(d).kcal;
  const ieri = addDays(end, -1);

  // riquadri in alto
  const tNow = ctx.at(end);
  const t14 = ctx.at(addDays(end, -14));
  let kgSett = null;
  if (tNow !== null && t14 !== null) kgSett = (tNow - t14) / 2;
  else if (tNow !== null && ctx.first && daysBetween(ctx.first, end) >= 7) kgSett = (tNow - ctx.at(ctx.first)) / daysBetween(ctx.first, end) * 7;
  const vLast = ctx.vite[ctx.vite.length - 1];
  const vPrev = vLast ? ctx.vite.filter(x => daysBetween(x.date, vLast.date) >= 21).pop() : null;
  const mant = mantenimento(ctx, kcalOf, dayOk, ieri, 28, 14);
  const tiles = `<div class="stats pz-tiles">
    <div><b>${tNow !== null ? fmtKg(tNow) : '–'}</b><span>tendenza kg</span></div>
    <div><b>${kgSett !== null ? fmtSigned(kgSett, 2) : '–'}</b><span>kg a settimana</span></div>
    <div><b>${vLast ? fmtKg(vLast.vita) : '–'}</b><span>vita cm${vLast && vPrev ? ` (${fmtSigned(vLast.vita - vPrev.vita)})` : ''}</span></div>
  </div>`;
  const giorniDati = ctx.first ? daysBetween(ctx.first, end) : 0;
  const mantBox = mant
    ? `<div class="pz-mant">
        <div class="pz-mant-k">Il tuo mantenimento stimato</div>
        <div class="pz-mant-v">~${fmt(Math.round(mant.kcal / 10) * 10)} kcal</div>
        <p class="muted small">Ultimi ${mant.span} giorni: hai mangiato in media ${fmt(mant.media)} kcal (${mant.giorni} giorni registrati${incl ? '' : ', senza i giorni stimati'}) e, sulla retta delle ${mant.pesate} pesate, il peso è ${mant.delta >= 0 ? 'salito' : 'sceso'} di ${fmtKg(Math.abs(mant.delta), 2)} kg (${fmtSigned(mant.kgSett, 2)} kg/sett.).</p>
        <p class="small pz-targets">Per −0,5 kg/sett. ≈ <b>${fmt(Math.round((mant.kcal - 550) / 10) * 10)}</b> kcal · per +0,25 kg/sett. ≈ <b>${fmt(Math.round((mant.kcal + 275) / 10) * 10)}</b> kcal</p>
      </div>`
    : `<div class="pz-mant off"><div class="pz-mant-k">Mantenimento stimato</div>
        <p class="muted small">Compare dopo almeno 14 giorni di pesate (3–4 a settimana) e di diario${giorniDati ? `: per ora ${giorniDati} ${giorniDati === 1 ? 'giorno' : 'giorni'} dalla prima pesata` : ''}.</p></div>`;

  // grafici: peso (punti) e tendenza (linea), poi kcal al giorno e vita, ognuno con il suo asse
  const inRange = ctx.w.filter(x => x.date >= from);
  const prima = ctx.w.filter(x => x.date < from).pop();
  const trendPts = (prima ? [{ d: from, v: ctx.at(from) }] : []).concat(inRange.map(x => ({ d: x.date, v: ctx.tm[x.date] })));
  const weightSvg = inRange.length ? lineChart({
    W, H: 170, from, end, yFmt: v => fmtQ(rq(v)),
    series: [
      { cls: 'pz-raw', dots: true, r: 3, pts: inRange.map(x => ({ d: x.date, v: x.peso, flag: Boolean(pesoOf(x.date)?.nota),
        t: `${shortDate(x.date)}: ${fmtKg(x.peso)} kg (tendenza ${fmtKg(ctx.tm[x.date], 2)})${pesoOf(x.date)?.nota ? ' · ' + pesoOf(x.date).nota : ''}` })) },
      { cls: 'pz-trend', line: true, pts: trendPts },
    ],
  }) : '<p class="muted small">Nessuna pesata nel periodo.</p>';
  const kcalSvg = kcalChart(days.filter(r => r.date >= from), from, end, W, est, incl);
  const viteIn = ctx.vite.filter(x => x.date >= from);
  const vitaSvg = viteIn.length >= 2 ? lineChart({
    W, H: 90, from, end, yFmt: v => fmtQ(rq(v)), band: 1, ticks: 2,
    series: [{ cls: 'pz-vita', line: true, dots: true, r: 3, pts: viteIn.map(x => ({ d: x.date, v: x.vita, t: `${shortDate(x.date)}: vita ${fmtKg(x.vita)} cm` })) }],
  }) : '';

  // tabella settimanale (dalla più recente)
  const weeks = settimane(ctx, days, dayOk, kcalOf, from, end);
  const cell = (v, f) => (v === null || v === undefined ? '<span class="muted">–</span>' : f(v));
  const table = weeks.length ? `<div class="pz-scroll"><table class="pz-table">
    <thead><tr><th>Settimana</th><th>Kcal</th><th>Δ kg</th><th>Mant.</th><th>Prot g/kg</th><th>Carb g</th><th>Saturi g</th><th>Vita</th></tr></thead>
    <tbody>${weeks.slice().reverse().map(w => `<tr>
      <th>${esc(shortDate(w.ms))}${w.note.length ? ` <span class="pz-flag" title="${esc(w.note.join(' · '))}">⚑</span>` : ''}<small>${w.n} ${w.n === 1 ? 'giorno' : 'giorni'}${w.inCorso ? ' · in corso' : ''}</small></th>
      <td>${cell(w.kcal, v => fmt(v))}</td>
      <td>${cell(w.delta, v => fmtSigned(v, 2))}</td>
      <td>${cell(w.mant, m => fmt(Math.round(m.kcal / 10) * 10))}</td>
      <td>${cell(w.gkg, v => fmt(v, 1))}</td>
      <td>${cell(w.c, v => fmt(v))}</td>
      <td>${cell(w.s, v => fmt(v, 1))}</td>
      <td>${cell(w.vita, v => fmtKg(v))}</td>
    </tr>`).join('')}</tbody></table></div>
    <p class="muted small">Medie dei giorni registrati${incl ? '' : ' (senza i giorni stimati)'}, oggi escluso. Δ kg = variazione della tendenza nella settimana. Mant. = mantenimento stimato sulle 2 settimane fino a quella (scorri a destra per le altre colonne). ⚑ = giorni con una nota.</p>` : '';

  return `<h2>Peso</h2>${seg}${tiles}${letturaVita(ctx, end)}${mantBox}
    <div class="pz-chart">
      <div class="pz-legend"><span><i class="lg-dot"></i>pesata</span><span><i class="lg-line"></i>tendenza</span><span><i class="lg-dot flag"></i>giorno con nota</span></div>
      ${weightSvg}
    </div>
    ${kcalSvg ? `<div class="pz-chart"><div class="pz-sub">Kcal al giorno</div>${kcalSvg}</div>` : ''}
    ${vitaSvg ? `<div class="pz-chart"><div class="pz-sub">Vita (cm)</div>${vitaSvg}</div>` : ''}
    ${weeks.length ? `<h3 class="pz-h3">Settimana per settimana</h3>${table}` : ''}
    ${correlazioniHtml(weeks)}`;
}

/** Kcal al giorno allineate al grafico del peso (stesso asse dei tempi), colorate per obiettivo come il grafico in alto. */
function kcalChart(rows, from, end, W, est, incl) {
  if (!rows.some(r => r.kcal > 0)) return '';
  const H = 90, padL = 34, padR = 6, padT = 6, padB = 16;
  const gk = state.obiettivi.kcal;
  const top = Math.max(gk.max || 0, gk.min || 0, ...rows.map(r => r.kcal), 500);
  const step = niceStep(top, 3);
  const max = Math.ceil(top * 1.04 / step) * step;
  const n = Math.max(1, daysBetween(from, end));
  const x = d => padL + (W - padL - padR) * daysBetween(from, d) / n;
  const bw = Math.max(1, (W - padL - padR) / (n + 1) * 0.7);
  const y = v => padT + (H - padT - padB) * (1 - v / max);
  let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">`;
  for (let v = 0; v <= max; v += step) {
    svg += `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${padL - 4}" y="${y(v) + 3}" text-anchor="end">${fmt(v)}</text>`;
  }
  // fascia dell'obiettivo, come nel grafico in alto
  if (gk.min !== null && gk.max !== null) svg += `<rect class="goal-band" x="${padL}" width="${W - padL - padR}" y="${y(gk.max)}" height="${y(gk.min) - y(gk.max)}"/>`;
  for (const r of rows) {
    if (!(r.kcal > 0)) continue;
    const st = goalState(r.kcal, gk);
    const e = est(r);
    const fuori = r.date === end || (e && !incl);
    svg += `<rect class="bar${st ? ' ' + st : ''}${e ? ' est' : ''}${fuori ? ' out' : ''}" x="${(x(r.date) - bw / 2).toFixed(1)}" y="${y(r.kcal).toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - padB - y(r.kcal)).toFixed(1)}" rx="1"><title>${esc(shortDate(r.date))}: ${fmt(r.kcal)} kcal${e ? ' (stimato)' : ''}${r.date === end ? ' (oggi, non conta)' : ''}</title></rect>`;
  }
  return svg + xLabels(from, end, x, H) + '</svg>';
}

/**
 * Cosa va insieme alla variazione del peso: correlazione tra le medie di una settimana
 * e il Δ della tendenza nella stessa settimana e in quella dopo. Solo settimane complete con almeno 4 giorni registrati.
 */
function correlazioniHtml(weeks) {
  const full = weeks.filter(w => !w.inCorso);
  const next = new Map(full.map((w, i) => [w.ms, full[i + 1] && full[i + 1].ms === addDays(w.ms, 7) ? full[i + 1] : null]));
  const metriche = [['kcal', 'Kcal', 100, 'kcal'], ['c', 'Carboidrati', 50, 'g'], ['gkg', 'Proteine g/kg', 0.2, 'g/kg'], ['s', 'Saturi', 5, 'g']];
  const calc = (k, lag) => {
    const xs = [], ys = [];
    for (const w of full) {
      const t = lag ? next.get(w.ms) : w;
      if (w.n < 4 || w[k] === null || !t || t.delta === null) continue;
      xs.push(w[k]); ys.push(t.delta);
    }
    const c = xs.length >= 4 ? pearson(xs, ys) : null;
    return c && c.r !== null ? c : null;
  };
  const rows = metriche.map(([k, label, unit, u]) => ({ k, label, unit, u, stessa: calc(k, false), dopo: calc(k, true) }));
  const n = Math.max(...rows.map(r => Math.max(r.stessa?.n || 0, r.dopo?.n || 0)));
  if (n < 4) {
    return `<h3 class="pz-h3">Cosa muove il tuo peso</h3><p class="muted small">Servono almeno 4 settimane complete con pesate e almeno 4 giorni di diario ciascuna: per ora ${n}. Lavoro per settimane perché giorno per giorno è quasi tutto acqua e sale.</p>`;
  }
  const rc = c => (c ? `<b>${fmtSigned(c.r, 2).replace('±', '')}</b> <span class="muted">${corrLabel(c.r)}</span>` : '<span class="muted">–</span>');
  const kc = rows[0].dopo || rows[0].stessa;
  const frase = kc && Math.abs(kc.r) >= 0.2
    ? `<p class="small">Nelle tue settimane, <b>100 kcal al giorno in più</b> vanno insieme a <b>${fmtSigned(kc.slope * 100, 2)} kg</b> di tendenza ${rows[0].dopo ? 'la settimana dopo' : 'nella stessa settimana'} (r su ${kc.n} settimane).</p>`
    : '';
  return `<h3 class="pz-h3">Cosa muove il tuo peso</h3>
    <table class="pz-corr"><thead><tr><th></th><th>stessa settimana</th><th>settimana dopo</th></tr></thead>
    <tbody>${rows.map(r => `<tr><th>${r.label}</th><td>${rc(r.stessa)}</td><td>${rc(r.dopo)}</td></tr>`).join('')}</tbody></table>
    ${frase}
    <p class="muted small">Correlazione (r, da −1 a +1) tra le medie della settimana e la variazione della tendenza. Positiva = più ne mangi, più sale il peso. I carboidrati muovono soprattutto acqua, quindi contano nella stessa settimana; le kcal pesano di più la settimana dopo. Con poche settimane i valori cambiano molto.</p>`;
}

async function renderHistory() {
  const end = todayStr();
  const days = state.histDays;
  // con delle pesate chiedo anche i giorni del periodo della card Peso (il grafico in alto usa solo gli ultimi)
  const fetchDays = Object.keys(state.pesi).length ? Math.max(days, state.pesoDays) : days;
  const cacheKey = 'hist' + fetchDays;
  const draw = data => {
    // risposta vecchia (solo array di giorni) o nuova { days, giorni, mesi }
    const all = Array.isArray(data) ? data : data.days;
    const rows = all.slice(-days);
    const giorni = Array.isArray(data) ? data : (data.giorni || data.days);
    const mesi = Array.isArray(data) ? [] : (data.mesi || []);
    // giorno stimato: dal diario sul telefono se c'è (più aggiornato), altrimenti dal foglio
    const est = r => {
      if (state.days[r.date]) return dayStima(r.date).stimato;
      if (Object.prototype.hasOwnProperty.call(state.stimati, r.date)) return state.stimati[r.date];
      return Boolean(r.stimato ?? r.auto);
    };
    const incl = state.histStime;
    // creatina del giorno in grammi: dal diario sul telefono se c'è, altrimenti dal foglio
    const crOf = r => (state.days[r.date]
      ? state.days[r.date].reduce((a, e) => a + (isCreatina(e.alimento) ? Number(e.quantita) || 0 : 0), 0)
      : Number(r.cr) || 0);
    const g = state.obiettivi;
    const gk = g.kcal;
    const max = Math.max(gk.max || 0, gk.min || 0, ...rows.map(r => r.kcal), 500) * 1.1;
    const W = 320, H = 190, padB = 22, padT = 8;
    const bw = W / rows.length;
    const y = v => padT + (H - padB - padT) * (1 - v / max);
    let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">`;
    if (gk.min !== null && gk.max !== null) {
      svg += `<rect class="goal-band" x="0" width="${W}" y="${y(gk.max)}" height="${y(gk.min) - y(gk.max)}"/>`;
    }
    rows.forEach((r, i) => {
      const x = i * bw + bw * 0.15, w = bw * 0.7;
      const top = r.kcal ? y(r.kcal) : H - padB - 2;
      const bst = r.kcal ? goalState(r.kcal, gk) : null;
      const e = r.kcal && est(r);
      svg += `<rect class="bar${r.kcal ? '' : ' zero'}${bst ? ' ' + bst : ''}${e ? ' est' : ''}" x="${x}" y="${top}" width="${w}" height="${H - padB - top}" rx="2"><title>${esc(r.date)}: ${fmt(r.kcal)} kcal${e ? ' (stimato)' : ''}</title></rect>`;
      const step = rows.length > 14 ? 5 : rows.length > 7 ? 2 : 1;
      if (i % step === 0 || i === rows.length - 1) {
        svg += `<text x="${x + w / 2}" y="${H - 6}" text-anchor="middle">${parseDate(r.date).getDate()}</text>`;
      }
    });
    if (gk.max !== null) svg += `<line class="goal" x1="0" x2="${W}" y1="${y(gk.max)}" y2="${y(gk.max)}"/>`;
    if (gk.min !== null) svg += `<line class="goal min" x1="0" x2="${W}" y1="${y(gk.min)}" y2="${y(gk.min)}"/>`;
    svg += '</svg>';
    $('#histChart').innerHTML = svg;

    // giorni con almeno qualcosa di calorico (un giorno con solo creatina o acqua non conta, come nei Mesi)
    const logged = rows.filter(r => r.kcal > 0);
    const nEst = logged.filter(est).length;
    const used = incl ? logged : logged.filter(r => !est(r));
    const avg = k => used.length ? used.reduce((a, r) => a + r[k], 0) / used.length : 0;
    const showSeg = nEst > 0 || mesi.some(m => m.stimati > 0);
    $('#histStats').innerHTML = `<h2>Media dei giorni registrati (${used.length})</h2>
      ${showSeg ? `<div class="seg" id="histEst">
        <button data-v="1" class="${incl ? 'on' : ''}">Con i giorni stimati</button>
        <button data-v="0" class="${incl ? '' : 'on'}">Senza</button>
      </div>
      <p class="muted small est-note">${nEst
        ? `${nEst} ${nEst === 1 ? 'giorno stimato' : 'giorni stimati'} nel periodo${incl ? ', inclusi nella media' : ', esclusi dalla media'}.`
        : 'Nessun giorno stimato nel periodo.'}</p>` : ''}
      <div class="stats">
        <div><b>${fmt(avg('kcal'))}</b><span>kcal</span></div>
        <div><b>${fmt(avg('p'))}</b><span>proteine g</span></div>
        <div><b>${fmt(avg('c'))}</b><span>carboidrati g</span></div>
        <div><b>${fmt(avg('l'))}</b><span>lipidi g</span></div>
      </div>${crStats()}`;
    /*
     * Creatina: media dei grammi sui giorni registrati del periodo, con 0 nei giorni senza creatina.
     * Si conta dal primo giorno con creatina (o da tutto il periodo se era già presa nei mesi condensati);
     * oggi conta solo se l'hai già presa, perché la giornata non è finita.
     */
    function crStats() {
      const seen = new Map();
      giorni.concat(rows).forEach(r => seen.set(r.date, r));
      const prima = mesi.some(m => m.crTot > 0);
      const primo = prima ? '' : [...seen.values()].filter(r => crOf(r) > 0).map(r => r.date).sort()[0];
      if (primo === undefined) return '';
      const cd = rows.filter(r => r.date >= primo && (r.n > 0 || r.kcal > 0 || crOf(r) > 0) && (r.date !== end || crOf(r) > 0));
      if (!cd.length) return '';
      const tot = cd.reduce((a, r) => a + crOf(r), 0);
      const prese = cd.filter(r => crOf(r) > 0).length;
      const dal = primo > rows[0].date ? `, dal ${parseDate(primo).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })} (la prima registrata)` : '';
      return `<div class="cr-box">
        <h2>Creatina</h2>
        <div class="stats cr">
          <div><b>${fmt(tot / cd.length, 1)} g</b><span>media al giorno</span></div>
          <div><b>${prese} / ${cd.length}</b><span>giorni in cui l'hai presa</span></div>
        </div>
        <p class="muted small">Media sui giorni registrati${dal}: i giorni senza creatina contano 0.</p>
      </div>`;
    }
    // card Peso: larga quanto lo spazio disponibile, così punti e testi non si deformano
    const pz = $('#histPeso');
    pz.innerHTML = '';
    const PW = Math.max(260, Math.round(pz.clientWidth - 32)) || 320;
    pz.innerHTML = pesoCardHtml(all, est, incl, PW);
    $$('#pesoRange button').forEach(b => {
      b.onclick = () => {
        state.pesoDays = Number(b.dataset.d);
        store.set('pesoDays', state.pesoDays);
        renderHistory();
      };
    });
    const pctx = pesoCtx();
    const pesoTxt = d => (state.pesi[d] && state.pesi[d].peso ? `<small class="pz-txt">⚖ ${fmtKg(state.pesi[d].peso)} kg</small>` : '');
    /* peso dei mesi: media delle pesate e variazione della tendenza (come nella scheda Mesi) */
    const pesoMese = k => {
      const mese = pctx.w.filter(x => x.date.slice(0, 7) === k);
      if (!mese.length) return '';
      const prima = pctx.w.filter(x => x.date.slice(0, 7) < k).pop();
      const media = mese.reduce((a, x) => a + x.peso, 0) / mese.length;
      const delta = prima || mese.length > 1 ? pctx.tm[mese[mese.length - 1].date] - (prima ? pctx.tm[prima.date] : pctx.tm[mese[0].date]) : null;
      return `<small class="pz-txt">⚖ ${fmtKg(media)} kg${delta !== null ? ` · ${fmtSigned(delta)} kg` : ''}</small>`;
    };
    // giorni non ancora condensati (dal più recente), poi i mesi condensati
    $('#histList').innerHTML = '<h2>Giorni</h2>' + giorni.slice().reverse().map(r => `<div class="li">
      <span><button data-date="${esc(r.date)}">${esc(prettyDate(r.date))}</button>${r.kcal && est(r) ? ' <span class="badge est">≈ stimato</span>' : ''}</span>
      <span>${r.kcal ? fmt(r.kcal) + ' kcal · P ' + fmt(r.p) + ' C ' + fmt(r.c) + ' L ' + fmt(r.l) : crOf(r) > 0 ? '' : '<span class="muted">-</span>'}${crOf(r) > 0 ? `<small class="cr-txt">creatina ${fmtQ(crOf(r))} g</small>` : ''}${pesoTxt(r.date)}</span>
    </div>`).join('');
    const box = $('#histMonths');
    box.hidden = !mesi.length;
    const mVal = m => {
      if (!m.giorni) return '<span class="muted">-</span>';
      const v = incl || !m.stimati ? m : m.senza;
      if (!v) return '<span class="muted">tutti stimati</span>';
      return fmt(v.kcal) + ' kcal · P ' + fmt(v.p) + ' C ' + fmt(v.c) + ' L ' + fmt(v.l);
    };
    box.innerHTML = mesi.length ? `<h2>Mesi</h2><p class="muted small">Media al giorno sui giorni registrati${incl ? '' : ' (senza i giorni stimati)'}. Dal 15 di ogni mese il mese precedente viene condensato qui.</p>` + mesi.map(m => `<div class="li month">
      <div><b>${esc(monthName(m.mese))}</b><small>${m.giorni} ${m.giorni === 1 ? 'giorno registrato' : 'giorni registrati'}${m.stimati ? ` · <span class="est-txt">${m.stimati} ${m.stimati === 1 ? 'stimato' : 'stimati'}</span>` : ''}</small></div>
      <span>${mVal(m)}${m.creatina !== null && m.creatina !== undefined ? `<small class="cr-txt">creatina ${fmt(m.creatina, 1)} g/giorno</small>` : ''}${pesoMese(m.mese)}</span>
    </div>`).join('') : '';
    $$('#histEst button').forEach(b => {
      b.onclick = () => {
        state.histStime = b.dataset.v === '1';
        store.set('histStime', state.histStime);
        draw(data);
      };
    });
    $$('#histList button').forEach(b => {
      b.onclick = () => { state.date = b.dataset.date; switchView('day'); loadDay(state.date); };
    });
  };
  const cached = store.get(cacheKey, null);
  if (cached) draw(cached);
  else $('#histChart').innerHTML = '<p class="muted center">Caricamento…</p>';
  if (!configured()) return;
  try {
    const data = await api('history', { days: fetchDays, end });
    const keep = { days: data.days, giorni: data.giorni || data.days, mesi: data.mesi || [] };
    store.set(cacheKey, keep);
    applyServerPesi(data.pesi);
    if (state.view === 'history' && state.histDays === days) draw(keep);
  } catch (err) {
    if (!cached) $('#histChart').innerHTML = `<p class="muted center">${esc(err.message)}</p>`;
  }
}

function renderSettings() {
  $('#cfgUrl').value = state.cfg.url;
  $('#cfgToken').value = state.cfg.token;
  const g = state.obiettivi;
  ['kcal', 'p', 'c', 'l'].forEach(k => {
    $(`#g-${k}-min`).value = g[k].min ?? '';
    $(`#g-${k}-max`).value = g[k].max ?? '';
  });
  const at = store.get('catalogAt', 0);
  $('#cfgStatus').textContent = configured()
    ? `${state.foods.length} voci in catalogo${at ? ', aggiornato ' + new Date(at).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : ''}.`
    : 'Inserisci URL e token per collegare il foglio.';
  renderTemplate();
  updateSyncDot();
  $('#appVersion').textContent = APP_VERSION;
}

function switchView(v) {
  state.view = v;
  ['day', 'history', 'book', 'settings'].forEach(x => { $('#view-' + x).hidden = x !== v; });
  $$('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $('#fab').hidden = v !== 'day';
  $('.topbar').style.display = v === 'day' ? '' : 'none';
  if (v === 'day') render();
  if (v === 'history') renderHistory();
  if (v === 'settings') renderSettings();
  if (v === 'book') renderBook();
  $('main').scrollTop = 0;
}

/* ------------------------------------------------------------------ */
/* Trascinamento delle voci (pressione lunga, poi trascina)            */
/* ------------------------------------------------------------------ */

const drag = { timer: null, active: false, justDropped: false };
const LONG_PRESS_MS = 300;

/**
 * Trascinamento con pressione lunga, usato dal diario e dal template.
 * st: stato ({ active, timer, justDropped, row, ph, from, ... });
 * cfg: box (contenitore), rowSel (voci trascinabili), noStart (dove la pressione non vale),
 *      groupSel (gruppi = pasti), emptySel (scritta "Vuoto"), dropClass (gruppo di arrivo evidenziato), onDrop.
 */
function setupLongPressDrag(st, cfg) {
  const box = cfg.box;
  box.addEventListener('pointerdown', e => {
    const row = e.target.closest(cfg.rowSel);
    if (!row || row.classList.contains('placeholder') || e.button > 0 || st.active || e.target.closest(cfg.noStart)) return;
    st.start = { x: e.clientX, y: e.clientY };
    clearTimeout(st.timer);
    st.timer = setTimeout(() => startDrag(st, cfg, row, e.clientY), LONG_PRESS_MS);
  });
  // se il dito si muove prima della pressione lunga, è uno scorrimento
  window.addEventListener('pointermove', e => {
    if (st.active) { st.lastY = e.clientY; moveDrag(st, cfg, e.clientY); return; }
    if (st.timer && st.start && Math.hypot(e.clientX - st.start.x, e.clientY - st.start.y) > 8) {
      clearTimeout(st.timer); st.timer = null;
    }
  });
  const end = () => {
    clearTimeout(st.timer); st.timer = null;
    if (!st.active) return;
    st.active = false;
    st.justDropped = true;
    setTimeout(() => { st.justDropped = false; }, 350);
    document.body.classList.remove('drag-on');
    cfg.onDrop();
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  // durante il trascinamento la pagina non deve scorrere da sola
  document.addEventListener('touchmove', e => { if (st.active) e.preventDefault(); }, { passive: false });
  box.addEventListener('contextmenu', e => { if (st.active || st.timer) e.preventDefault(); });
}

function startDrag(st, cfg, row, y) {
  st.timer = null;
  st.active = true;
  st.row = row;
  st.from = row.closest(cfg.groupSel);
  const r = row.getBoundingClientRect();
  st.offset = y - r.top;
  // segnaposto al posto della voce, che diventa "flottante" e segue il dito
  const ph = document.createElement('div');
  ph.className = 'entry placeholder';
  ph.style.height = r.height + 'px';
  row.parentNode.insertBefore(ph, row);
  st.ph = ph;
  Object.assign(row.style, { position: 'fixed', left: r.left + 'px', width: r.width + 'px', top: r.top + 'px', margin: 0 });
  row.classList.add('dragging');
  document.body.classList.add('drag-on');
  if (navigator.vibrate) navigator.vibrate(25);
  st.lastY = y;
  autoScroll(st, cfg);
}

function moveDrag(st, cfg, y) {
  st.row.style.top = (y - st.offset) + 'px';
  // gruppo sotto il dito (o il più vicino)
  const groups = $$(cfg.groupSel, cfg.box);
  let g = groups.find(c => { const r = c.getBoundingClientRect(); return y >= r.top && y <= r.bottom; });
  if (!g) {
    g = groups.reduce((best, c) => {
      const r = c.getBoundingClientRect();
      const d = Math.min(Math.abs(y - r.top), Math.abs(y - r.bottom));
      return !best || d < best.d ? { c, d } : best;
    }, null).c;
  }
  if (cfg.dropClass) groups.forEach(c => c.classList.toggle(cfg.dropClass, c === g && c !== st.from));
  // posizione tra le voci di quel gruppo
  const rows = $$(cfg.rowSel + ':not(.dragging):not(.placeholder)', g);
  const ref = rows.find(r => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; }) || null;
  if (st.ph.parentNode !== g || st.ph.nextSibling !== ref) g.insertBefore(st.ph, ref);
  $$(cfg.emptySel, cfg.box).forEach(m => { m.hidden = m.parentNode === g; });
}

function autoScroll(st, cfg) {
  if (!st.active) return;
  const main = $('main'), mr = main.getBoundingClientRect(), y = st.lastY;
  const edge = 70;
  let v = 0;
  if (y < mr.top + edge) v = -Math.ceil((mr.top + edge - y) / 6);
  else if (y > mr.bottom - edge) v = Math.ceil((y - (mr.bottom - edge)) / 6);
  if (v) { main.scrollTop += v; moveDrag(st, cfg, y); }
  requestAnimationFrame(() => autoScroll(st, cfg));
}

function endDrag() {
  const card = drag.ph.parentNode.closest('.meal');
  const toMeal = card.dataset.meal;
  const token = el => (el.dataset.id ? 'e:' + el.dataset.id : 'g:' + el.dataset.gk);
  const moved = token(drag.row);
  // nuovo ordine del pasto di destinazione (voci vere e vuote insieme), con la voce al posto del segnaposto
  const tokens = [];
  for (const el of $$('.entry', card)) {
    if (el === drag.ph) tokens.push(moved);
    else if (!el.classList.contains('dragging')) tokens.push(token(el));
  }
  const entries = entriesFor(state.date);
  const before = mealRows(entries, templateFor(state.date, entries), toMeal).map(x => (x.e ? 'e:' + x.e.id : 'g:' + x.g.key));
  if (toMeal !== drag.from.dataset.meal) {
    if (moved.startsWith('e:')) changeMeal(moved.slice(2), toMeal);
    setMealSequence(state.date, toMeal, tokens);
    toast(`Spostato in ${toMeal}`);
  } else if (tokens.join() !== before.join()) {
    setMealSequence(state.date, toMeal, tokens);
  } else {
    render();
  }
}

/** Sposta una voce in un altro pasto (stessa quantità). */
function changeMeal(id, pasto) {
  for (const e of state.days[state.date] || []) if (e.id === id) e.pasto = pasto;
  queue({ type: 'update', id, patch: { pasto }, local: {} });
}

/* ------------------------------------------------------------------ */
/* Bottom sheet                                                        */
/* ------------------------------------------------------------------ */

let sheetCleanup = null;
// quando non è null, i fogli di aggiunta lavorano per il template invece che per il diario
let pick = null;
function openSheet(html, onMount) {
  // passando da un foglio all'altro chiudo quello di prima (es. la fotocamera dello scanner)
  if (typeof sheetCleanup === 'function') sheetCleanup();
  sheetCleanup = null;
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  $('#backdrop').hidden = false;
  sheetCleanup = onMount ? onMount($('#sheetBody')) : null;
  if (!history.state || !history.state.sheet) history.pushState({ sheet: true }, '');
}
function closeSheet(fromPop = false) {
  if ($('#sheet').hidden) return;
  if (typeof sheetCleanup === 'function') sheetCleanup();
  sheetCleanup = null;
  pick = null;
  if (document.activeElement && $('#sheet').contains(document.activeElement)) document.activeElement.blur();
  $('#sheet').hidden = true;
  $('#backdrop').hidden = true;
  // tolgo gli effetti del trascinamento, così la prossima apertura riparte pulita
  $('#sheet').style.transform = $('#sheet').style.transition = '';
  $('#backdrop').style.opacity = $('#backdrop').style.transition = '';
  if (!fromPop && history.state && history.state.sheet) history.back();
}

/* Maniglia del pannello: trascinandola in basso il pannello segue il dito;
   oltre un quarto dell'altezza (almeno 80 px) o con un gesto rapido si chiude, altrimenti torna su. */
function setupSheetDrag() {
  const sheet = $('#sheet'), grip = $('.sheet-grip', sheet), back = $('#backdrop');
  let g = null;
  const move = y => {
    g.dy = Math.max(0, y - g.y0);
    sheet.style.transform = g.dy ? `translateY(${g.dy}px)` : '';
    back.style.opacity = String(Math.max(0, 1 - g.dy / g.h));
  };
  grip.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault();
    g = { y0: e.clientY, dy: 0, t0: performance.now(), h: sheet.offsetHeight || 1, id: e.pointerId };
    try { grip.setPointerCapture(e.pointerId); } catch { /* niente */ }
    sheet.style.transition = back.style.transition = 'none';
  });
  grip.addEventListener('pointermove', e => { if (g && e.pointerId === g.id) move(e.clientY); });
  const end = e => {
    if (!g || e.pointerId !== g.id) return;
    const { dy, h, t0 } = g;
    g = null;
    const fast = dy > 30 && dy / Math.max(performance.now() - t0, 1) > 0.6; // px/ms
    if (e.type === 'pointerup' && (dy > Math.max(80, h * 0.25) || fast)) {
      sheet.style.transition = 'transform .18s ease-in';
      back.style.transition = 'opacity .18s ease-in';
      sheet.style.transform = 'translateY(100%)';
      back.style.opacity = '0';
      setTimeout(() => closeSheet(), 180);
    } else {
      sheet.style.transition = 'transform .15s ease-out';
      back.style.transition = 'opacity .15s ease-out';
      sheet.style.transform = '';
      back.style.opacity = '';
    }
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

/* Aggiunta: ricerca alimento */
function openAdd(pasto = defaultMeal(), presetQuery = '', onPick = null) {
  let meal = pasto;
  pick = onPick;
  openSheet(`
    <h2>${onPick ? 'Aggiungi al template' : 'Aggiungi'}</h2>
    ${mealChipsHtml(meal)}
    <div class="row-btns" style="margin-bottom:8px">
      <input class="search" id="q" type="search" placeholder="Cerca alimento o ricetta" autocomplete="off" value="${esc(presetQuery)}">
      <button class="step" id="scanBtn" title="Scansiona codice a barre" aria-label="Scansiona">▥</button>
    </div>
    <div id="stime"></div>
    <div id="favs"></div>
    <div class="results" id="results"></div>
  `, body => {
    const q = $('#q', body);
    const draw = () => {
      $$('#mealChips .chip', body).forEach(c => c.classList.toggle('on', c.dataset.p === meal));
      const favs = abituali(meal, Boolean(onPick));
      $('#favs', body).innerHTML = favs.length && !q.value
        ? `<div class="sec-label">Abituali per ${esc(meal)}</div><div class="chips">${favs.map(f =>
          `<button class="chip fav" data-n="${esc(f.alimento)}" data-q="${f.quantita || ''}">${esc(f.alimento)}${f.quantita ? ' · ' + fmt(f.quantita) : ''}</button>`).join('')}</div>`
        : '';
      $$('#favs .chip', body).forEach(c => {
        c.onclick = () => openQty(byName.get(norm(c.dataset.n)), meal, c.dataset.q ? Number(c.dataset.q) : null);
      });
      // stime rapide per i pasti liberi: un tocco aggiunge la voce e il giorno diventa "stimato"
      const stime = onPick ? [] : stimeFoods();
      $('#stime', body).innerHTML = stime.length && !q.value
        ? `<div class="sec-label">Pasto libero, a occhio</div><div class="chips">${stime.map(f =>
          `<button class="chip stima" data-n="${esc(f.nome)}">≈ ${esc(f.nome)} · ${fmtQ(f.qta)} ${esc(f.unita)}</button>`).join('')}</div>`
        : '';
      $$('#stime .chip', body).forEach(c => {
        c.onclick = () => {
          const food = byName.get(norm(c.dataset.n));
          if (!food) return;
          const date = state.date;
          const before = state.stimati[date];
          const entry = addEntry(food, food.qta, meal);
          closeSheet();
          toast(`${food.nome} in ${meal}: giorno stimato`, {
            label: 'Annulla',
            fn: () => {
              queue({ type: 'delete', id: entry.id });
              if (before === false) setStimato(date, false);
              render();
              flush();
            },
          });
        };
      });
      $('#results', body).innerHTML = results(q.value);
      $$('#results .res', body).forEach(b => {
        b.onclick = () => {
          if (b.dataset.new !== undefined) openNewFood({ nome: q.value.trim() }, meal);
          else if (b.dataset.newRecipe !== undefined) openRecipe(null, { nome: q.value.trim(), back: saved => openQty(saved, meal) });
          else openQty(byName.get(norm(b.dataset.n)), meal);
        };
      });
    };
    $$('#mealChips .chip', body).forEach(c => { c.onclick = () => { meal = c.dataset.p; draw(); }; });
    q.oninput = draw;
    $('#scanBtn', body).onclick = () => openScanner(meal);
    draw();
  });
}

/**
 * Abituali per un pasto: prima i più usati in quel pasto negli ultimi 30 giorni (calcolati dal foglio),
 * poi quelli fissati a mano in Impostazioni F:H, fino a ABITUALI_MAX.
 * Mai alimenti già presenti nel pasto: voci del giorno aperto e voci vuote del template;
 * nel template (inTemplate) quelli già nel template di quel pasto.
 */
const ABITUALI_MAX = 8;
function abituali(meal, inTemplate = false) {
  const gia = new Set();
  if (inTemplate) {
    state.template.forEach(t => { if (t.pasto === meal) gia.add(norm(t.alimento)); });
  } else {
    const entries = entriesFor(state.date);
    entries.forEach(e => { if (e.pasto === meal) gia.add(norm(e.alimento)); });
    templateFor(state.date, entries).forEach(g => { if (g.pasto === meal) gia.add(norm(g.alimento)); });
  }
  const out = [];
  const add = (nome, quantita) => {
    const food = byName.get(norm(nome));
    if (!food || gia.has(norm(food.nome)) || isStima(food) || out.length >= ABITUALI_MAX) return;
    gia.add(norm(food.nome));
    out.push({ alimento: food.nome, quantita: Number(quantita) > 0 ? Number(quantita) : null });
  };
  (state.usati[meal] || []).forEach(u => add(u.alimento, u.quantita));
  state.preferiti.forEach(f => { if (f.pasto === meal) add(f.alimento, f.quantita); });
  return out;
}

function results(query, create = true) {
  const nq = norm(query);
  let list;
  let label;
  if (!nq) {
    list = state.recent.map(n => byName.get(norm(n))).filter(Boolean);
    label = list.length ? 'Recenti' : '';
  } else {
    const words = nq.split(/\s+/);
    list = state.foods
      .map(f => {
        if (!matchesAll(f.nome, words)) return null;
        const n = norm(f.nome);
        let score = n.startsWith(nq) ? 0 : n.split(/\s+/).some(w => w.startsWith(words[0])) ? 1 : 2;
        if (state.recent.includes(f.nome)) score -= 0.5;
        return { f, score };
      })
      .filter(Boolean)
      .sort((a, b) => a.score - b.score || a.f.nome.localeCompare(b.f.nome))
      .slice(0, 40)
      .map(x => x.f);
    label = list.length ? 'Risultati' : '';
  }
  let html = label ? `<div class="sec-label">${label}</div>` : '';
  html += list.map(f => `<button class="res" data-n="${esc(f.nome)}">
      <div class="nm"><div>${esc(f.nome)} ${f.tipo === 'ricetta' ? '<span class="badge">ricetta</span>' : ''}</div>
      <div class="meta">${fmt(f.kcal)} kcal per ${fmtQ(f.qta)} ${esc(f.unita)}${f.categoria && f.tipo !== 'ricetta' ? ' · ' + esc(f.categoria) : ''}</div></div>
      <span class="meta">›</span></button>`).join('');
  if (nq && create) html += `<button class="res" data-new><div class="nm"><div>+ Nuovo alimento “${esc(query.trim())}”</div><div class="meta">Aggiungilo al foglio Alimenti</div></div></button>`;
  if (nq && create) html += `<button class="res" data-new-recipe><div class="nm"><div>+ Nuova ricetta “${esc(query.trim())}”</div><div class="meta">Scegli gli ingredienti, i valori li calcola il foglio</div></div></button>`;
  if (!nq && !list.length) html += `<p class="muted center small">Scrivi per cercare tra ${state.foods.length} alimenti e ricette.</p>`;
  return html;
}

/* Quantità */

function openQty(food, meal, presetQty = null, entry = null, replace = null, hint = null) {
  if (!food && !entry) { toast('Alimento non trovato nel catalogo'); return; }
  const unit = food ? food.unita : entry.unita;
  const name = food ? food.nome : entry.alimento;
  let qty = entry ? entry.quantita : hint !== null ? '' : (presetQty ?? (isStima(food) || food.qta < 50 ? food.qta : 100));
  let pasto = entry ? entry.pasto : meal;
  // il passo si può cambiare qui sotto (campo "Passo − / +") solo per le voci del catalogo
  const custom = food && (!entry || entry.unita === food.unita);
  const defStep = stepOf(null, unit);
  openSheet(`
    ${entry
      ? `<div class="title-btn"><span>${esc(name)}</span> ${food && food.tipo === 'ricetta' ? '<span class="badge">ricetta</span>' : ''}<button class="swap-hint" id="swap" aria-label="Cambia alimento">✎ cambia</button></div>`
      : `<h2>${esc(name)} ${food && food.tipo === 'ricetta' ? '<span class="badge">ricetta</span>' : ''}</h2>`}
    ${replace ? `<p class="muted small">Al posto di ${esc(replace.alimento)} · ${esc(replace.pasto)} · ${esc(prettyDate(replace.date))}</p>` : ''}
    ${entry ? mealChipsHtml(pasto) : (replace ? '' : `<p class="muted small">${pick ? `Template · ${esc(meal)}` : `In ${esc(meal)} · ${esc(prettyDate(state.date))}`}</p>`)}
    <div class="qty-row">
      <button class="step" data-d="-1">−</button>
      <input id="qty" type="number" inputmode="decimal" step="any" min="0" value="${qty}">
      <span class="unit">${esc(unit)}</span>
      <button class="step" data-d="1">+</button>
    </div>
    <div class="chips" id="presets"></div>
    <div class="preview" id="prev"></div>
    ${custom ? `<div class="step-row">
      <label for="passo">Passo − / +</label>
      <input id="passo" type="number" inputmode="decimal" step="any" min="0" placeholder="${fmtQ(defStep)}" value="${food.passo > 0 ? food.passo : ''}">
      <span>${esc(unit)}</span>
      <span class="muted">${food.passo > 0 ? '' : 'predefinito'}</span>
      <button class="edit-food" id="editFood">✎ Modifica ${food.tipo === 'ricetta' ? 'ricetta' : 'alimento'}</button>
    </div>` : ''}
    <button class="btn" id="ok">${entry ? 'Salva' : replace ? 'Sostituisci' : pick ? 'Aggiungi al template' : 'Aggiungi'}</button>
    ${entry ? '<div style="height:8px"></div><button class="btn danger" id="del">Elimina</button>' : ''}
  `, body => {
    const input = $('#qty', body);
    const presets = ['g', 'ml'].includes(unit) ? [30, 50, 80, 100, 150, 200, 250]
      : unit === 'kcal' ? [500, 800, 1200, 1600, 2000, 3000] : [0.5, 1, 2, 3, 4];
    $('#presets', body).innerHTML =
      (hint ? `<button class="chip fav" data-v="${hint}">abituale · ${fmtQ(hint)} ${esc(unit)}</button>` : '') +
      presets.map(p => `<button class="chip" data-v="${p}">${fmtQ(p)} ${esc(unit)}</button>`).join('');
    if (hint) input.placeholder = '0';
    const upd = () => {
      qty = numIn(input.value);
      $('#prev', body).innerHTML = previewHtml(custom ? compute(food, qty) : entryValues(entry, qty));
    };
    input.oninput = upd;
    // toccando − / + o le quantità rapide il campo resta attivo e la tastiera non si chiude
    $$('.step, #presets .chip', body).forEach(b => {
      b.addEventListener('pointerdown', ev => ev.preventDefault());
      b.addEventListener('mousedown', ev => ev.preventDefault());
    });
    // passo: quello scritto nel campo Passo (anche prima di confermarlo), altrimenti quello dell'alimento
    const passoIn = $('#passo', body);
    const curStep = () => (passoIn && numIn(passoIn.value) > 0 ? numIn(passoIn.value) : food ? stepOf(food, unit) : defStep);
    $$('.step', body).forEach(b => {
      b.onclick = () => { input.value = Math.max(0, rq((Number(input.value) || 0) + Number(b.dataset.d) * curStep())); upd(); };
    });
    const commitPasso = () => {
      if (!passoIn) return;
      const n = numIn(passoIn.value);
      const v = n > 0 ? rq(n) : null;
      passoIn.value = v ?? '';
      $('.step-row .muted', body).textContent = v ? '' : 'predefinito';
      if (v === (food.passo > 0 ? food.passo : null)) return;
      setPasso(food, v);
      toast(`Passo di ${food.nome}: ${v ? fmtQ(v) + ' ' + unit : 'predefinito (' + fmtQ(defStep) + ' ' + unit + ')'}`);
    };
    if (passoIn) {
      passoIn.onchange = commitPasso;
      passoIn.oninput = () => { $('.step-row .muted', body).textContent = numIn(passoIn.value) > 0 ? '' : 'predefinito'; };
      passoIn.onkeydown = e => { if (e.key === 'Enter') passoIn.blur(); };
      passoIn.addEventListener('focus', () => setTimeout(() => passoIn.select(), 0));
    }
    $$('#presets .chip', body).forEach(b => { b.onclick = () => { input.value = b.dataset.v; upd(); }; });
    $$('#mealChips .chip', body).forEach(c => {
      c.onclick = () => { pasto = c.dataset.p; $$('#mealChips .chip', body).forEach(x => x.classList.toggle('on', x === c)); };
    });
    $('#ok', body).onclick = () => {
      commitPasso();
      // una voce già nel diario portata a 0 esce dal diario (se è nel template torna voce vuota)
      const empty = String(input.value).trim() === '';
      if (entry ? empty || qty < 0 : !(qty > 0)) { toast('Inserisci una quantità'); return; }
      if (entry && qty === 0) deleteEntry(entry, true);
      else if (entry) updateEntry(entry, qty, pasto);
      else if (replace) { swapEntry(replace, food, qty); toast(`${replace.alimento} → ${food.nome}`); }
      else if (pick) pick(food, qty, meal);
      else { addEntry(food, qty, meal); toast(`${food.nome} aggiunto a ${meal}`); }
      closeSheet();
    };
    if (entry) $('#del', body).onclick = () => { closeSheet(); deleteEntry(entry); };
    if (entry) $('#swap', body).onclick = () => openSwap(entry);
    const ed = $('#editFood', body);
    if (ed) {
      ed.onclick = () => {
        commitPasso();
        // dopo il salvataggio torno qui, con l'alimento aggiornato
        const back = saved => openQty(saved, meal, qty || presetQty, entry ? (entriesFor(entry.date).find(e => e.id === entry.id) || entry) : null, replace, hint);
        if (food.tipo === 'ricetta') openRecipe(food, { back });
        else openNewFood({ ...food }, null, { edit: food, back });
      };
    }
    input.onkeydown = e => { if (e.key === 'Enter') $('#ok', body).click(); };
    upd();
    // niente tastiera all'apertura: si apre solo toccando il campo, che seleziona il valore da sostituire
    input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
  });
}

/* Sostituzione dell'alimento di una voce già nel diario */
function openSwap(entry) {
  openSheet(`
    <h2>Cambia ${esc(entry.alimento)}</h2>
    <p class="muted small">${esc(entry.pasto)} · ${esc(prettyDate(entry.date))}${entry.ora ? ' · ' + esc(entry.ora) : ''}</p>
    <input class="search" id="q" type="search" placeholder="Cerca l'alimento giusto" autocomplete="off">
    <div class="results" id="results"></div>
  `, body => {
    const q = $('#q', body);
    const draw = () => {
      $('#results', body).innerHTML = results(q.value, false);
      $$('#results .res', body).forEach(b => {
        b.onclick = () => {
          const food = byName.get(norm(b.dataset.n));
          if (!food) return;
          const keep = food.unita === entry.unita ? entry.quantita : null;
          openQty(food, entry.pasto, keep, null, entry);
        };
      });
    };
    q.oninput = draw;
    draw();
  });
}

function swapEntry(old, food, qty) {
  const m = roundAll(compute(food, qty));
  const entry = {
    id: uid(), date: old.date, ora: old.ora || '', pasto: old.pasto,
    alimento: food.nome, quantita: Number(qty), unita: food.unita, ...m,
    ordine: old.ordine ?? null,
  };
  queue({ type: 'delete', id: old.id });
  queue({ type: 'add', entry });
  pushRecent(food.nome);
  render();
  flush();
}

/**
 * Passo dei pulsanti − / +: quello dell'alimento (colonna Passo di Alimenti o Ricette),
 * altrimenti 10 per grammi e millilitri, 100 per le kcal (stime) e 1 per le altre unità.
 */
function stepOf(food, unit = food ? food.unita : '') {
  const p = food ? Number(food.passo) : 0;
  if (p > 0 && (!unit || unit === food.unita)) return p;
  return ['g', 'ml'].includes(unit) ? 10 : unit === 'kcal' ? 100 : 1;
}

/** Cambia il passo di un alimento: subito nell'app, poi nel foglio (anche offline, in coda). */
function setPasso(food, passo) {
  const v = Number(passo) > 0 ? rq(Number(passo)) : null;
  food.passo = v;
  store.set('foods', state.foods);
  queue({ type: 'passo', nome: food.nome, passo: v });
  render();
  flush();
}

function nudgeEntry(entry, dir) {
  const step = stepOf(byName.get(norm(entry.alimento)), entry.unita);
  const cur = Number(entry.quantita) || 0;
  const next = rq(cur + dir * step);
  // a 0 la voce esce dal diario: se è nel template torna voce vuota, altrimenti sparisce (con Annulla)
  if (next <= 0) { deleteEntry(entry, true); return; }
  updateEntry(entry, next, entry.pasto);
}

/**
 * + su una voce del template: diventa una voce vera con la quantità abituale
 * (o un passo, se il template non ne ha una), nello stesso punto del pasto;
 * i tocchi successivi agiscono su quella come sulle altre voci.
 */
function nudgeGhost(g) {
  const food = byName.get(norm(g.alimento));
  if (!food) { toast(`${g.alimento} non è più nel catalogo`); return; }
  const entries = entriesFor(state.date);
  const seq = mealRows(entries, templateFor(state.date, entries), g.pasto).map(x => (x.e ? 'e:' + x.e.id : 'g:' + x.g.key));
  const entry = addEntry(food, g.quantita || stepOf(food), g.pasto);
  setMealSequence(state.date, g.pasto, seq.map(tk => (tk === 'g:' + g.key ? 'e:' + entry.id : tk)));
}

function openEdit(entry) {
  // con un'unità diversa da quella dell'alimento la voce si scala in proporzione ai suoi valori
  openQty(foodOf(entry), entry.pasto, null, entry);
}

/* Nuovo alimento */
/**
 * Nuovo alimento, oppure modifica di uno esistente (opts.edit = l'alimento, opts.back = cosa aprire dopo).
 */
function openNewFood(pre = {}, meal = null, opts = {}) {
  const edit = opts.edit || null;
  const cats = [...new Set(state.foods.filter(f => f.tipo === 'alimento').map(f => f.categoria).filter(Boolean))].sort();
  if (pre.categoria && !cats.includes(pre.categoria)) cats.push(pre.categoria);
  if (!cats.some(c => norm(c) === 'stime')) cats.push('Stime');
  const units = ['g', 'ml', 'un', 'porz', 'ft', 'kcal'];
  if (pre.unita && !units.includes(pre.unita)) units.push(pre.unita);
  openSheet(`
    <div class="sheet-head"><h2>${edit ? 'Modifica alimento' : 'Nuovo alimento'}</h2>
      <button class="edit-food" id="nf-scan" aria-label="Leggi il codice a barre">▥ Codice a barre</button></div>
    ${opts.prev ? `<div class="scan-note"><span>${esc(pre.source || '')}</span>
      <button class="edit-food" id="nf-undo">↺ Valori di prima</button></div>` : ''}
    ${edit && !opts.prev ? '<p class="muted small">Valori per la quantità di riferimento. Le voci già nel diario tengono i valori di prima finché non ne cambi la quantità.</p>' : ''}
    <label class="field">Nome<input id="nf-nome" value="${esc(pre.nome || '')}" autocomplete="off"></label>
    <div class="grid3">
      <label class="field">Quantità rif.<input id="nf-qta" type="number" inputmode="decimal" value="${esc(pre.qta || 100)}"></label>
      <label class="field">Unità<select id="nf-unita">${units.map(u => `<option${(pre.unita || 'g') === u ? ' selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
      <label class="field">Kcal<input id="nf-kcal" type="number" inputmode="decimal" value="${esc(pre.kcal)}"></label>
    </div>
    <div class="grid4">
      <label class="field">Proteine (g)<input id="nf-p" type="number" inputmode="decimal" value="${esc(pre.p)}"></label>
      <label class="field">Carboidrati (g)<input id="nf-c" type="number" inputmode="decimal" value="${esc(pre.c)}"></label>
      <label class="field">Lipidi (g)<input id="nf-l" type="number" inputmode="decimal" value="${esc(pre.l)}"></label>
      <label class="field">di cui saturi (g)<input id="nf-sat" type="number" inputmode="decimal" value="${esc(pre.sat)}"></label>
    </div>
    <div class="grid4">
      <label class="field">Categoria<select id="nf-cat"><option value=""></option>${cats.map(c => `<option${pre.categoria === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label class="field">Passo − / +<input id="nf-passo" type="number" inputmode="decimal" placeholder="predefinito" value="${pre.passo > 0 ? esc(pre.passo) : ''}"></label>
    </div>
    ${pre.source && !opts.prev ? `<p class="muted small">${esc(pre.source)}</p>` : ''}
    <div class="row-btns">
      ${edit ? '<button class="btn" data-mode="edit">Salva modifiche</button>' : `<button class="btn ghost" data-mode="only">Salva e basta</button>
      ${meal ? `<button class="btn" data-mode="log">Salva e aggiungi a ${esc(meal)}</button>` : ''}`}
    </div>
  `, body => {
    // valori scritti nel modulo, per riaprirlo uguale dopo la scansione
    const readForm = () => {
      const v = id => $(id, body).value;
      return {
        ...pre, nome: v('#nf-nome'), qta: v('#nf-qta'), unita: v('#nf-unita'), kcal: v('#nf-kcal'), p: v('#nf-p'),
        c: v('#nf-c'), l: v('#nf-l'), sat: v('#nf-sat'), categoria: v('#nf-cat'), passo: numIn(v('#nf-passo')) || null, source: '',
      };
    };
    $('#nf-scan', body).onclick = () => {
      const before = readForm();
      const reopen = (vals, prev) => openNewFood(vals, meal, { ...opts, prev });
      openScanner(meal, {
        back: () => reopen(before, opts.prev),
        onFound: off => {
          // il nome resta quello scritto (in modifica cambiarlo sposterebbe tutti i riferimenti);
          // se il campo è vuoto prendo quello di Open Food Facts
          const nome = String(before.nome || '').trim() ? before.nome : off.nome;
          reopen({ ...before, ...off, nome, categoria: before.categoria, passo: before.passo }, opts.prev || before);
        },
      });
    };
    if (opts.prev) $('#nf-undo', body).onclick = () => openNewFood({ ...opts.prev, source: '' }, meal, { ...opts, prev: null });
    const save = async btn => {
      const v = id => $(id, body).value;
      const food = {
        nome: v('#nf-nome').trim(), qta: numIn(v('#nf-qta')) || 100, unita: v('#nf-unita'),
        kcal: numIn(v('#nf-kcal')), p: numIn(v('#nf-p')), c: numIn(v('#nf-c')),
        l: numIn(v('#nf-l')), sat: numIn(v('#nf-sat')), categoria: v('#nf-cat'),
        passo: numIn(v('#nf-passo')) > 0 ? rq(numIn(v('#nf-passo'))) : null,
      };
      if (!food.nome) { toast('Manca il nome'); return; }
      const dup = byName.get(norm(food.nome));
      if (dup && !(edit && norm(dup.nome) === norm(edit.nome))) { toast('Esiste già un alimento con questo nome'); return; }
      if (!configured()) { toast('Collega prima il foglio nelle Impostazioni'); return; }
      const label = btn.textContent;
      $$('[data-mode]', body).forEach(x => { x.disabled = true; });
      btn.textContent = 'Salvataggio…';
      try {
        if (edit) {
          const data = await api('updateFood', { nome: edit.nome, food });
          const saved = data.food;
          if (data.vecchioNome && data.vecchioNome !== saved.nome) renameFoodLocal(data.vecchioNome, saved.nome);
          const i = state.foods.findIndex(f => norm(f.nome) === norm(data.vecchioNome || edit.nome));
          if (i >= 0) state.foods[i] = saved; else state.foods.push(saved);
          byName = indexFoods(state.foods);
          store.set('foods', state.foods);
          toast(`${saved.nome} aggiornato` + (data.rinominate ? ` (nome cambiato anche in ${data.rinominate} righe del foglio)` : ''));
          render();
          if (opts.back) opts.back(saved); else closeSheet();
          return;
        }
        const data = await api('addFood', { food });
        const saved = data.food;
        // uno script vecchio non conosce il passo: lo tengo almeno sul telefono e lo rimando
        if (food.passo && !saved.passo) { saved.passo = food.passo; queue({ type: 'passo', nome: saved.nome, passo: food.passo }); flush(); }
        state.foods.push(saved);
        byName = indexFoods(state.foods);
        store.set('foods', state.foods);
        toast(`${saved.nome} aggiunto agli alimenti`);
        render();
        if (btn.dataset.mode === 'log') openQty(saved, meal);
        else if (opts.back) opts.back(saved);
        else closeSheet();
      } catch (err) {
        toast(edit ? errText(err, 'Per modificare gli alimenti') : err.message);
        $$('[data-mode]', body).forEach(x => { x.disabled = false; });
        btn.textContent = label;
      }
    };
    $$('[data-mode]', body).forEach(btn => { btn.onclick = () => save(btn); });
  });
}

/**
 * Nuova ricetta (food = null) o modifica di una esistente: nome, porzioni, passo e ingredienti
 * (quantità della ricetta intera). I valori per porzione li calcola il foglio; qui c'è un'anteprima.
 */
function openRecipe(food, opts = {}) {
  if (food && !Array.isArray(food.ingredienti)) {
    toast('Per modificare le ricette serve la nuova versione dello script, poi Aggiorna catalogo');
    return;
  }
  const ingr = food ? food.ingredienti.map(x => ({ ...x })) : [];
  const defPorz = food ? food.porzioni || 1 : 1;
  openSheet(`
    <h2>${food ? 'Modifica ricetta' : 'Nuova ricetta'}</h2>
    <p class="muted small">Quantità della ricetta intera: i valori per porzione li calcola il foglio.${food ? ' Le voci già nel diario tengono i valori di prima finché non ne cambi la quantità.' : ''}</p>
    <label class="field">Nome<input id="rc-nome" value="${esc(food ? food.nome : opts.nome || '')}" autocomplete="off"></label>
    <div class="grid4">
      <label class="field">Porzioni<input id="rc-porz" type="number" inputmode="decimal" min="0" step="any" value="${defPorz}"></label>
      <label class="field">Passo − / + (porz.)<input id="rc-passo" type="number" inputmode="decimal" min="0" step="any" placeholder="predefinito" value="${food && food.passo > 0 ? food.passo : ''}"></label>
    </div>
    <div class="sec-label">Ingredienti</div>
    <div id="rc-list"></div>
    <input class="search" id="rc-q" type="search" placeholder="+ Aggiungi ingrediente: cerca un alimento" autocomplete="off">
    <div class="results" id="rc-res"></div>
    <div class="sec-label">Per porzione</div>
    <div class="preview" id="rc-prev"></div>
    <button class="btn" id="rc-save">${food ? 'Salva modifiche' : 'Crea ricetta'}</button>
  `, body => {
    const porz = () => numIn($('#rc-porz', body).value);
    const preview = () => {
      const t = { kcal: 0, p: 0, c: 0, l: 0 };
      ingr.forEach(x => {
        const f = byName.get(norm(x.alimento));
        if (!f || f.tipo === 'ricetta') return; // come nel foglio: un ingrediente mancante vale 0
        const m = compute(f, x.quantita);
        t.kcal += m.kcal; t.p += m.p; t.c += m.c; t.l += m.l;
      });
      const n = porz() || 1;
      $('#rc-prev', body).innerHTML = previewHtml({ kcal: t.kcal / n, p: t.p / n, c: t.c / n, l: t.l / n });
    };
    const drawList = () => {
      $('#rc-list', body).innerHTML = ingr.map((x, i) => {
        const f = byName.get(norm(x.alimento));
        const ok = f && f.tipo !== 'ricetta';
        return `<div class="entry rc-ing" data-i="${i}">
          <div class="nm"><div>${esc(x.alimento)}</div>${ok ? '' : '<div class="q st-over">mancante negli Alimenti</div>'}</div>
          <input class="rc-qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(x.quantita || '')}" aria-label="Quantità di ${esc(x.alimento)}">
          <span class="rc-u">${esc(ok ? f.unita : '')}</span>
          <button class="qb del" aria-label="Togli ${esc(x.alimento)}">×</button></div>`;
      }).join('') || '<p class="muted small">Nessun ingrediente: cercali qui sotto.</p>';
      $$('.rc-ing', body).forEach(row => {
        const i = Number(row.dataset.i);
        const inp = $('.rc-qty', row);
        inp.oninput = () => { ingr[i].quantita = numIn(inp.value); preview(); };
        inp.addEventListener('focus', () => setTimeout(() => inp.select(), 0));
        $('.del', row).onclick = () => { ingr.splice(i, 1); drawList(); };
      });
      preview();
    };
    const q = $('#rc-q', body);
    const drawRes = () => {
      const nq = norm(q.value);
      const words = nq.split(/\s+/);
      const list = !nq ? [] : state.foods
        .filter(f => f.tipo !== 'ricetta' && matchesAll(f.nome, words))
        .sort((a, b) => (norm(a.nome).startsWith(nq) ? 0 : 1) - (norm(b.nome).startsWith(nq) ? 0 : 1) || a.nome.localeCompare(b.nome))
        .slice(0, 8);
      $('#rc-res', body).innerHTML = list.map(f => `<button class="res" data-n="${esc(f.nome)}">
        <div class="nm"><div>${esc(f.nome)}</div><div class="meta">${fmt(f.kcal)} kcal per ${fmtQ(f.qta)} ${esc(f.unita)}</div></div>
        <span class="meta">+</span></button>`).join('');
      $$('#rc-res .res', body).forEach(b => {
        b.onclick = () => {
          const f = byName.get(norm(b.dataset.n));
          const have = ingr.find(x => norm(x.alimento) === norm(f.nome));
          if (have) { toast(`${f.nome} è già tra gli ingredienti`); return; }
          ingr.push({ alimento: f.nome, quantita: f.qta >= 50 ? 100 : f.qta });
          q.value = '';
          drawRes();
          drawList();
        };
      });
    };
    q.oninput = drawRes;
    $('#rc-porz', body).oninput = preview;
    $('#rc-save', body).onclick = async () => {
      const btn = $('#rc-save', body);
      const nome = $('#rc-nome', body).value.trim();
      const items = ingr.filter(x => x.quantita > 0).map(x => ({ alimento: x.alimento, quantita: rq(x.quantita) }));
      if (!nome) { toast('Manca il nome'); return; }
      const dup = byName.get(norm(nome));
      if (dup && !(food && norm(dup.nome) === norm(food.nome))) { toast('Esiste già un alimento o una ricetta con questo nome'); return; }
      if (!(porz() > 0)) { toast('Le porzioni devono essere più di 0'); return; }
      if (!items.length) { toast('Aggiungi almeno un ingrediente con una quantità'); return; }
      if (!configured()) { toast('Collega prima il foglio nelle Impostazioni'); return; }
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Salvataggio…';
      try {
        const passo = numIn($('#rc-passo', body).value);
        const data = await api('saveRecipe', {
          nome: food ? food.nome : '',
          ricetta: { nome, porzioni: porz(), passo: passo > 0 ? rq(passo) : null, ingredienti: items },
        });
        const saved = data.food;
        if (data.vecchioNome && data.vecchioNome !== saved.nome) renameFoodLocal(data.vecchioNome, saved.nome);
        const i = food ? state.foods.findIndex(f => norm(f.nome) === norm(data.vecchioNome || food.nome)) : -1;
        if (i >= 0) state.foods[i] = saved; else state.foods.push(saved);
        byName = indexFoods(state.foods);
        store.set('foods', state.foods);
        toast(`${saved.nome} ${food ? 'aggiornata' : 'creata'}: ${fmt(saved.kcal)} kcal a porzione` + (data.rinominate ? ` (nome cambiato anche in ${data.rinominate} righe del foglio)` : ''));
        render();
        if (opts.back) opts.back(saved); else closeSheet();
      } catch (err) {
        toast(errText(err, 'Per modificare le ricette'));
        btn.disabled = false;
        btn.textContent = label;
      }
    };
    drawList();
  });
}

/* ------------------------------------------------------------------ */
/* Ricettario: elenco di alimenti e ricette                            */
/* ------------------------------------------------------------------ */

let bookCat = '';

function renderBook() {
  const box = $('#bookList');
  if (!box) return;
  const cats = [...new Set(state.foods.filter(f => f.tipo !== 'ricetta').map(f => f.categoria).filter(Boolean))].sort();
  const all = [['', 'Tutti'], ['__ricette', 'Ricette'], ...cats.map(c => [c, c])];
  if (!all.some(([k]) => k === bookCat)) bookCat = '';
  $('#bookCats').innerHTML = all.map(([k, l]) => `<button class="chip${k === bookCat ? ' on' : ''}" data-c="${esc(k)}">${esc(l)}</button>`).join('');
  $$('#bookCats .chip').forEach(c => { c.onclick = () => { bookCat = c.dataset.c; renderBook(); }; });
  const words = norm($('#bookQ').value).split(/\s+/).filter(Boolean);
  const list = state.foods
    .filter(f => (bookCat === '' || (bookCat === '__ricette' ? f.tipo === 'ricetta' : f.tipo !== 'ricetta' && f.categoria === bookCat))
      && matchesAll(f.nome, words))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'it'));
  if (!state.foods.length) { box.innerHTML = '<p class="muted small">Il catalogo è vuoto: collega il foglio nelle Impostazioni.</p>'; return; }
  box.innerHTML = `<p class="muted small book-count">${list.length} ${list.length === 1 ? 'voce' : 'voci'}</p>` + list.map(f => `<button class="li book-item" data-n="${esc(f.nome)}">
      <div class="nm"><div>${esc(f.nome)} ${f.tipo === 'ricetta' ? '<span class="badge">ricetta</span>' : ''}</div>
      <div class="meta">${f.tipo === 'ricetta'
        ? `${fmt(f.kcal)} kcal a porzione · ${(f.ingredienti || []).length} ingredienti · ${fmtQ(f.porzioni || 1)} porz.`
        : `${fmt(f.kcal)} kcal per ${fmtQ(f.qta)} ${esc(f.unita)}${f.categoria ? ' · ' + esc(f.categoria) : ''}`}</div></div>
      <span class="meta">›</span></button>`).join('');
  $$('.book-item', box).forEach(b => { b.onclick = () => openBookItem(byName.get(norm(b.dataset.n))); });
}

/** Dove è usato un alimento o una ricetta (per avvisare prima di eliminarlo). */
function usageOf(food) {
  const k = norm(food.nome);
  return {
    ricette: food.tipo === 'ricetta' ? [] : state.foods
      .filter(f => f.tipo === 'ricetta' && (f.ingredienti || []).some(x => norm(x.alimento) === k)).map(f => f.nome),
    preferiti: state.preferiti.filter(p => norm(p.alimento) === k).length,
    template: state.template.filter(t => norm(t.alimento) === k).length,
  };
}

/** Scheda di un alimento o di una ricetta nel Ricettario: valori, ingredienti, Modifica, Elimina. */
function openBookItem(food) {
  if (!food) return;
  const rec = food.tipo === 'ricetta';
  const back = saved => openBookItem(saved);
  const u = usageOf(food);
  const used = [
    u.ricette.length ? `nelle ricette ${u.ricette.map(esc).join(', ')}` : '',
    u.preferiti ? 'negli abituali' : '',
    u.template ? 'nel template di inizio giorno' : '',
  ].filter(Boolean);
  const ingr = (food.ingredienti || []).map(x => {
    const f = byName.get(norm(x.alimento));
    const ok = f && f.tipo !== 'ricetta';
    return `<div class="li"><span>${esc(x.alimento)}${ok ? '' : ' <span class="st-over small">mancante negli Alimenti</span>'}</span><span>${fmtQ(x.quantita)} ${ok ? esc(f.unita) : ''}</span></div>`;
  }).join('');
  openSheet(`
    <h2>${esc(food.nome)} ${rec ? '<span class="badge">ricetta</span>' : ''}</h2>
    <p class="muted small">${rec
      ? `Valori a porzione · la ricetta fa ${fmtQ(food.porzioni || 1)} ${(food.porzioni || 1) === 1 ? 'porzione' : 'porzioni'}`
      : `Valori per ${fmtQ(food.qta)} ${esc(food.unita)}${food.categoria ? ' · ' + esc(food.categoria) : ''}`}
      · passo − / + ${fmtQ(stepOf(food))} ${esc(food.unita)}${food.passo > 0 ? '' : ' (predefinito)'}</p>
    <div class="preview">${previewHtml(food)}</div>
    ${rec ? `<div class="sec-label">Ingredienti (ricetta intera)</div><div class="list book-ingr">${ingr || '<p class="muted small">Nessun ingrediente.</p>'}</div>` : ''}
    ${used.length ? `<p class="muted small">Usato ${used.join(', ')}.</p>` : ''}
    <div id="bookBtns">
      <button class="btn" id="bkEdit">Modifica</button>
      <div style="height:8px"></div>
      <button class="btn danger" id="bkDel">Elimina</button>
    </div>
    <div id="bookConfirm" hidden>
      <p class="confirm-text"><b>Eliminare ${esc(food.nome)}?</b><br>${rec
        ? 'Spariscono la ricetta e i suoi ingredienti dal foglio.'
        : u.ricette.length ? `È un ingrediente di ${u.ricette.map(esc).join(', ')}: nelle ricette resterà segnato come mancante e non conterà più nei valori.` : 'Sparisce dalla scheda Alimenti.'}
        ${u.preferiti || u.template ? ' Viene tolto anche dagli abituali e dal template.' : ''} Le voci già nel diario restano.</p>
      <div class="row-btns">
        <button class="btn ghost" id="bkNo">Annulla</button>
        <button class="btn danger" id="bkYes">Sì, elimina</button>
      </div>
    </div>
  `, body => {
    $('#bkEdit', body).onclick = () => (rec ? openRecipe(food, { back }) : openNewFood({ ...food }, null, { edit: food, back }));
    $('#bkDel', body).onclick = () => { $('#bookBtns', body).hidden = true; $('#bookConfirm', body).hidden = false; };
    $('#bkNo', body).onclick = () => { $('#bookBtns', body).hidden = false; $('#bookConfirm', body).hidden = true; };
    $('#bkYes', body).onclick = async () => {
      const btn = $('#bkYes', body);
      if (!configured()) { toast('Collega prima il foglio nelle Impostazioni'); return; }
      btn.disabled = true;
      btn.textContent = 'Elimino…';
      try {
        await api('deleteFood', { nome: food.nome });
        removeFoodLocal(food.nome);
        toast(`${food.nome} eliminat${rec ? 'a' : 'o'}`);
        closeSheet();
        render();
      } catch (err) {
        toast(errText(err, 'Per eliminare'));
        btn.disabled = false;
        btn.textContent = 'Sì, elimina';
      }
    };
  });
}

/** Dopo un'eliminazione: toglie l'alimento dal catalogo, dagli abituali, dal template e dai recenti del telefono. */
function removeFoodLocal(nome) {
  const k = norm(nome);
  state.foods = state.foods.filter(f => norm(f.nome) !== k);
  byName = indexFoods(state.foods);
  state.preferiti = state.preferiti.filter(p => norm(p.alimento) !== k);
  state.template = state.template.filter(t => norm(t.alimento) !== k);
  state.recent = state.recent.filter(n => norm(n) !== k);
  state.outbox = state.outbox.filter(o => !(o.type === 'passo' && norm(o.nome) === k));
  store.set('foods', state.foods);
  store.set('preferiti', state.preferiti);
  store.set('template', state.template);
  store.set('recent', state.recent);
  saveOutbox();
}

/** Dopo una rinomina: aggiorna il nome in tutto ciò che il telefono tiene in memoria. */
function renameFoodLocal(old, nuovo) {
  const same = n => norm(n) === norm(old);
  for (const d of Object.keys(state.days)) for (const e of state.days[d]) if (same(e.alimento)) e.alimento = nuovo;
  for (const o of state.outbox) {
    if (o.type === 'add' && same(o.entry.alimento)) o.entry.alimento = nuovo;
    if (o.type === 'passo' && same(o.nome)) o.nome = nuovo;
    if (o.type === 'template') o.items.forEach(t => { if (same(t.alimento)) t.alimento = nuovo; });
  }
  state.template.forEach(t => { if (same(t.alimento)) t.alimento = nuovo; });
  state.preferiti.forEach(p => { if (same(p.alimento)) p.alimento = nuovo; });
  Object.values(state.usati).forEach(list => list.forEach(u => { if (same(u.alimento)) u.alimento = nuovo; }));
  state.recent = state.recent.map(n => (same(n) ? nuovo : n));
  store.set('days', state.days);
  store.set('template', state.template);
  store.set('preferiti', state.preferiti);
  store.set('recent', state.recent);
  store.set('usati', state.usati);
  saveOutbox();
}

/* Scanner codici a barre + Open Food Facts */
/**
 * Scanner del codice a barre. Senza opzioni apre il prodotto trovato (o il modulo Nuovo alimento);
 * con opts.onFound passa i valori di Open Food Facts a chi l'ha aperto, opts.back torna indietro.
 */
function openScanner(meal, opts = {}) {
  const supported = 'BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia;
  openSheet(`
    <div class="sheet-head"><h2>Codice a barre</h2>${opts.back ? '<button class="edit-food" id="scanBack">← Torna al modulo</button>' : ''}</div>
    ${supported ? '<div class="scanner"><video id="vid" playsinline muted></video><div class="frame"></div></div>' : '<p class="muted small">La fotocamera per i codici a barre non è disponibile su questo browser: inserisci il codice a mano.</p>'}
    <div class="row-btns">
      <input class="search" id="ean" inputmode="numeric" placeholder="Codice EAN" autocomplete="off">
      <button class="step" id="go" aria-label="Cerca">→</button>
    </div>
    <p class="muted small" id="scanMsg">Valori nutrizionali da Open Food Facts.</p>
  `, body => {
    let stream = null;
    let stopped = false; // lettura in pausa (sto cercando un codice)
    let closed = false;  // foglio chiuso o sostituito
    let tick = null;
    let timer = null;
    const schedule = ms => { clearTimeout(timer); timer = setTimeout(tick, ms); };
    const lookup = async code => {
      stopped = true;
      $('#scanMsg', body).textContent = `Cerco ${code}…`;
      try {
        const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,product_name_it,brands,nutriments`);
        const data = await res.json();
        if (data.status !== 1 || !data.product) throw new Error('Prodotto non trovato su Open Food Facts');
        const p = data.product, n = p.nutriments || {};
        const name = [p.product_name_it || p.product_name, p.brands && p.brands.split(',')[0]].filter(Boolean).join(' ').trim();
        const vals = {
          nome: name || `Prodotto ${code}`, qta: 100, unita: 'g',
          kcal: r1(n['energy-kcal_100g'] ?? (n.energy_100g ? n.energy_100g / 4.184 : 0)),
          p: r1(n.proteins_100g), c: r1(n.carbohydrates_100g), l: r1(n.fat_100g), sat: r1(n['saturated-fat_100g']),
          source: `Da Open Food Facts (${code}), valori per 100 g: controllali con l'etichetta.`,
        };
        if (opts.onFound) { opts.onFound(vals); return; }
        const existing = byName.get(norm(name));
        if (existing && meal) { openQty(existing, meal); return; }
        if (existing) { toast(`${existing.nome} è già nel Ricettario`); closeSheet(); return; }
        openNewFood(vals, meal);
      } catch (err) {
        if (closed) return;
        $('#scanMsg', body).textContent = err instanceof TypeError ? 'Rete assente: riprova' : err.message;
        // la fotocamera riprende a cercare codici
        stopped = false;
        if (tick) schedule(1000);
      }
    };
    $('#go', body).onclick = () => { const c = $('#ean', body).value.trim(); if (c) lookup(c); };
    if (opts.back) $('#scanBack', body).onclick = () => opts.back();
    $('#ean', body).onkeydown = e => { if (e.key === 'Enter') $('#go', body).click(); };
    if (supported) {
      (async () => {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          // foglio chiuso mentre si attendeva il permesso: spengo subito la fotocamera
          if (closed) { s.getTracks().forEach(t => t.stop()); return; }
          stream = s;
          const vid = $('#vid', body);
          vid.srcObject = stream;
          await vid.play();
          const det = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
          tick = async () => {
            if (stopped || closed || !stream) return;
            try {
              const codes = await det.detect(vid);
              if (codes.length) { if (navigator.vibrate) navigator.vibrate(60); lookup(codes[0].rawValue); return; }
            } catch { /* frame non pronto */ }
            schedule(250);
          };
          tick();
        } catch {
          if (!closed) $('#scanMsg', body).textContent = 'Permesso fotocamera negato: inserisci il codice a mano.';
        }
      })();
    }
    return () => { closed = true; stopped = true; clearTimeout(timer); if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; };
  });
}

/* ------------------------------------------------------------------ */
/* Eventi                                                              */
/* ------------------------------------------------------------------ */

function setDate(d) {
  state.date = d;
  render();
  loadDay(d);
}

function bind() {
  setupLongPressDrag(drag, {
    box: $('#meals'), rowSel: '.entry', noStart: '.qctl', groupSel: '.meal', emptySel: '.meal-empty',
    dropClass: 'drop-target', onDrop: endDrag,
  });
  setupLongPressDrag(tdrag, {
    box: $('#tplList'), rowSel: '.entry.tpl', noStart: 'button', groupSel: '.tpl-group', emptySel: '.tpl-empty',
    onDrop: endTplDrag,
  });
  setupSheetDrag();
  $('#prevDay').onclick = () => setDate(addDays(state.date, -1));
  $('#nextDay').onclick = () => setDate(addDays(state.date, 1));
  $('#dateLabel').onclick = () => setDate(todayStr());
  $('#fab').onclick = () => openAdd();
  $('#backdrop').onclick = () => closeSheet();
  window.addEventListener('popstate', () => closeSheet(true));
  $$('.tabbar button').forEach(b => { b.onclick = () => switchView(b.dataset.view); });
  $('#bookQ').oninput = () => renderBook();
  $('#bookNewFood').onclick = () => openNewFood({ nome: $('#bookQ').value.trim() }, null, { back: saved => openBookItem(saved) });
  $('#bookNewRecipe').onclick = () => openRecipe(null, { nome: $('#bookQ').value.trim(), back: saved => openBookItem(saved) });
  $$('#histRange button').forEach(b => {
    b.onclick = () => {
      state.histDays = Number(b.dataset.days);
      $$('#histRange button').forEach(x => x.classList.toggle('on', x === b));
      renderHistory();
    };
  });

  $('#cfgSave').onclick = async () => {
    state.cfg = { url: $('#cfgUrl').value.trim(), token: $('#cfgToken').value.trim() };
    store.set('cfg', state.cfg);
    $('#cfgStatus').textContent = 'Provo il collegamento…';
    try {
      const data = await api('ping');
      $('#cfgStatus').textContent = `Collegato a "${data.sheet}".`;
      await loadCatalog(true);
      await loadDay(state.date);
      flush();
      renderSettings();
    } catch (err) {
      $('#cfgStatus').textContent = 'Errore: ' + err.message;
    }
  };
  $('#cfgRefresh').onclick = async () => { await loadCatalog(true); renderSettings(); };
  $('#goalsSave').onclick = async () => {
    const raw = {};
    ['kcal', 'p', 'c', 'l'].forEach(k => {
      raw[k] = { min: $(`#g-${k}-min`).value, max: $(`#g-${k}-max`).value };
    });
    const g = normGoals(raw);
    const bad = Object.entries(g).find(([, x]) => x.min !== null && x.max !== null && x.min > x.max);
    if (bad) { toast('Il minimo non può superare il massimo'); return; }
    state.obiettivi = g;
    store.set('obiettivi', g);
    try {
      if (configured()) await api('setGoals', { obiettivi: g });
      toast('Obiettivi salvati');
    } catch (err) { toast('Salvati sul telefono, non nel foglio: ' + err.message); }
  };
  $('#syncNow').onclick = () => { flush(); loadDay(state.date); };
  $('#tplAdd').onclick = () => openAdd(defaultMeal(), '', addToTemplate);
  $('#tplFromDay').onclick = () => templateFromDay(state.date);
  $('#tplPasti').onclick = () => openPasti();

  window.addEventListener('online', () => { updateSyncDot(); flush(); });
  window.addEventListener('offline', updateSyncDot);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // tornando sull'app un altro giorno, riparto da oggi
    if (store.get('lastSeenDay', todayStr()) !== todayStr() && $('#sheet').hidden) state.date = todayStr();
    store.set('lastSeenDay', todayStr());
    render();
    flush();
    loadDay(state.date);
  });
}

/* Tastiera: su Chrome Android la lascio sovrapporre all'app (API VirtualKeyboard)
   invece di far ridimensionare la finestra, che causava un lampo e uno scatto.
   Lo spazio occupato arriva in CSS come env(keyboard-inset-height). */
function setupKeyboard() {
  const vk = navigator.virtualKeyboard;
  if (!vk) return;
  try { vk.overlaysContent = true; } catch { return; }
  document.documentElement.classList.add('vk');
  const sync = () => {
    const h = vk.boundingRect ? vk.boundingRect.height : 0;
    document.documentElement.style.setProperty('--kb', h + 'px');
  };
  vk.addEventListener('geometrychange', sync);
  sync();
  // i campi nelle Impostazioni stanno nel contenuto che scorre: li porto in vista
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (!el.matches || !el.matches('input, select, textarea') || el.closest('.sheet')) return;
    setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
  });
}

async function init() {
  store.set('lastSeenDay', todayStr());
  setupKeyboard();
  bind();
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then(reg => reg.update())
      .catch(() => {});
    // quando arriva una versione nuova la carico subito, se non sto inserendo qualcosa
    // (solo se c'era già una versione: alla prima installazione non serve ricaricare)
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded || !$('#sheet').hidden) return;
      reloaded = true;
      location.reload();
    });
  }
  if (!configured()) {
    switchView('settings');
    return;
  }
  const at = store.get('catalogAt', 0);
  if (!state.foods.length || Date.now() - at > 6 * 3600 * 1000) loadCatalog();
  loadDay(state.date);
  flush();
}

init();
