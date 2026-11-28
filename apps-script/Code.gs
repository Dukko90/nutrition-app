/**
 * Nutrition Panel - backend Apps Script.
 *
 * Va incollato nell'editor Apps Script del foglio "Nutrition Panel 2.0"
 * (Estensioni > Apps Script) e pubblicato come applicazione web.
 * Tutte le richieste devono contenere il token salvato nelle proprietà
 * dello script (vedi setup()).
 */

const SH = {
  DIARIO: 'Diario',
  ALIMENTI: 'Alimenti',
  RICETTE: 'Ricette',
  IMPOSTAZIONI: 'Impostazioni',
};
const DIARIO_COLS = 14; // A:N (N = ordine nel pasto)
const TPL_COL = 10;     // Impostazioni J:L = template di inizio giorno (pasto, alimento, quantità), dalla riga 4
const TZ = 'Europe/Rome';

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

/** Genera il token di accesso (esegui una volta dall'editor). */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('TOKEN', token);
  }
  Logger.log('TOKEN: ' + token);
  return token;
}

/** Rigenera il token (invalida quello vecchio sul telefono). */
function resetToken() {
  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
  return setup();
}

/** Prova rapida dall'editor: deve stampare il numero di alimenti e ricette. */
function test() {
  const b = bootstrap_();
  Logger.log('Alimenti: %s, ricette: %s, pasti: %s', b.foods.filter(f => f.tipo === 'alimento').length,
    b.foods.filter(f => f.tipo === 'ricetta').length, b.pasti.join(', '));
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

function doGet(e) {
  return handle_((e && e.parameter) || {});
}

function doPost(e) {
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'JSON non valido' });
  }
  return handle_(body);
}

function handle_(req) {
  try {
    checkToken_(req.token);
    switch (req.action) {
      case 'ping':
        return json_({ ok: true, sheet: ss_().getName(), now: fmtDate_(new Date()) });
      case 'bootstrap':
        return json_(Object.assign({ ok: true }, bootstrap_()));
      case 'day':
        return json_({ ok: true, date: req.date, entries: day_(req.date) });
      case 'history':
        return json_({ ok: true, days: history_(Number(req.days) || 14, req.end) });
      case 'add':
        return json_({ ok: true, entries: withLock_(() => add_(req.entries || [])) });
      case 'update':
        return json_({ ok: true, entry: withLock_(() => update_(req)) });
      case 'reorder':
        return json_({ ok: true, updated: withLock_(() => reorder_(req.items || [])) });
      case 'delete':
        return json_({ ok: true, deleted: withLock_(() => delete_(req.id)) });
      case 'addFood':
        return json_({ ok: true, food: withLock_(() => addFood_(req.food || {})) });
      case 'setGoals':
        return json_({ ok: true, obiettivi: withLock_(() => setGoals_(req.obiettivi || {})) });
      case 'setTemplate':
        return json_({ ok: true, template: withLock_(() => setTemplate_(req.items || [])) });
      default:
        throw new Error('Azione sconosciuta: ' + req.action);
    }
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  const s = ss_().getSheetByName(name);
  if (!s) throw new Error('Scheda mancante: ' + name);
  return s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function checkToken_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!expected) throw new Error('Token non configurato: esegui setup() nell\'editor Apps Script');
  if (!token || String(token) !== expected) throw new Error('Token non valido');
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function num_(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return isFinite(n) ? n : 0;
}

function round2_(n) {
  return Math.round(n * 100) / 100;
}

function key_(name) {
  return String(name || '').trim().toLowerCase();
}

function fmtDate_(d) {
  return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

function parseDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw new Error('Data non valida: ' + s);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function cellDate_(v) {
  if (v instanceof Date) return fmtDate_(v);
  if (typeof v === 'string') {
    const it = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
    if (it) return it[3] + '-' + ('0' + it[2]).slice(-2) + '-' + ('0' + it[1]).slice(-2);
    return v.trim();
  }
  return '';
}

function cellTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'HH:mm');
  return String(v || '');
}

/* ------------------------------------------------------------------ */
/* Catalogo                                                            */
/* ------------------------------------------------------------------ */

function catalog_() {
  const foods = [];
  const a = sheet_(SH.ALIMENTI);
  const aLast = a.getLastRow();
  if (aLast > 1) {
    a.getRange(2, 1, aLast - 1, 10).getValues().forEach(r => {
      const nome = String(r[0] || '').trim();
      if (!nome) return;
      foods.push({
        nome: nome, qta: num_(r[1]) || 100, unita: String(r[2] || 'g').trim(),
        kcal: num_(r[3]), p: num_(r[4]), c: num_(r[5]), l: num_(r[6]), ins: num_(r[7]), sat: num_(r[8]),
        categoria: String(r[9] || '').trim(), tipo: 'alimento',
      });
    });
  }
  const rc = sheet_(SH.RICETTE);
  const rLast = rc.getLastRow();
  if (rLast > 1) {
    rc.getRange(2, 1, rLast - 1, 9).getValues().forEach(r => {
      const nome = String(r[0] || '').trim();
      if (!nome) return;
      foods.push({
        nome: nome, qta: 1, unita: 'porz', porzioni: num_(r[1]) || 1,
        kcal: num_(r[2]), p: num_(r[3]), c: num_(r[4]), l: num_(r[5]), ins: num_(r[6]), sat: num_(r[7]),
        categoria: 'Ricette', tipo: 'ricetta',
      });
    });
  }
  const byName = {};
  foods.forEach(f => { byName[key_(f.nome)] = f; });
  return { foods: foods, byName: byName };
}

function compute_(food, qty) {
  const f = num_(qty) / (food.qta || 1);
  return {
    kcal: round2_(food.kcal * f), p: round2_(food.p * f), c: round2_(food.c * f),
    l: round2_(food.l * f), ins: round2_(food.ins * f), sat: round2_(food.sat * f),
  };
}

function bootstrap_() {
  const cat = catalog_();
  const imp = sheet_(SH.IMPOSTAZIONI);
  // obiettivi: colonna C = minimo, D = massimo (vuoto = nessun limite)
  const lim = v => (v === '' || v === null ? null : num_(v));
  const goals = imp.getRange('C3:D6').getValues().map(r => ({ min: lim(r[0]), max: lim(r[1]) }));
  const pasti = imp.getRange('B9:B14').getValues().map(r => String(r[0] || '').trim()).filter(Boolean);
  const pLast = imp.getLastRow();
  const preferiti = pLast >= 4
    ? imp.getRange(4, 6, pLast - 3, 3).getValues()
      .filter(r => r[0] && r[1])
      .map(r => ({ pasto: String(r[0]).trim(), alimento: String(r[1]).trim(), quantita: num_(r[2]) || null }))
    : [];
  return {
    foods: cat.foods,
    pasti: pasti,
    preferiti: preferiti,
    obiettivi: { kcal: goals[0], p: goals[1], c: goals[2], l: goals[3] },
    template: template_(imp),
  };
}

/* ------------------------------------------------------------------ */
/* Template di inizio giorno (Impostazioni J:L)                        */
/* ------------------------------------------------------------------ */

function template_(imp) {
  const last = imp.getLastRow();
  if (imp.getMaxColumns() < TPL_COL + 2 || last < 4) return [];
  return imp.getRange(4, TPL_COL, last - 3, 3).getValues()
    .filter(r => String(r[0]).trim() && String(r[1]).trim())
    .map(r => ({ pasto: String(r[0]).trim(), alimento: String(r[1]).trim(), quantita: num_(r[2]) || null }));
}

/** Sostituisce il template con l'elenco ricevuto dall'app (nell'ordine dato). */
function setTemplate_(items) {
  const imp = sheet_(SH.IMPOSTAZIONI);
  const rows = items
    .filter(it => it && String(it.pasto || '').trim() && String(it.alimento || '').trim())
    .map(it => [String(it.pasto).trim(), String(it.alimento).trim(), num_(it.quantita) > 0 ? num_(it.quantita) : '']);
  if (imp.getMaxColumns() < TPL_COL + 2) {
    imp.insertColumnsAfter(imp.getMaxColumns(), TPL_COL + 2 - imp.getMaxColumns());
  }
  if (!String(imp.getRange(3, TPL_COL).getValue()).trim()) {
    // intestazioni, nello stile della sezione Preferiti
    imp.getRange(2, TPL_COL).setValue('Template di inizio giorno');
    imp.getRange(3, TPL_COL, 1, 3).setValues([['Pasto', 'Alimento', 'Quantità']]);
  }
  const old = Math.max(imp.getLastRow() - 3, 0);
  if (3 + rows.length >= imp.getMaxRows()) imp.insertRowsAfter(imp.getMaxRows(), 3 + rows.length - imp.getMaxRows() + 10);
  if (old) imp.getRange(4, TPL_COL, old, 3).clearContent();
  if (rows.length) imp.getRange(4, TPL_COL, rows.length, 3).setValues(rows);
  return template_(imp);
}

/* ------------------------------------------------------------------ */
/* Diario                                                              */
/* ------------------------------------------------------------------ */

function diarioRows_() {
  const s = sheet_(SH.DIARIO);
  const last = s.getLastRow();
  if (last < 2) return { sheet: s, rows: [] };
  return { sheet: s, rows: s.getRange(2, 1, last - 1, DIARIO_COLS).getValues() };
}

function rowToEntry_(r) {
  return {
    date: cellDate_(r[0]), ora: cellTime_(r[1]), pasto: String(r[2] || ''), alimento: String(r[3] || ''),
    quantita: num_(r[4]), unita: String(r[5] || ''),
    kcal: num_(r[6]), p: num_(r[7]), c: num_(r[8]), l: num_(r[9]), ins: num_(r[10]), sat: num_(r[11]),
    id: String(r[12] || ''),
    ordine: r[13] === '' || r[13] === null || r[13] === undefined ? null : num_(r[13]),
  };
}

function day_(date) {
  parseDate_(date);
  return diarioRows_().rows.filter(r => r[3] && cellDate_(r[0]) === date).map(rowToEntry_);
}

function history_(days, end) {
  days = Math.max(1, Math.min(days, 366));
  const endDate = end ? parseDate_(end) : parseDate_(fmtDate_(new Date()));
  const out = {};
  const order = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - i);
    const k = fmtDate_(d);
    order.push(k);
    out[k] = { date: k, kcal: 0, p: 0, c: 0, l: 0, n: 0 };
  }
  diarioRows_().rows.forEach(r => {
    const k = cellDate_(r[0]);
    const t = out[k];
    if (!t || !r[3]) return;
    t.kcal += num_(r[6]); t.p += num_(r[7]); t.c += num_(r[8]); t.l += num_(r[9]); t.n += 1;
  });
  return order.map(k => {
    const t = out[k];
    return { date: k, kcal: round2_(t.kcal), p: round2_(t.p), c: round2_(t.c), l: round2_(t.l), n: t.n };
  });
}

function add_(entries) {
  if (!entries.length) return [];
  const cat = catalog_();
  const d = diarioRows_();
  const existing = {};
  d.rows.forEach(r => { if (r[12]) existing[String(r[12])] = true; });
  const rows = [];
  const result = [];
  entries.forEach(e => {
    const id = String(e.id || Utilities.getUuid());
    const food = cat.byName[key_(e.alimento)];
    let m;
    if (food) {
      m = compute_(food, e.quantita);
    } else if (e.kcal !== undefined) {
      m = { kcal: num_(e.kcal), p: num_(e.p), c: num_(e.c), l: num_(e.l), ins: num_(e.ins), sat: num_(e.sat) };
    } else {
      throw new Error('Alimento non trovato: ' + e.alimento);
    }
    const entry = {
      date: e.date, ora: e.ora || '', pasto: e.pasto || '', alimento: food ? food.nome : String(e.alimento),
      quantita: num_(e.quantita), unita: food ? food.unita : (e.unita || ''), id: id,
      kcal: m.kcal, p: m.p, c: m.c, l: m.l, ins: m.ins, sat: m.sat,
      ordine: e.ordine === undefined || e.ordine === null || e.ordine === '' ? null : num_(e.ordine),
    };
    result.push(entry);
    if (existing[id]) return; // già salvato (ritentativo dalla coda offline)
    existing[id] = true;
    rows.push([parseDate_(entry.date), entry.ora, entry.pasto, entry.alimento, entry.quantita, entry.unita,
      entry.kcal, entry.p, entry.c, entry.l, entry.ins, entry.sat, id, entry.ordine === null ? '' : entry.ordine]);
  });
  if (rows.length) {
    const start = d.sheet.getLastRow() + 1;
    ensureRows_(d.sheet, start + rows.length - 1);
    d.sheet.getRange(start, 1, rows.length, DIARIO_COLS).setValues(rows);
  }
  return result;
}

/** Aggiunge righe prima dell'ultima, così bande e filtro si allargano da soli. */
function ensureRows_(sheet, lastNeeded) {
  const max = sheet.getMaxRows();
  if (lastNeeded < max) return;
  sheet.insertRowsAfter(max - 1, lastNeeded - max + 100);
}

function findRow_(d, id) {
  if (!id) throw new Error('ID mancante');
  for (let i = 0; i < d.rows.length; i++) {
    if (String(d.rows[i][12]) === String(id)) return i + 2;
  }
  return -1;
}

function update_(req) {
  const d = diarioRows_();
  const rowNum = findRow_(d, req.id);
  if (rowNum < 0) throw new Error('Voce non trovata');
  const r = d.rows[rowNum - 2];
  if (req.pasto) r[2] = req.pasto;
  if (req.quantita !== undefined) {
    const food = catalog_().byName[key_(r[3])];
    const newQ = num_(req.quantita);
    let m;
    if (food) {
      m = compute_(food, newQ);
    } else {
      const oldQ = num_(r[4]) || 1;
      const f = newQ / oldQ;
      m = { kcal: round2_(num_(r[6]) * f), p: round2_(num_(r[7]) * f), c: round2_(num_(r[8]) * f),
        l: round2_(num_(r[9]) * f), ins: round2_(num_(r[10]) * f), sat: round2_(num_(r[11]) * f) };
    }
    r[4] = newQ; r[6] = m.kcal; r[7] = m.p; r[8] = m.c; r[9] = m.l; r[10] = m.ins; r[11] = m.sat;
  }
  d.sheet.getRange(rowNum, 3, 1, 10).setValues([r.slice(2, 12)]);
  if (req.ordine !== undefined) {
    r[13] = req.ordine === null || req.ordine === '' ? '' : num_(req.ordine);
    d.sheet.getRange(rowNum, 14).setValue(r[13]);
  }
  return rowToEntry_(r);
}

/** Salva l'ordine delle voci: items = [{ id, ordine }]. Restituisce quante ne ha trovate. */
function reorder_(items) {
  if (!items.length) return 0;
  const d = diarioRows_();
  if (!d.rows.length) return 0;
  const want = {};
  items.forEach(it => { if (it && it.id) want[String(it.id)] = num_(it.ordine); });
  let n = 0;
  const col = d.rows.map(r => {
    const id = String(r[12] || '');
    if (id && Object.prototype.hasOwnProperty.call(want, id)) { n++; return [want[id]]; }
    return [r[13] === undefined ? '' : r[13]];
  });
  if (n) d.sheet.getRange(2, 14, col.length, 1).setValues(col);
  return n;
}

function delete_(id) {
  const d = diarioRows_();
  const rowNum = findRow_(d, id);
  if (rowNum < 0) return false; // già eliminata
  d.sheet.deleteRow(rowNum);
  return true;
}

/* ------------------------------------------------------------------ */
/* Alimenti e obiettivi                                                */
/* ------------------------------------------------------------------ */

function addFood_(f) {
  const nome = String(f.nome || '').trim();
  if (!nome) throw new Error('Nome mancante');
  const cat = catalog_();
  if (cat.byName[key_(nome)]) throw new Error('Esiste già un alimento chiamato "' + nome + '"');
  const qta = num_(f.qta) || 100;
  const l = num_(f.l);
  const sat = num_(f.sat);
  const row = [nome, qta, String(f.unita || 'g'), num_(f.kcal), num_(f.p), num_(f.c), l,
    f.ins !== undefined && f.ins !== '' ? num_(f.ins) : round2_(Math.max(l - sat, 0)), sat,
    String(f.categoria || '')];
  const s = sheet_(SH.ALIMENTI);
  let target = s.getLastRow() + 1;
  // l'ultima riga "piena" della colonna A (il filtro e le bande arrivano più in basso)
  const colA = s.getRange(2, 1, Math.max(s.getLastRow() - 1, 1), 1).getValues();
  for (let i = colA.length - 1; i >= 0; i--) {
    if (String(colA[i][0]).trim()) { target = i + 3; break; }
  }
  ensureRows_(s, target);
  s.getRange(target, 1, 1, 10).setValues([row]);
  return { nome: nome, qta: qta, unita: row[2], kcal: row[3], p: row[4], c: row[5], l: row[6],
    ins: row[7], sat: row[8], categoria: row[9], tipo: 'alimento' };
}

function setGoals_(g) {
  const cell = v => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? '' : Number(v));
  const keys = ['kcal', 'p', 'c', 'l'];
  const vals = keys.map(k => {
    const x = g[k] || {};
    return typeof x === 'object' ? [cell(x.min), cell(x.max)] : ['', cell(x)];
  });
  sheet_(SH.IMPOSTAZIONI).getRange('C3:D6').setValues(vals);
  const out = {};
  keys.forEach((k, i) => { out[k] = { min: vals[i][0] === '' ? null : vals[i][0], max: vals[i][1] === '' ? null : vals[i][1] }; });
  return out;
}
