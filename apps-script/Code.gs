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
  MESI: 'Mesi',         // un riepilogo per ogni mese condensato
  ARCHIVIO: 'Archivio', // le righe del Diario dei mesi condensati
  INGREDIENTI: 'Ingredienti', // A ricetta, B ingrediente, C quantità; D:J calcolate da ARRAYFORMULA
  PESO: 'Peso',         // A data, B peso kg, C vita cm, D nota, E tendenza (calcolata dallo script)
};
const DIARIO_COLS = 14; // A:N (N = ordine nel pasto)
const TPL_COL = 10;     // Impostazioni J:L = template di inizio giorno (pasto, alimento, quantità), dalla riga 4
// Colonna "Passo" (passo dei pulsanti − / + nell'app; vuota = 10 per g/ml, 100 per kcal, 1 altrimenti)
const PASSO_COL = { Alimenti: 11, Ricette: 10 }; // Alimenti K, Ricette J
const TZ = 'Europe/Rome';
// Il giorno del diario cambia alle 5 del mattino: prima delle 5 vale ancora il giorno prima (come nell'app e nella Dashboard)
const INIZIO_GIORNO_H = 5;
// Giorni stimati: un giorno è "stimato" se contiene una voce di categoria Stime (quantità > 0),
// oppure se è segnato a mano in Impostazioni N:O (Data, Stimato sì/no), che vince sull'automatico.
const STIME_CAT = 'stime';
const STIMA_COL = 14; // Impostazioni N (data), O (sì/no), dalla riga 4
// Creatina: le voci il cui alimento inizia con "Creatina" (come "Creatina*" nella Dashboard);
// la quantità (grammi) entra nello storico e nelle medie, con 0 nei giorni registrati senza creatina.
const CREATINA = 'creatina';

/** true se l'alimento è creatina (il nome inizia con "Creatina", accenti e maiuscole non contano). */
function isCreatina_(nome) {
  return key_(nome).indexOf(CREATINA) === 0;
}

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

/**
 * Da eseguire dall'editor (una volta, e di nuovo quando cambiano i trigger): installa
 * - condensaMesi ogni mattina tra le 5 e le 6 (appena cambiato il giorno del diario);
 * - backupFoglio ogni domenica tra le 4 e le 5 (prima della condensazione).
 * Rieseguirla non crea doppioni.
 */
function installaTrigger() {
  const gestiti = ['condensaMesi', 'backupFoglio'];
  ScriptApp.getProjectTriggers()
    .filter(t => gestiti.indexOf(t.getHandlerFunction()) >= 0)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('condensaMesi').timeBased().everyDays(1).atHour(INIZIO_GIORNO_H).inTimezone(TZ).create();
  ScriptApp.newTrigger('backupFoglio').timeBased().onWeekDay(ScriptApp.WeekDay[BACKUP.GIORNO])
    .atHour(BACKUP.ORA).inTimezone(TZ).create();
  Logger.log('Trigger installati: condensaMesi ogni mattina alle ' + INIZIO_GIORNO_H +
    ', backupFoglio ogni domenica alle ' + BACKUP.ORA + '.');
}

/** Lanciata dal trigger notturno (o a mano): condensa i mesi chiusi, se ce ne sono. */
function condensaMesi() {
  const r = withLock_(() => condensa_(new Date(), false));
  Logger.log(r.mesi.length
    ? 'Condensati: ' + r.mesi.join(', ') + ' (' + r.righe + ' righe spostate in Archivio)'
    : 'Niente da condensare.');
  return r;
}

/* ------------------------------------------------------------------ */
/* Backup settimanale                                                  */
/* ------------------------------------------------------------------ */

const BACKUP = {
  CARTELLA: 'Backup Nutrition Panel', // sottocartella creata accanto al foglio (in "[2.2] Dieta")
  PREFISSO: 'Nutrition Panel 2.0 - backup ', // + data aaaa-mm-gg
  TENERE: 8,       // copie conservate (circa due mesi); le più vecchie vanno nel cestino di Drive
  GIORNO: 'SUNDAY', ORA: 4,
  PROP: 'BACKUP_CARTELLA_ID', // id della cartella, così resta valida anche se la sposti o la rinomini
};

/**
 * Lanciata dal trigger della domenica (o a mano): copia l'intero foglio nella cartella di backup
 * con la data nel nome e tiene solo le ultime BACKUP.TENERE copie.
 * Una copia rinominata a mano (es. "... - backup 2026-12-06 tienila") non viene mai cestinata.
 */
function backupFoglio() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cartella = cartellaBackup_(ss);
  const nome = BACKUP.PREFISSO + Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  // Aspetta che finisca una scrittura in corso; se il foglio resta occupato copia lo stesso
  const lock = LockService.getScriptLock();
  let preso = false;
  try { lock.waitLock(60000); preso = true; } catch (err) { /* meglio un backup che nessuno */ }
  let copia;
  try {
    SpreadsheetApp.flush();
    copia = DriveApp.getFileById(ss.getId()).makeCopy(nome, cartella);
  } finally {
    if (preso) lock.releaseLock();
  }
  const r = ruotaBackup_(cartella, copia, nome);
  Logger.log('Backup creato: ' + nome + ' (' + copia.getUrl() + '). Copie tenute: ' + r.tenute +
    (r.cestinate.length ? '; nel cestino: ' + r.cestinate.join(', ') : '') + '.');
  return { nome, url: copia.getUrl(), cartella: cartella.getUrl(), tenute: r.tenute, cestinate: r.cestinate };
}

/** La cartella dei backup: quella salvata nelle proprietà, altrimenti la crea accanto al foglio. */
function cartellaBackup_(ss) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(BACKUP.PROP);
  if (id) {
    try {
      const c = DriveApp.getFolderById(id);
      if (!c.isTrashed()) return c;
    } catch (err) { /* cartella cancellata: la ricrea */ }
  }
  const padri = DriveApp.getFileById(ss.getId()).getParents();
  const padre = padri.hasNext() ? padri.next() : DriveApp.getRootFolder();
  const uguali = padre.getFoldersByName(BACKUP.CARTELLA);
  const c = uguali.hasNext() ? uguali.next() : padre.createFolder(BACKUP.CARTELLA);
  props.setProperty(BACKUP.PROP, c.getId());
  return c;
}

/**
 * Tiene le ultime BACKUP.TENERE copie (ordinate per data nel nome) e cestina le altre;
 * se lo stesso giorno c'era già un backup, quello vecchio va nel cestino.
 * Tocca solo i file dal nome esatto "PREFISSO aaaa-mm-gg".
 */
function ruotaBackup_(cartella, copia, nome) {
  const re = new RegExp('^' + BACKUP.PREFISSO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\d{4}-\\d{2}-\\d{2}$');
  const altre = [];
  const it = cartella.getFilesByType(MimeType.GOOGLE_SHEETS);
  while (it.hasNext()) {
    const f = it.next();
    if (f.getId() !== copia.getId() && re.test(f.getName())) altre.push(f);
  }
  const cestinate = [];
  const via = f => { f.setTrashed(true); cestinate.push(f.getName()); };
  altre.filter(f => f.getName() === nome).forEach(via);
  altre.filter(f => f.getName() !== nome)
    .sort((a, b) => (a.getName() < b.getName() ? 1 : -1))
    .slice(BACKUP.TENERE - 1)
    .forEach(via);
  return { tenute: Math.min(altre.length - cestinate.length + 1, BACKUP.TENERE), cestinate };
}

/** Mostra cosa farebbe condensaMesi() senza scrivere nulla nel foglio. */
function anteprimaCondensazione() {
  const r = condensa_(new Date(), true);
  Logger.log(r.mesi.length
    ? 'Verrebbero condensati: ' + r.mesi.join(', ') + ' (' + r.righe + ' righe da spostare in Archivio)'
    : 'Oggi non c\'è niente da condensare (resta in giorni tutto dal ' + r.aperto + ').');
  return r;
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
        return json_(Object.assign({ ok: true }, history_(Number(req.days) || 14, req.end)));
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
      case 'setPasti':
        return json_(Object.assign({ ok: true }, withLock_(() => setPasti_(req.pasti, req.mappa))));
      case 'setTemplate':
        return json_({ ok: true, template: withLock_(() => setTemplate_(req.items || [])) });
      case 'updateFood':
        return json_(Object.assign({ ok: true }, withLock_(() => updateFood_(req.nome, req.food || {}))));
      case 'saveRecipe':
        return json_(Object.assign({ ok: true }, withLock_(() => saveRecipe_(req.nome, req.ricetta || {}))));
      case 'deleteFood':
        return json_(Object.assign({ ok: true }, withLock_(() => deleteFood_(req.nome))));
      case 'setPasso':
        return json_({ ok: true, food: withLock_(() => setPasso_(req.nome, req.passo)) });
      case 'setStimato':
        return json_(Object.assign({ ok: true }, withLock_(() => setStimato_(req.date, req.stimato))));
      case 'setPeso':
        return json_(Object.assign({ ok: true }, withLock_(() => setPeso_(req.date, req.peso, req.vita, req.nota))));
      case 'pesi':
        return json_({ ok: true, pesi: pesi_() });
      default:
        throw new Error('Azione sconosciuta: ' + req.action);
    }
  } catch (err) {
    // retry: errore passeggero (token, foglio occupato): l'app tiene l'operazione in coda e riprova
    return json_({ ok: false, error: String((err && err.message) || err), retry: Boolean(err && err.retry) });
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
  if (!expected) throw retry_('Token non configurato: esegui setup() nell\'editor Apps Script');
  if (!token || String(token) !== expected) throw retry_('Token non valido');
}

/** Errore passeggero: l'app non scarta l'operazione, la riprova più tardi. */
function retry_(msg) {
  const err = new Error(msg);
  err.retry = true;
  return err;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    throw retry_('Foglio occupato da un\'altra operazione: riprovo più tardi');
  }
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

/** Chiave per confrontare i nomi: come nell'app, maiuscole, spazi agli estremi e accenti non contano. */
function key_(name) {
  return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

/**
 * Testo da scrivere in una cella: se comincia con = + - @ il foglio lo leggerebbe come formula
 * (per esempio un nome preso da Open Food Facts), quindi lo forzo a testo con l'apostrofo,
 * che non fa parte del valore e non si vede.
 */
function txt_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/** Nome di un alimento o di una ricetta: obbligatorio e mai scambiabile per una formula. */
function nome_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  if (!s) throw new Error('Nome mancante');
  if (/^[=+@]/.test(s)) throw new Error('Il nome non può cominciare con ' + s.charAt(0));
  return s;
}

function fmtDate_(d) {
  return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

/** Giorno del diario in corso (yyyy-MM-dd): prima delle 5 del mattino è ancora il giorno prima. */
function oggi_(now) {
  now = now || new Date();
  const h = Number(Utilities.formatDate(now, TZ, 'HH'));
  return fmtDate_(h < INIZIO_GIORNO_H ? new Date(now.getTime() - 24 * 3600 * 1000) : now);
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
    a.getRange(2, 1, aLast - 1, Math.min(a.getMaxColumns(), PASSO_COL.Alimenti)).getValues().forEach(r => {
      const nome = String(r[0] || '').trim();
      if (!nome) return;
      foods.push({
        nome: nome, qta: num_(r[1]) || 100, unita: String(r[2] || 'g').trim(),
        kcal: num_(r[3]), p: num_(r[4]), c: num_(r[5]), l: num_(r[6]), ins: num_(r[7]), sat: num_(r[8]),
        categoria: String(r[9] || '').trim(), tipo: 'alimento', passo: passo_(r[10]),
      });
    });
  }
  const rc = sheet_(SH.RICETTE);
  const rLast = rc.getLastRow();
  if (rLast > 1) {
    rc.getRange(2, 1, rLast - 1, Math.min(rc.getMaxColumns(), PASSO_COL.Ricette)).getValues().forEach(r => {
      const nome = String(r[0] || '').trim();
      if (!nome) return;
      foods.push({
        nome: nome, qta: 1, unita: 'porz', porzioni: num_(r[1]) || 1,
        kcal: num_(r[2]), p: num_(r[3]), c: num_(r[4]), l: num_(r[5]), ins: num_(r[6]), sat: num_(r[7]),
        categoria: 'Ricette', tipo: 'ricetta', passo: passo_(r[9]),
      });
    });
  }
  const byName = {};
  foods.forEach(f => { byName[key_(f.nome)] = f; });
  return { foods: foods, byName: byName };
}

/** Passo letto dal foglio: un numero > 0, altrimenti null (= passo predefinito dell'app). */
function passo_(v) {
  const n = num_(v);
  return n > 0 ? n : null;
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
  const pasti = pastiFoglio_(imp);
  const preferiti = preferiti_(imp);
  // ingredienti di ogni ricetta, per il pannello "Modifica ricetta" dell'app
  const ingr = ingredienti_();
  cat.foods.forEach(f => { if (f.tipo === 'ricetta') f.ingredienti = ingr[key_(f.nome)] || []; });
  return {
    foods: cat.foods,
    pasti: pasti,
    preferiti: preferiti,
    obiettivi: { kcal: goals[0], p: goals[1], c: goals[2], l: goals[3] },
    template: template_(imp),
    giorniStimati: segnati_(imp),
    pesi: pesi_(),
    usati: usati_(cat),
  };
}

/* ------------------------------------------------------------------ */
/* Giorni stimati                                                      */
/* ------------------------------------------------------------------ */

/** Giorni segnati a mano (Impostazioni N:O): { 'yyyy-MM-dd': true | false }. */
function segnati_(imp) {
  imp = imp || sheet_(SH.IMPOSTAZIONI);
  const out = {};
  const last = imp.getLastRow();
  if (imp.getMaxColumns() < STIMA_COL + 1 || last < 4) return out;
  imp.getRange(4, STIMA_COL, last - 3, 2).getValues().forEach(r => {
    const k = cellDate_(r[0]);
    const v = key_(r[1]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v) return;
    out[k] = v === 'sì' || v === 'si' || v === 'true' || v === 'vero' || v === 'x';
  });
  return out;
}

/**
 * Contesto per riconoscere i giorni stimati: nomi degli alimenti di categoria Stime
 * e giorni segnati a mano. stimato(k, auto) dice se il giorno k conta come stimato.
 */
function stimeCtx_(cat) {
  cat = cat || catalog_();
  const nomi = {};
  cat.foods.forEach(f => { if (key_(f.categoria) === STIME_CAT) nomi[key_(f.nome)] = true; });
  const ov = segnati_();
  return {
    nomi: nomi,
    ov: ov,
    stimato: (k, auto) => (Object.prototype.hasOwnProperty.call(ov, k) ? ov[k] : Boolean(auto)),
  };
}

/** Giorni con almeno una voce di categoria Stime e quantità > 0: { 'yyyy-MM-dd': true }. */
function autoStimati_(rows, ctx) {
  const out = {};
  rows.forEach(r => {
    if (r[3] && ctx.nomi[key_(r[3])] && num_(r[4]) > 0) out[cellDate_(r[0])] = true;
  });
  return out;
}

/**
 * Segna o toglie a mano il flag "stimato" di un giorno.
 * stimato: true / false, oppure null (o '') per tornare all'automatico (cancella la riga).
 */
function setStimato_(date, stimato) {
  parseDate_(date);
  const imp = sheet_(SH.IMPOSTAZIONI);
  colonneStima_(imp);
  const last = imp.getLastRow();
  const old = last >= 4 ? imp.getRange(4, STIMA_COL, last - 3, 2).getValues() : [];
  const rows = old.filter(r => cellDate_(r[0]) && cellDate_(r[0]) !== date)
    .map(r => [parseDate_(cellDate_(r[0])), r[1]]);
  const auto = stimato === null || stimato === undefined || stimato === '';
  if (!auto) rows.push([parseDate_(date), stimato === true || stimato === 'true' || stimato === 'sì' ? 'sì' : 'no']);
  rows.sort((a, b) => b[0] - a[0]); // dal più recente
  if (3 + rows.length >= imp.getMaxRows()) imp.insertRowsAfter(imp.getMaxRows(), 3 + rows.length - imp.getMaxRows() + 10);
  if (old.length) imp.getRange(4, STIMA_COL, old.length, 2).clearContent();
  if (rows.length) imp.getRange(4, STIMA_COL, rows.length, 2).setValues(rows);
  // giorno di un mese già condensato: aggiorno la sua riga in Mesi
  if (mesiRows_().byKey[date.slice(0, 7)]) ricalcolaMese_(date.slice(0, 7));
  const ctx = stimeCtx_();
  const entries = day_(date).map(e => [e.date, '', '', e.alimento, e.quantita]);
  const a = Boolean(autoStimati_(entries, ctx)[date]);
  return { date: date, auto: a, manuale: auto ? null : ctx.ov[date], stimato: ctx.stimato(date, a), giorniStimati: ctx.ov };
}

/** Crea la sezione "Giorni stimati" in Impostazioni (colonne N:O) se manca. */
function colonneStima_(imp) {
  if (imp.getMaxColumns() < STIMA_COL + 1) imp.insertColumnsAfter(imp.getMaxColumns(), STIMA_COL + 1 - imp.getMaxColumns());
  if (String(imp.getRange(3, STIMA_COL).getValue()).trim()) return;
  imp.getRange(2, STIMA_COL).setValue('Giorni stimati a mano').setFontWeight('bold').setFontSize(12).setFontColor('#24292f');
  imp.getRange(3, STIMA_COL, 1, 2).setValues([['Data', 'Stimato']])
    .setBackground('#24292f').setFontColor('#ffffff').setFontWeight('bold');
  imp.getRange(4, STIMA_COL, imp.getMaxRows() - 3, 1).setNumberFormat('dd/mm/yyyy');
  imp.setColumnWidth(STIMA_COL - 1, 40);
  imp.setColumnWidth(STIMA_COL, 110);
  imp.setColumnWidth(STIMA_COL + 1, 90);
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
    .map(it => [txt_(it.pasto), txt_(it.alimento), num_(it.quantita) > 0 ? num_(it.quantita) : '']);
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
/* Pasti (Impostazioni B9 in giù)                                      */
/* ------------------------------------------------------------------ */
/*
 * I pasti stanno in Impostazioni B dalla riga 9, uno sotto l'altro senza righe vuote;
 * sotto, dopo una riga vuota, le note della scheda. Dall'app si possono aggiungere,
 * rinominare, eliminare e riordinare (azione setPasti): la rinomina e l'eliminazione
 * cambiano il pasto anche nelle voci del Diario e dell'Archivio, negli abituali (F) e nel template (J).
 */
const PASTI_RIGA = 9;
const MAX_PASTI = 12;
const DASH = { NOME: 'Dashboard', PASTI_RIGA: 12 }; // Dashboard: tabella "Per pasto" da B12 (B nome, C:F valori)

/** Pasti dal foglio: le celle piene da B9 in giù, fino alla prima vuota. */
function pastiFoglio_(imp) {
  imp = imp || sheet_(SH.IMPOSTAZIONI);
  const vals = imp.getRange(PASTI_RIGA, 2, MAX_PASTI, 1).getValues();
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const p = String(vals[i][0] || '').trim();
    if (!p) break;
    out.push(p);
  }
  return out;
}

/**
 * setPasti: pasti = elenco nell'ordine voluto; mappa = [{ da, a }] per i pasti rinominati
 * (da = nome vecchio, a = nome nuovo) o eliminati (a = pasto in cui passano le loro voci).
 * Restituisce pasti, template, preferiti e quante voci del diario hanno cambiato pasto.
 */
function setPasti_(pasti, mappa) {
  if (!Array.isArray(pasti)) throw new Error('Elenco dei pasti mancante');
  const nomi = pasti.map(p => nome_(p));
  if (!nomi.length) throw new Error('Serve almeno un pasto');
  if (nomi.length > MAX_PASTI) throw new Error('Al massimo ' + MAX_PASTI + ' pasti');
  const visti = {};
  nomi.forEach(n => {
    if (n.length > 40) throw new Error('Nome troppo lungo: ' + n);
    if (visti[key_(n)]) throw new Error('Pasto ripetuto: ' + n);
    visti[key_(n)] = n;
  });
  // da chiave del nome vecchio al nome nuovo (sempre uno dei pasti dell'elenco)
  const m = {};
  (Array.isArray(mappa) ? mappa : []).forEach(x => {
    if (!x || !String(x.da || '').trim()) return;
    const a = visti[key_(x.a)];
    if (!a) throw new Error('Pasto di destinazione non valido: ' + x.a);
    if (String(x.da).trim() !== a) m[key_(x.da)] = a; // anche solo maiuscole diverse
  });
  const imp = sheet_(SH.IMPOSTAZIONI);
  let voci = 0;
  if (Object.keys(m).length) {
    voci += pastiVoci_(sheet_(SH.DIARIO), m);
    voci += pastiVoci_(archivio_(false), m);
    pastiImpostazioni_(imp, m);
  }
  scriviPasti_(imp, nomi);
  convalidaPasti_(imp, nomi.length);
  dashboardPasti_(nomi.length);
  return { pasti: pastiFoglio_(imp), template: template_(imp), preferiti: preferiti_(imp), voci: voci };
}

/**
 * Cambia il pasto delle voci di una scheda (Diario o Archivio) secondo la mappa.
 * Se il pasto di arrivo aveva già voci quel giorno, quelle spostate vanno in fondo (colonna Ordine).
 * Restituisce quante voci ha cambiato.
 */
function pastiVoci_(s, m) {
  if (!s || s.getLastRow() < 2) return 0;
  const n = s.getLastRow() - 1;
  const rows = s.getRange(2, 1, n, DIARIO_COLS).getValues();
  const ordNum = v => (v === '' || v === null || v === undefined ? null : num_(v));
  // per ogni giorno e pasto di arrivo: l'ordine più alto tra le voci che restano dove sono
  const base = {};
  const spostate = [];
  rows.forEach((r, i) => {
    if (!String(r[3] || '').trim()) return;
    const k = key_(r[2]);
    const g = cellDate_(r[0]);
    if (Object.prototype.hasOwnProperty.call(m, k)) { spostate.push(i); return; }
    const kk = g + '|' + k;
    const o = ordNum(r[13]);
    const b = base[kk] || (base[kk] = { max: -1, n: 0 });
    b.n++;
    if (o !== null && o > b.max) b.max = o;
  });
  if (!spostate.length) return 0;
  // le spostate, nel loro ordine di prima, dopo l'ultima voce del pasto di arrivo
  spostate.sort((x, y) => {
    const a = rows[x], b = rows[y];
    const ka = cellDate_(a[0]) + '|' + key_(a[2]), kb = cellDate_(b[0]) + '|' + key_(b[2]);
    if (ka !== kb) return ka < kb ? -1 : 1;
    const oa = ordNum(a[13]), ob = ordNum(b[13]);
    return ((oa === null ? x : oa) - (ob === null ? y : ob)) || (x - y);
  });
  const next = {};
  spostate.forEach(i => {
    const r = rows[i];
    const nuovo = m[key_(r[2])];
    const kk = cellDate_(r[0]) + '|' + key_(nuovo);
    const b = base[kk];
    if (b) {
      if (next[kk] === undefined) next[kk] = Math.max(b.max, b.n - 1) + 1;
      r[13] = next[kk]++;
    }
    r[2] = nuovo;
  });
  s.getRange(2, 3, n, 1).setValues(rows.map(r => [txt_(r[2])]));
  s.getRange(2, 14, n, 1).setValues(rows.map(r => [r[13] === undefined || r[13] === null ? '' : r[13]]));
  return spostate.length;
}

/** Abituali (F) e template (J): pasti rinominati; le voci di un pasto eliminato vanno in fondo a quello di arrivo. */
function pastiImpostazioni_(imp, m) {
  const last = imp.getLastRow();
  if (last >= 4) {
    const pref = imp.getRange(4, 6, last - 3, 1).getValues();
    let cambiati = false;
    pref.forEach(r => {
      const k = key_(r[0]);
      if (String(r[0]).trim() && Object.prototype.hasOwnProperty.call(m, k)) { r[0] = m[k]; cambiati = true; }
    });
    if (cambiati) imp.getRange(4, 6, last - 3, 1).setValues(pref.map(r => [txt_(r[0])]));
  }
  const tpl = template_(imp);
  if (tpl.some(t => Object.prototype.hasOwnProperty.call(m, key_(t.pasto)))) setTemplate_(templateMappato_(tpl, m));
}

/**
 * Template con i pasti cambiati. Un pasto solo rinominato resta dov'era; le voci che arrivano
 * in un pasto che ha già voci (pasto eliminato) vanno dopo l'ultima di quel pasto. Niente doppioni.
 */
function templateMappato_(tpl, m) {
  const mappato = t => Object.prototype.hasOwnProperty.call(m, key_(t.pasto));
  const pieni = {}; // pasti che hanno già voci proprie
  tpl.forEach(t => { if (!mappato(t)) pieni[key_(t.pasto)] = true; });
  const out = [];
  const visti = {};
  const nuovo = t => (mappato(t) ? Object.assign({}, t, { pasto: m[key_(t.pasto)] }) : t);
  const k = t => key_(t.pasto) + '|' + key_(t.alimento);
  const arrivo = t => mappato(t) && pieni[key_(m[key_(t.pasto)])];
  tpl.filter(t => !arrivo(t)).map(nuovo).forEach(t => { if (!visti[k(t)]) { visti[k(t)] = true; out.push(t); } });
  tpl.filter(arrivo).map(nuovo).forEach(t => {
    if (visti[k(t)]) return;
    visti[k(t)] = true;
    let at = -1;
    out.forEach((x, i) => { if (key_(x.pasto) === key_(t.pasto)) at = i; });
    out.splice(at + 1, 0, t);
  });
  return out;
}

/**
 * Scrive i pasti da B9 in giù con lo stile del primo pasto, poi una riga vuota e le note
 * che stavano sotto (spostate su o giù secondo quanti pasti ci sono).
 */
function scriviPasti_(imp, nomi) {
  const area = MAX_PASTI + 8;
  const vals = imp.getRange(PASTI_RIGA, 2, area, 1).getValues().map(r => String(r[0] || '').trim());
  let i = 0;
  while (i < vals.length && vals[i]) i++;          // pasti attuali
  while (i < vals.length && !vals[i]) i++;         // righe vuote
  const note = [];
  while (i < vals.length && vals[i]) note.push(vals[i++]);
  const fine = Math.max(i, nomi.length + 1 + note.length); // righe dell'area da ripulire (da B9)
  const n = nomi.length;
  // stile: quello di B9 (sempre un pasto) su tutte le righe dei pasti
  imp.getRange(PASTI_RIGA, 2).copyFormatToRange(imp, 2, 2, PASTI_RIGA, PASTI_RIGA + n - 1);
  if (fine > n) imp.getRange(PASTI_RIGA + n, 2, fine - n, 1).clear();
  imp.getRange(PASTI_RIGA, 2, n, 1).setValues(nomi.map(p => [txt_(p)]));
  if (note.length) {
    imp.getRange(PASTI_RIGA + n + 1, 2, note.length, 1).setValues(note.map(t => [txt_(t)]))
      .setFontFamily('Roboto').setFontSize(9).setFontStyle('italic').setFontColor('#57606a').setBackground('#ffffff');
  }
}

/** Menu a tendina dei pasti negli abituali (F) e nel template (J): puntano a B9 fino all'ultimo pasto. */
function convalidaPasti_(imp, n) {
  const rows = imp.getMaxRows() - 3;
  if (rows < 1) return;
  const elenco = imp.getRange(PASTI_RIGA, 2, n, 1);
  [6, TPL_COL].forEach(col => {
    if (col > imp.getMaxColumns()) return;
    const rng = imp.getRange(4, col, rows, 1);
    let cambiate = false;
    const regole = rng.getDataValidations().map(r => {
      const rule = r[0];
      if (!rule || rule.getCriteriaType() !== SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE) return [rule];
      cambiate = true;
      return [rule.copy().requireValueInRange(elenco, true).build()];
    });
    if (cambiate) rng.setDataValidations(regole);
  });
}

/**
 * Dashboard, tabella "Per pasto": una riga per pasto. Aggiunge o toglie righe in fondo alla tabella
 * (copiando l'ultima, così formule SUMIFS e stile restano uguali) e ripunta i nomi a Impostazioni B9, B10...
 * Se la tabella non è dove me l'aspetto non tocca nulla.
 */
function dashboardPasti_(n) {
  const s = ss_().getSheetByName(DASH.NOME);
  if (!s) return;
  const r0 = DASH.PASTI_RIGA;
  const quante = Math.min(MAX_PASTI + 2, s.getMaxRows() - r0 + 1);
  if (quante < 1) return;
  const f = s.getRange(r0, 2, quante, 1).getFormulas();
  let cur = 0;
  while (cur < f.length && /^=Impostazioni!\$?B\$?\d+$/i.test(String(f[cur][0]).trim())) cur++;
  if (!cur || cur === n && f.slice(0, n).every((x, i) => x[0].replace(/\$/g, '') === '=Impostazioni!B' + (PASTI_RIGA + i))) return;
  if (n > cur) {
    s.insertRowsAfter(r0 + cur - 1, n - cur);
    s.getRange(r0 + cur - 1, 2, 1, 5).copyTo(s.getRange(r0 + cur, 2, n - cur, 5));
  } else if (n < cur) {
    s.deleteRows(r0 + n, cur - n);
  }
  s.getRange(r0, 2, n, 1).setFormulas(Array.from({ length: n }, (_, i) => ['=Impostazioni!$B$' + (PASTI_RIGA + i)]));
}

/** Abituali (Impostazioni F:H dalla riga 4). */
function preferiti_(imp) {
  const last = imp.getLastRow();
  return last >= 4
    ? imp.getRange(4, 6, last - 3, 3).getValues()
      .filter(r => r[0] && r[1])
      .map(r => ({ pasto: String(r[0]).trim(), alimento: String(r[1]).trim(), quantita: num_(r[2]) || null }))
    : [];
}

/**
 * Abituali automatici: per ogni pasto gli alimenti usati in più giorni diversi
 * negli ultimi USATI.GIORNI giorni (Diario, più la coda dell'Archivio se il Diario
 * non arriva così indietro). Voci a 0 e stime escluse; la quantità è quella usata
 * più spesso (a parità, la più recente). L'app toglie quelli già nel pasto e ne mostra USATI.MOSTRATI.
 * Risultato: { pasto: [{ alimento, quantita, giorni }] }, dal più usato.
 */
const USATI = { GIORNI: 30, MIN_GIORNI: 2, MAX: 20 };

function usati_(cat, now) {
  cat = cat || catalog_();
  const oggi = parseDate_(oggi_(now));
  const dal = fmtDate_(new Date(oggi.getFullYear(), oggi.getMonth(), oggi.getDate() - USATI.GIORNI + 1));
  const s = sheet_(SH.DIARIO);
  const last = s.getLastRow();
  let rows = last > 1 ? s.getRange(2, 1, last - 1, DIARIO_COLS).getValues() : [];
  let primo = '';
  rows.forEach(r => { const k = cellDate_(r[0]); if (k && (!primo || k < primo)) primo = k; });
  // dopo la condensazione il Diario parte dall'inizio del mese: il resto è in fondo all'Archivio
  if (!primo || primo > dal) rows = senzaDoppioni_(rows, archivioDal_(dal));

  const stat = {}; // pasto|chiave -> { pasto, food, giorni: {}, qta: {}, ultimo }
  rows.forEach(r => {
    const data = cellDate_(r[0]);
    const pasto = String(r[2] || '').trim();
    const q = num_(r[4]);
    if (!data || data < dal || !pasto || !r[3] || !(q > 0)) return;
    const food = cat.byName[key_(r[3])];
    if (!food || key_(food.categoria) === STIME_CAT) return;
    const k = pasto + '|' + key_(food.nome);
    const t = stat[k] || (stat[k] = { pasto: pasto, food: food, giorni: {}, qta: {}, ultimo: '' });
    t.giorni[data] = true;
    if (data > t.ultimo) t.ultimo = data;
    // la quantità abituale vale solo se la voce ha ancora l'unità del catalogo
    if (String(r[5] || '').trim() === food.unita) {
      const qq = t.qta[q] || (t.qta[q] = { n: 0, ultimo: '' });
      qq.n += 1;
      if (data > qq.ultimo) qq.ultimo = data;
    }
  });

  const out = {};
  Object.keys(stat).forEach(k => {
    const t = stat[k];
    const giorni = Object.keys(t.giorni).length;
    if (giorni < USATI.MIN_GIORNI) return;
    let quantita = null;
    let best = null;
    Object.keys(t.qta).forEach(q => {
      const c = t.qta[q];
      if (!best || c.n > best.n || (c.n === best.n && c.ultimo > best.ultimo)) { best = c; quantita = Number(q); }
    });
    (out[t.pasto] = out[t.pasto] || []).push({ alimento: t.food.nome, quantita: quantita, giorni: giorni, ultimo: t.ultimo });
  });
  Object.keys(out).forEach(p => {
    out[p] = out[p]
      .sort((a, b) => b.giorni - a.giorni || (a.ultimo < b.ultimo ? 1 : a.ultimo > b.ultimo ? -1 : 0) || a.alimento.localeCompare(b.alimento))
      .slice(0, USATI.MAX)
      .map(x => ({ alimento: x.alimento, quantita: x.quantita, giorni: x.giorni }));
  });
  return out;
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
  const of = rows => rows.filter(r => r[3] && cellDate_(r[0]) === date);
  const found = of(diarioRows_().rows);
  // un giorno di un mese già condensato sta nell'Archivio (caso raro: lettura completa),
  // più le voci aggiunte dopo la condensazione, che restano nel Diario fino alla prossima
  if (mesiRows_().byKey[date.slice(0, 7)]) {
    return senzaDoppioni_(found, of(archivioRows_().rows)).map(rowToEntry_);
  }
  return found.map(rowToEntry_);
}

/**
 * Storico per l'app.
 *  days:   gli ultimi N giorni fino a "end" (per il grafico)
 *  giorni: tutti i giorni non ancora condensati, fino a "end"
 *  mesi:   i mesi condensati, dal più recente
 */
function history_(days, end) {
  days = Math.max(1, Math.min(days, 366));
  const now = new Date();
  const diario = condensaSeServe_(now);
  const endDate = parseDate_(end || oggi_(now));
  const endStr = fmtDate_(endDate);
  const mesi = mesiRows_().byKey;
  const rows = diario.rows.filter(r => r[3]);

  // primo giorno "sciolto": l'inizio del primo mese aperto (o di un mese più vecchio non ancora condensato)
  const aperto = primoMeseAperto_(now);
  let startKey = aperto;
  let firstDate = '';
  rows.forEach(r => {
    const k = cellDate_(r[0]);
    if (!k || mesi[k.slice(0, 7)]) return;
    if (k.slice(0, 7) < startKey) startKey = k.slice(0, 7);
    if (!firstDate || k < firstDate) firstDate = k;
  });
  let giorniStart = startKey + '-01';
  // all'inizio, senza mesi condensati, non mostro i giorni prima della prima voce
  if (!Object.keys(mesi).length) {
    if (!firstDate) giorniStart = endStr;
    else if (firstDate > giorniStart) giorniStart = firstDate;
  }
  if (giorniStart > endStr) giorniStart = endStr;

  const windowStart = fmtDate_(new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - days + 1));
  const from = windowStart < giorniStart ? windowStart : giorniStart;
  // il grafico può risalire a un mese già archiviato: leggo solo la coda dell'Archivio
  const all = windowStart < giorniStart ? senzaDoppioni_(rows, archivioDal_(windowStart)) : rows;

  const ctx = stimeCtx_();
  const auto = autoStimati_(all, ctx);
  const out = {};
  for (let d = parseDate_(from); fmtDate_(d) <= endStr; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    const k = fmtDate_(d);
    out[k] = { date: k, kcal: 0, p: 0, c: 0, l: 0, s: 0, n: 0, cr: 0 };
  }
  all.forEach(r => {
    const t = out[cellDate_(r[0])];
    if (!t || !r[3]) return;
    t.kcal += num_(r[6]); t.p += num_(r[7]); t.c += num_(r[8]); t.l += num_(r[9]); t.s += num_(r[11]); t.n += 1;
    if (isCreatina_(r[3])) t.cr += num_(r[4]);
  });
  const keys = Object.keys(out).sort();
  const pick = k => {
    const t = out[k];
    return { date: k, kcal: round2_(t.kcal), p: round2_(t.p), c: round2_(t.c), l: round2_(t.l), s: round2_(t.s), n: t.n,
      cr: round2_(t.cr), auto: Boolean(auto[k]), stimato: ctx.stimato(k, auto[k]) };
  };
  return {
    days: keys.filter(k => k >= windowStart).map(pick),
    giorni: keys.filter(k => k >= giorniStart).map(pick),
    mesi: Object.keys(mesi).sort().reverse().map(k => {
      const m = mesi[k];
      const avg = v => (m.giorni ? round2_(v / m.giorni) : 0);
      const sg = m.giorni - m.stimati;
      const savg = v => round2_(v / sg);
      return { mese: k, giorni: m.giorni, n: m.n, kcal: avg(m.kcal), p: avg(m.p), c: avg(m.c), l: avg(m.l),
        tot: { kcal: round2_(m.kcal), p: round2_(m.p), c: round2_(m.c), l: round2_(m.l) },
        stimati: m.stimati,
        senza: sg > 0 ? { kcal: savg(m.sk), p: savg(m.sp), c: savg(m.sc), l: savg(m.sl) } : null,
        // creatina: media g/giorno (null = mese prima della prima creatina) e totale
        creatina: m.cr === null || m.cr === undefined ? null : round2_(m.cr), crTot: round2_(m.crTot || 0) };
    }),
    pesi: pesi_(), // tutte le pesate (poche righe): l'app calcola tendenza, mantenimento e analisi settimanale
  };
}

function add_(entries) {
  if (!entries.length) return [];
  const cat = catalog_();
  const sheet = sheet_(SH.DIARIO);
  const last = sheet.getLastRow();
  const existing = {};
  // per riconoscere i ritentativi basta la colonna ID
  if (last > 1) sheet.getRange(2, 13, last - 1, 1).getValues().forEach(r => { if (r[0]) existing[String(r[0])] = true; });
  const rows = [];
  const result = [];
  entries.forEach(e => {
    const id = String(e.id || Utilities.getUuid());
    let food = cat.byName[key_(e.alimento)];
    // copia di una voce registrata quando l'alimento aveva un'altra unità: tengo i valori della voce
    if (food && e.unita && String(e.unita).trim() !== food.unita && e.kcal !== undefined) food = null;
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
    rows.push([parseDate_(entry.date), txt_(entry.ora), txt_(entry.pasto), txt_(entry.alimento), entry.quantita, txt_(entry.unita),
      entry.kcal, entry.p, entry.c, entry.l, entry.ins, entry.sat, txt_(id), entry.ordine === null ? '' : entry.ordine]);
  });
  if (rows.length) {
    const start = last + 1;
    ensureRows_(sheet, start + rows.length - 1);
    sheet.getRange(start, 1, rows.length, DIARIO_COLS).setValues(rows);
  }
  return result;
}

/** Aggiunge righe prima dell'ultima, così bande e filtro si allargano da soli. */
function ensureRows_(sheet, lastNeeded) {
  const max = sheet.getMaxRows();
  if (lastNeeded < max) return;
  sheet.insertRowsAfter(max - 1, lastNeeded - max + 100);
}

/**
 * Cerca una voce per ID nella colonna M di una scheda (Diario o Archivio) senza leggerla tutta.
 * Restituisce { sheet, rowNum, row } oppure null.
 */
function trovaPerId_(s, id) {
  if (!s || s.getLastRow() < 2) return null;
  const cell = s.getRange(2, 13, s.getLastRow() - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!cell) return null;
  const rowNum = cell.getRow();
  return { sheet: s, rowNum: rowNum, row: s.getRange(rowNum, 1, 1, DIARIO_COLS).getValues()[0] };
}

/** La voce con questo ID: prima nel Diario, poi nell'Archivio (archiviata = true). */
function trovaVoce_(id) {
  if (!id) throw new Error('ID mancante');
  const d = trovaPerId_(sheet_(SH.DIARIO), id);
  if (d) return d;
  const a = trovaPerId_(archivio_(false), id);
  if (a) a.archiviata = true;
  return a;
}

function update_(req) {
  const v = trovaVoce_(req.id);
  if (!v) throw new Error('Voce non trovata');
  const sheet = v.sheet, rowNum = v.rowNum, r = v.row, archiviata = Boolean(v.archiviata);
  if (req.pasto) r[2] = txt_(req.pasto);
  if (req.quantita !== undefined) {
    let food = catalog_().byName[key_(r[3])];
    // se nel frattempo l'alimento ha cambiato unità, la voce si ricalcola in proporzione
    if (food && r[5] && String(r[5]).trim() !== food.unita) food = null;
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
  if (req.ordine !== undefined) r[13] = req.ordine === null || req.ordine === '' ? '' : num_(req.ordine);
  // pasto, alimento... ordine (C:N) in una sola scrittura; l'ordine solo se è stato mandato
  const n = req.ordine !== undefined ? 12 : 10;
  // pasto, alimento e unità sono testo: riscritti con txt_ non diventano mai formule
  sheet.getRange(rowNum, 3, 1, n).setValues([r.slice(2, 2 + n).map((v, i) => (i === 0 || i === 1 || i === 3 ? txt_(v) : v))]);
  if (archiviata) ricalcolaMese_(rowMonth_(r));
  return rowToEntry_(r);
}

/** Salva l'ordine delle voci: items = [{ id, ordine }]. Restituisce quante ne ha trovate. */
function reorder_(items) {
  if (!items.length) return 0;
  const d = diarioRows_();
  const want = {};
  items.forEach(it => { if (it && it.id) want[String(it.id)] = num_(it.ordine); });
  let n = 0;
  const col = d.rows.map(r => {
    const id = String(r[12] || '');
    if (id && Object.prototype.hasOwnProperty.call(want, id)) { n++; return [want[id]]; }
    return [r[13] === undefined ? '' : r[13]];
  });
  if (n) d.sheet.getRange(2, 14, col.length, 1).setValues(col);
  // voci di un giorno archiviato (caso raro)
  if (n < Object.keys(want).length) {
    const ids = Object.keys(want).filter(id => !d.rows.some(r => String(r[12]) === id));
    const arch = archivio_(false);
    ids.forEach(id => {
      const a = trovaPerId_(arch, id);
      if (a) { a.sheet.getRange(a.rowNum, 14).setValue(want[id]); n++; }
    });
  }
  return n;
}

function delete_(id) {
  const v = trovaVoce_(id);
  if (!v) return false; // già eliminata
  v.sheet.deleteRow(v.rowNum);
  if (v.archiviata) ricalcolaMese_(rowMonth_(v.row));
  return true;
}

/* ------------------------------------------------------------------ */
/* Storico: condensazione mensile (schede Mesi e Archivio)             */
/* ------------------------------------------------------------------ */
/*
 * Dal 15 di ogni mese il mese precedente viene "chiuso": i suoi totali
 * finiscono in una riga della scheda Mesi e le sue righe del Diario si
 * spostano nella scheda Archivio. Il Diario resta così sempre corto
 * (al massimo un mese e mezzo), ed è l'unica scheda che lo script legge
 * per intero a ogni richiesta. L'Archivio si legge solo in casi rari:
 * un giorno vecchio aperto dall'app, una voce archiviata modificata,
 * e il grafico a 30 giorni subito dopo il 15 (solo la coda della scheda).
 */

const GIORNO_CONDENSA = 15;
const MESI_COLS = 21;
const MESI_HEAD = ['Mese', 'Giorni', 'Giorni stimati', 'Kcal/giorno', 'Prot/giorno', 'Carb/giorno', 'Lip/giorno',
  'Kcal/giorno senza stime', 'Prot/giorno senza stime', 'Carb/giorno senza stime', 'Lip/giorno senza stime',
  'Creatina g/giorno', 'Peso medio kg', 'Δ tendenza kg', 'Kcal totali', 'Prot totali', 'Carb totali', 'Lip totali',
  'Creatina totale g', 'Voci', 'Condensato il'];
// Posizione (da 0) dei dati nelle versioni della scheda Mesi:
// v12 = prima dei giorni stimati, v17 = prima della creatina, v19 = prima del peso, v21 = attuale.
// Le colonne del peso (M, N) non si leggono: si ricalcolano dalla scheda Peso a ogni scrittura.
const MESI_FMT = {
  v12: { giorni: 1, tot: 6, n: 10, at: 11 },
  v17: { giorni: 1, stimati: 2, senza: 7, tot: 11, n: 15, at: 16 },
  v19: { giorni: 1, stimati: 2, senza: 7, cr: 11, tot: 12, crTot: 16, n: 17, at: 18 },
  v21: { giorni: 1, stimati: 2, senza: 7, cr: 11, tot: 14, crTot: 18, n: 19, at: 20 },
};
const ARCHIVIO_BLOCCO = 400; // righe lette per volta dalla coda dell'Archivio

/** yyyy-MM del primo mese che resta in giorni: prima del 15 il mese scorso, dal 15 quello corrente. */
function primoMeseAperto_(now) {
  const t = oggi_(now);
  let y = Number(t.slice(0, 4));
  let m = Number(t.slice(5, 7));
  if (Number(t.slice(8, 10)) < GIORNO_CONDENSA) {
    m -= 1;
    if (!m) { m = 12; y -= 1; }
  }
  return y + '-' + ('0' + m).slice(-2);
}

function cellMonth_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM');
  const s = String(v || '').trim();
  const iso = /^(\d{4})-(\d{2})/.exec(s);
  if (iso) return iso[1] + '-' + iso[2];
  const it = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); // 01/10/2026
  return it ? it[3] + '-' + ('0' + it[2]).slice(-2) : '';
}

function rowMonth_(r) {
  return cellDate_(r[0]).slice(0, 7);
}

/**
 * Totali di un insieme di righe del Diario; contano solo i giorni con kcal > 0.
 * Con ctx (stimeCtx_) conta anche i giorni stimati e tiene a parte i totali dei giorni non stimati
 * (sk, sp, sc, sl), per le medie "senza stime".
 * Creatina: crTot = grammi del mese; cr = media sui giorni registrati (0 se non presa), contando
 * dal primo giorno con creatina, o da inizio mese se era già presa nei mesi prima (crPrima).
 * cr = null se nel periodo non è mai stata presa e non lo era prima.
 */
function statMese_(rows, ctx, crPrima) {
  ctx = ctx || stimeCtx_();
  const auto = autoStimati_(rows, ctx);
  const perDay = {};
  rows.forEach(r => {
    if (!r[3]) return;
    const k = cellDate_(r[0]);
    const d = perDay[k] || (perDay[k] = { kcal: 0, p: 0, c: 0, l: 0, n: 0, cr: 0 });
    d.kcal += num_(r[6]); d.p += num_(r[7]); d.c += num_(r[8]); d.l += num_(r[9]); d.n += 1;
    if (isCreatina_(r[3])) d.cr += num_(r[4]);
  });
  const t = { giorni: 0, stimati: 0, kcal: 0, p: 0, c: 0, l: 0, n: 0, sk: 0, sp: 0, sc: 0, sl: 0, crTot: 0, cr: null };
  const keys = Object.keys(perDay).sort();
  const primoCr = crPrima ? '' : keys.filter(k => perDay[k].cr > 0)[0];
  const crGiorni = primoCr === undefined ? [] : keys.filter(k => k >= primoCr);
  crGiorni.forEach(k => { t.crTot += perDay[k].cr; });
  if (crGiorni.length) t.cr = t.crTot / crGiorni.length;
  keys.forEach(k => {
    const d = perDay[k];
    t.kcal += d.kcal; t.p += d.p; t.c += d.c; t.l += d.l; t.n += d.n;
    if (!(d.kcal > 0)) return;
    t.giorni += 1;
    if (ctx.stimato(k, auto[k])) { t.stimati += 1; return; }
    t.sk += d.kcal; t.sp += d.p; t.sc += d.c; t.sl += d.l;
  });
  return t;
}

/** Unisce righe di Diario e Archivio senza contare due volte la stessa voce (stesso ID). */
function senzaDoppioni_(a, b) {
  const seen = {};
  const out = [];
  a.concat(b).forEach(r => {
    const id = String(r[12] || '');
    if (id && seen[id]) return;
    if (id) seen[id] = true;
    out.push(r);
  });
  return out;
}

function mesiRows_() {
  const s = ss_().getSheetByName(SH.MESI);
  const byKey = {};
  if (s && s.getLastRow() > 1) {
    const cols = Math.min(s.getMaxColumns(), MESI_COLS);
    const f = MESI_FMT[mesiFormato_(s)];
    const vuota = v => v === '' || v === null || v === undefined;
    s.getRange(2, 1, s.getLastRow() - 1, cols).getValues().forEach(r => {
      const k = cellMonth_(r[0]);
      if (!k) return;
      const m = { giorni: num_(r[f.giorni]), stimati: f.stimati ? num_(r[f.stimati]) : 0,
        kcal: num_(r[f.tot]), p: num_(r[f.tot + 1]), c: num_(r[f.tot + 2]), l: num_(r[f.tot + 3]),
        n: num_(r[f.n]), at: r[f.at],
        cr: f.cr && !vuota(r[f.cr]) ? num_(r[f.cr]) : null, crTot: f.crTot ? num_(r[f.crTot]) : 0 };
      // totali dei giorni non stimati, dalle medie "senza stime" (vuote = nessun giorno stimato)
      const sg = m.giorni - m.stimati;
      const senza = f.senza && !vuota(r[f.senza]);
      m.sk = senza ? num_(r[f.senza]) * sg : m.stimati ? 0 : m.kcal;
      m.sp = senza ? num_(r[f.senza + 1]) * sg : m.stimati ? 0 : m.p;
      m.sc = senza ? num_(r[f.senza + 2]) * sg : m.stimati ? 0 : m.c;
      m.sl = senza ? num_(r[f.senza + 3]) * sg : m.stimati ? 0 : m.l;
      byKey[k] = m;
    });
  }
  return { sheet: s, byKey: byKey };
}

/** Versione della scheda Mesi dalle intestazioni: 'v12', 'v17', 'v19' o 'v21' (attuale). */
function mesiFormato_(s) {
  const head = s.getRange(1, 1, 1, Math.min(s.getMaxColumns(), MESI_COLS)).getValues()[0].map(v => String(v).trim());
  if (head[2] === 'Kcal/giorno') return 'v12';
  if (head[11] === 'Kcal totali') return 'v17';
  if (head[12] === 'Kcal totali') return 'v19';
  return 'v21';
}

/** true se la creatina era già presa in un mese condensato prima di k. */
function crPrima_(byKey, k) {
  return Object.keys(byKey).some(j => j < k && byKey[j].crTot > 0);
}

/** Riscrive la scheda Mesi (dal più recente), creandola se manca. */
function scriviMesi_(byKey) {
  const keys = Object.keys(byKey).sort().reverse();
  const s = ss_().getSheetByName(SH.MESI) || creaMesi_();
  const peso = pesoMesi_(keys);
  const rows = keys.map(k => {
    const m = byKey[k];
    const pm = peso[k] || {};
    const avg = v => (m.giorni ? round2_(v / m.giorni) : 0);
    const sg = m.giorni - (m.stimati || 0);
    const savg = v => (sg > 0 ? round2_(v / sg) : '');
    return [new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1), m.giorni, m.stimati || 0,
      avg(m.kcal), avg(m.p), avg(m.c), avg(m.l),
      savg(m.sk), savg(m.sp), savg(m.sc), savg(m.sl),
      m.cr === null || m.cr === undefined ? '' : round2_(m.cr),
      pm.media === undefined ? '' : pm.media, pm.delta === undefined ? '' : pm.delta,
      round2_(m.kcal), round2_(m.p), round2_(m.c), round2_(m.l), round2_(m.crTot || 0), m.n, m.at || ''];
  });
  // scheda vecchia (12, 17 o 19 colonne): la porto al nuovo formato
  if (s.getMaxColumns() < MESI_COLS) s.insertColumnsAfter(s.getMaxColumns(), MESI_COLS - s.getMaxColumns());
  intestaMesi_(s);
  const need = 1 + Math.max(rows.length, 1); // intestazione + righe (almeno una)
  const max = s.getMaxRows();
  if (max < need) s.insertRowsAfter(max, need - max);
  if (max > need) s.deleteRows(need + 1, max - need);
  s.getRange(2, 1, need - 1, MESI_COLS).clearContent();
  if (rows.length) s.getRange(2, 1, rows.length, MESI_COLS).setValues(rows);
  stileMesi_(s, need);
}

function creaMesi_() {
  const ss = ss_();
  const diario = sheet_(SH.DIARIO);
  const s = ss.insertSheet(SH.MESI, diario.getIndex()); // subito dopo il Diario
  if (s.getMaxColumns() > MESI_COLS) s.deleteColumns(MESI_COLS + 1, s.getMaxColumns() - MESI_COLS);
  s.setHiddenGridlines(true);
  s.setFrozenRows(1);
  intestaMesi_(s);
  return s;
}

/** Intestazione e larghezze della scheda Mesi. */
function intestaMesi_(s) {
  s.getRange(1, 1, 1, MESI_COLS).setValues([MESI_HEAD])
    .setFontColor('#ffffff').setFontWeight('bold').setBackground('#24292f')
    .setHorizontalAlignment('center').setVerticalAlignment('middle').setWrap(true);
  s.setRowHeight(1, 48);
  [130, 64, 72, 92, 92, 92, 92, 100, 100, 100, 100, 92, 92, 92, 96, 96, 96, 96, 92, 64, 130].forEach((w, i) => s.setColumnWidth(i + 1, w));
}

/** Stile Primer chiaro: righe alterne, bordi tenui, formati dei numeri. */
function stileMesi_(s, need) {
  s.getBandings().forEach(b => b.remove());
  const all = s.getRange(1, 1, need, MESI_COLS);
  all.applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor('#24292f').setFirstRowColor('#ffffff').setSecondRowColor('#f6f8fa');
  all.setBorder(true, true, true, true, true, true, '#d1d9e0', SpreadsheetApp.BorderStyle.SOLID);
  const n = need - 1;
  s.getRange(2, 1, n, MESI_COLS).setFontColor('#24292f').setVerticalAlignment('middle');
  s.getRange(2, 1, n, 1).setNumberFormat('mmmm yyyy').setFontWeight('bold').setHorizontalAlignment('left');
  s.getRange(2, 2, n, 1).setNumberFormat('0').setHorizontalAlignment('center');
  s.getRange(2, 3, n, 1).setNumberFormat('0;-0;').setHorizontalAlignment('center').setFontColor('#9a6700').setFontWeight('bold');
  s.getRange(2, 4, n, 1).setNumberFormat('#,##0').setFontWeight('bold').setFontColor('#0969da');
  s.getRange(2, 5, n, 3).setNumberFormat('#,##0.0');
  s.getRange(2, 8, n, 1).setNumberFormat('#,##0').setFontWeight('bold').setFontColor('#1a7f37');
  s.getRange(2, 9, n, 3).setNumberFormat('#,##0.0');
  s.getRange(2, 12, n, 1).setNumberFormat('0.0" g"').setFontWeight('bold').setFontColor('#8250df').setHorizontalAlignment('center');
  s.getRange(2, 13, n, 1).setNumberFormat('0.0" kg"').setFontWeight('bold').setHorizontalAlignment('center');
  s.getRange(2, 14, n, 1).setNumberFormat('+0.0" kg";-0.0" kg";0.0" kg"').setHorizontalAlignment('center');
  s.getRange(2, 15, n, 1).setNumberFormat('#,##0');
  s.getRange(2, 16, n, 3).setNumberFormat('#,##0.0');
  s.getRange(2, 19, n, 1).setNumberFormat('#,##0" g"').setHorizontalAlignment('center');
  s.getRange(2, 20, n, 1).setNumberFormat('0').setHorizontalAlignment('center');
  s.getRange(2, 21, n, 1).setNumberFormat('dd/mm/yyyy hh:mm').setHorizontalAlignment('center');
}

/** Scheda Archivio: copia vuota del Diario (stesse colonne, bande, formati e convalide). */
function archivio_(crea) {
  const ss = ss_();
  let s = ss.getSheetByName(SH.ARCHIVIO);
  if (s || !crea) return s;
  s = sheet_(SH.DIARIO).copyTo(ss).setName(SH.ARCHIVIO);
  const last = s.getLastRow();
  if (last > 1) s.getRange(2, 1, last - 1, s.getMaxColumns()).clearContent();
  if (s.getMaxRows() > 2) s.deleteRows(3, s.getMaxRows() - 2); // intestazione + una riga di scorta
  return s;
}

function archivioRows_() {
  const s = archivio_(false);
  if (!s || s.getLastRow() < 2) return { sheet: s, rows: [] };
  return { sheet: s, rows: s.getRange(2, 1, s.getLastRow() - 1, DIARIO_COLS).getValues() };
}

/**
 * Righe dell'Archivio dalla data indicata in poi, leggendo solo la coda
 * della scheda (le righe sono in ordine di mese): il costo non cresce con gli anni.
 */
function archivioDal_(from) {
  const s = archivio_(false);
  if (!s) return [];
  let end = s.getLastRow();
  let out = [];
  while (end > 1) {
    const start = Math.max(2, end - ARCHIVIO_BLOCCO + 1);
    const block = s.getRange(start, 1, end - start + 1, DIARIO_COLS).getValues();
    out = block.concat(out);
    const first = cellDate_(block[0][0]);
    if (first && first < from) break;
    end = start - 1;
  }
  return out.filter(r => cellDate_(r[0]) >= from);
}

/** Ricalcola la riga di un mese già condensato (dopo una modifica a una voce archiviata). */
function ricalcolaMese_(k) {
  const mesi = mesiRows_();
  if (!mesi.byKey[k]) return;
  const rows = senzaDoppioni_(
    diarioRows_().rows.filter(r => rowMonth_(r) === k),
    archivioRows_().rows.filter(r => rowMonth_(r) === k));
  const st = statMese_(rows, stimeCtx_(), crPrima_(mesi.byKey, k));
  st.at = new Date();
  mesi.byKey[k] = st;
  scriviMesi_(mesi.byKey);
}

/** Mesi chiusi che hanno ancora righe nel Diario: { 'yyyy-MM': [indici delle righe] }. */
function daCondensare_(d, aperto) {
  const out = {};
  d.rows.forEach((r, i) => {
    if (!r[3] && !r[12]) return;
    const k = rowMonth_(r);
    if (!/^\d{4}-\d{2}$/.test(k) || k >= aperto) return;
    (out[k] = out[k] || []).push(i);
  });
  return out;
}

/**
 * Condensa i mesi chiusi. Idempotente: se si interrompe a metà, il giro
 * successivo riparte senza doppioni (le voci già archiviate si riconoscono dall'ID).
 */
function condensa_(now, prova) {
  const aperto = primoMeseAperto_(now);
  const d = diarioRows_();
  const gruppi = daCondensare_(d, aperto);
  const keys = Object.keys(gruppi).sort();
  const indici = [].concat.apply([], keys.map(k => gruppi[k])).sort((a, b) => a - b);
  const res = { aperto: aperto, mesi: keys, righe: indici.length };
  if (!keys.length || prova) return res;

  const mesi = mesiRows_();
  // 1) copia in Archivio le righe che non ci sono già
  const arch = archivio_(true);
  const giaArchiviati = {};
  if (arch.getLastRow() > 1) {
    arch.getRange(2, 13, arch.getLastRow() - 1, 1).getValues().forEach(r => { if (r[0]) giaArchiviati[String(r[0])] = true; });
  }
  const daCopiare = indici.filter(i => !d.rows[i][12] || !giaArchiviati[String(d.rows[i][12])]);
  blocchi_(daCopiare).forEach(b => {
    const target = arch.getLastRow() + 1;
    ensureRows_(arch, target + b.len - 1);
    // copyTo tra schede dello stesso file conserva valori e formati identici (date, ore)
    d.sheet.getRange(b.start + 2, 1, b.len, DIARIO_COLS).copyTo(arch.getRange(target, 1), { contentsOnly: true });
  });
  const extra = arch.getMaxRows() - arch.getLastRow() - 1;
  if (extra > 0) arch.deleteRows(arch.getLastRow() + 2, extra); // tieni solo una riga di scorta

  // 2) riepilogo in Mesi (se il mese c'era già, ricalcolo includendo le voci archiviate prima)
  const archRows = keys.some(k => mesi.byKey[k]) ? archivioRows_().rows : [];
  const ctx = stimeCtx_();
  keys.forEach(k => {
    const st = statMese_(senzaDoppioni_(gruppi[k].map(i => d.rows[i]), archRows.filter(r => rowMonth_(r) === k)), ctx,
      crPrima_(mesi.byKey, k));
    st.at = now;
    mesi.byKey[k] = st;
  });
  scriviMesi_(mesi.byKey);

  // 3) togli le righe dal Diario, dal basso verso l'alto
  const s = d.sheet;
  if (s.getMaxRows() - indici.length < 3) s.insertRowsAfter(s.getMaxRows() - 1, 10);
  blocchi_(indici).reverse().forEach(b => s.deleteRows(b.start + 2, b.len));
  return res;
}

/** Raggruppa indici ordinati in blocchi contigui: [{ start, len }]. */
function blocchi_(idx) {
  const out = [];
  idx.forEach(i => {
    const last = out[out.length - 1];
    if (last && last.start + last.len === i) last.len++;
    else out.push({ start: i, len: 1 });
  });
  return out;
}

/**
 * Se ci sono mesi chiusi ancora nel Diario, li condensa subito (rete di sicurezza
 * se il trigger non è installato). Restituisce il Diario aggiornato.
 */
function condensaSeServe_(now) {
  const d = diarioRows_();
  if (!Object.keys(daCondensare_(d, primoMeseAperto_(now))).length) return d; // caso normale: una sola lettura
  try {
    withLock_(() => condensa_(now, false));
  } catch (err) {
    console.error('Condensazione non riuscita: ' + err);
  }
  return diarioRows_();
}

/* ------------------------------------------------------------------ */
/* Peso (scheda Peso)                                                  */
/* ------------------------------------------------------------------ */
/*
 * Una riga per giorno, dalla più vecchia: A Data, B Peso (kg), C Vita (cm), D Nota (giorno anomalo),
 * E Tendenza (kg). La tendenza è una media mobile esponenziale al 10% al giorno (circa 10 giorni):
 * toglie le oscillazioni di acqua e sale. La calcola lo script (anche quando scrivi a mano nella
 * scheda, con onEdit); l'app fa lo stesso calcolo per i suoi grafici.
 */
const PESO_COLS = 5;
const PESO_ALFA = 0.1;      // peso della pesata nuova nella tendenza, per giorno trascorso
const PESO_LIM = { peso: [20, 400], vita: [30, 250] };

/** La scheda Peso; con crea = true la crea (subito dopo il Diario) se manca. */
function pesoSheet_(crea) {
  const ss = ss_();
  let s = ss.getSheetByName(SH.PESO);
  if (s || !crea) return s;
  s = ss.insertSheet(SH.PESO, sheet_(SH.DIARIO).getIndex());
  if (s.getMaxColumns() > PESO_COLS) s.deleteColumns(PESO_COLS + 1, s.getMaxColumns() - PESO_COLS);
  if (s.getMaxRows() > 200) s.deleteRows(201, s.getMaxRows() - 200);
  s.setHiddenGridlines(true);
  s.setFrozenRows(1);
  s.getRange(1, 1, 1, PESO_COLS).setValues([['Data', 'Peso (kg)', 'Vita (cm)', 'Nota', 'Tendenza (kg)']])
    .setFontColor('#ffffff').setFontWeight('bold').setBackground('#24292f').setVerticalAlignment('middle');
  s.setRowHeight(1, 30);
  [110, 90, 90, 260, 110].forEach((w, i) => s.setColumnWidth(i + 1, w));
  s.getRange(1, 1, s.getMaxRows(), PESO_COLS).applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor('#24292f').setFirstRowColor('#ffffff').setSecondRowColor('#f6f8fa');
  s.getRange(2, 1, s.getMaxRows() - 1, 1).setNumberFormat('dd/mm/yyyy');
  s.getRange(2, 2, s.getMaxRows() - 1, 2).setNumberFormat('0.0').setHorizontalAlignment('center');
  s.getRange(2, 5, s.getMaxRows() - 1, 1).setNumberFormat('0.00').setHorizontalAlignment('center').setFontColor('#1a7f37');
  s.getRange(1, 5).setNote('Calcolata dallo script: media mobile esponenziale del peso (10% al giorno). Non serve scriverla.');
  return s;
}

/** Valore numerico facoltativo dentro i limiti: null se vuoto, errore se fuori scala. */
function misura_(v, lim, nome) {
  if (v === '' || v === null || v === undefined) return null;
  const n = num_(v);
  if (!(n > 0)) return null;
  if (n < lim[0] || n > lim[1]) throw new Error(nome + ' fuori scala: ' + v);
  return Math.round(n * 100) / 100;
}

/** Righe della scheda Peso: [{ date, peso, vita, nota }] dalla più vecchia (le righe senza data valida restano fuori). */
function pesoRighe_(s) {
  s = s === undefined ? pesoSheet_(false) : s;
  if (!s || s.getLastRow() < 2) return [];
  const vuoto = v => v === '' || v === null || v === undefined;
  return s.getRange(2, 1, s.getLastRow() - 1, 4).getValues()
    .map((r, i) => ({ i: i, date: cellDate_(r[0]), peso: vuoto(r[1]) ? null : num_(r[1]) || null,
      vita: vuoto(r[2]) ? null : num_(r[2]) || null, nota: String(r[3] || '').trim() }))
    .filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.date) && (x.peso || x.vita || x.nota))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i));
}

/**
 * Tendenza del peso (stesso calcolo nell'app): tra due pesate distanti g giorni la nuova pesa 1 − 0,9^g,
 * così un buco di qualche giorno non falsa la media. Restituisce { 'yyyy-MM-dd': tendenza } per i giorni pesati.
 */
function tendenza_(righe) {
  const out = {};
  let t = null, prev = null;
  righe.forEach(r => {
    if (!r.peso) return;
    if (t === null) t = r.peso;
    else {
      const g = Math.max(1, Math.round((parseDate_(r.date) - parseDate_(prev)) / 86400000));
      t += (1 - Math.pow(1 - PESO_ALFA, g)) * (r.peso - t);
    }
    prev = r.date;
    out[r.date] = Math.round(t * 100) / 100;
  });
  return out;
}

/** Tutte le pesate per l'app: [{ date, peso, vita, nota }] dalla più vecchia, una per giorno. */
function pesi_() {
  const seen = {};
  const out = [];
  pesoRighe_().forEach(r => {
    const x = seen[r.date];
    if (x) { // due righe dello stesso giorno (scritte a mano): vince l'ultima per ogni campo
      if (r.peso) x.peso = r.peso;
      if (r.vita) x.vita = r.vita;
      if (r.nota) x.nota = r.nota;
      return;
    }
    seen[r.date] = { date: r.date, peso: r.peso, vita: r.vita, nota: r.nota };
    out.push(seen[r.date]);
  });
  return out;
}

/**
 * Salva peso, vita e nota di un giorno (sostituisce quello che c'era). Tutto vuoto = toglie il giorno.
 * Riscrive la scheda in ordine di data con la tendenza aggiornata, e le colonne del peso nei Mesi.
 */
function setPeso_(date, peso, vita, nota) {
  parseDate_(date);
  const rec = { date: date, peso: misura_(peso, PESO_LIM.peso, 'Peso'), vita: misura_(vita, PESO_LIM.vita, 'Vita'),
    nota: String(nota === null || nota === undefined ? '' : nota).trim().slice(0, 200) };
  const vuoto = !rec.peso && !rec.vita && !rec.nota;
  const s = pesoSheet_(!vuoto);
  if (!s) return { peso: null };
  const righe = pesi_().filter(r => r.date !== date);
  if (!vuoto) righe.push(rec);
  righe.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  scriviPesi_(s, righe);
  if (mesiRows_().sheet) scriviMesi_(mesiRows_().byKey); // peso medio e Δ dei mesi condensati
  return { peso: vuoto ? null : rec };
}

/** Riscrive A:E della scheda Peso (righe già in ordine), lasciando una riga di scorta in fondo. */
function scriviPesi_(s, righe) {
  const t = tendenza_(righe);
  const old = Math.max(s.getLastRow() - 1, 0);
  ensureRows_(s, righe.length + 2);
  if (old) s.getRange(2, 1, old, PESO_COLS).clearContent();
  if (righe.length) {
    s.getRange(2, 1, righe.length, PESO_COLS).setValues(righe.map(r => [parseDate_(r.date), r.peso || '', r.vita || '',
      txt_(r.nota), r.peso && t[r.date] !== undefined ? t[r.date] : '']));
  }
}

/** Ricalcola la colonna Tendenza senza spostare le righe (per le modifiche fatte a mano nella scheda). */
function ricalcolaTendenza_() {
  const s = pesoSheet_(false);
  if (!s || s.getLastRow() < 2) return;
  const n = s.getLastRow() - 1;
  const t = tendenza_(pesi_());
  const vals = s.getRange(2, 1, n, 2).getValues().map(r => {
    const k = cellDate_(r[0]);
    return [num_(r[1]) > 0 && t[k] !== undefined ? t[k] : ''];
  });
  s.getRange(2, 5, n, 1).setValues(vals);
}

/** Trigger semplice: se modifichi a mano la scheda Peso, la tendenza si aggiorna da sola. */
function onEdit(e) {
  try {
    if (e && e.range && e.range.getSheet().getName() === SH.PESO && e.range.getColumn() <= 4) ricalcolaTendenza_();
  } catch (err) {
    console.error('Tendenza non aggiornata: ' + err);
  }
}

/**
 * Peso nei mesi condensati: media delle pesate del mese e variazione della tendenza
 * (fine mese meno fine del mese prima, o la prima tendenza del mese se prima non c'era).
 * Restituisce { 'yyyy-MM': { media, delta } } solo per i mesi con almeno una pesata.
 */
function pesoMesi_(keys) {
  const righe = pesi_().filter(r => r.peso);
  if (!righe.length) return {};
  const t = tendenza_(righe);
  const out = {};
  keys.forEach(k => {
    const mese = righe.filter(r => r.date.slice(0, 7) === k);
    if (!mese.length) return;
    const prima = righe.filter(r => r.date.slice(0, 7) < k).pop();
    const fine = t[mese[mese.length - 1].date];
    const inizio = prima ? t[prima.date] : t[mese[0].date];
    out[k] = {
      media: round2_(mese.reduce((a, r) => a + r.peso, 0) / mese.length),
      delta: prima || mese.length > 1 ? round2_(fine - inizio) : '',
    };
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Alimenti e obiettivi                                                */
/* ------------------------------------------------------------------ */

function addFood_(f) {
  const nome = nome_(f.nome);
  const cat = catalog_();
  if (cat.byName[key_(nome)]) throw new Error('Esiste già un alimento chiamato "' + nome + '"');
  const qta = num_(f.qta) || 100;
  const l = num_(f.l);
  const sat = num_(f.sat);
  const row = [nome, qta, String(f.unita || 'g').trim(), num_(f.kcal), num_(f.p), num_(f.c), l,
    f.ins !== undefined && f.ins !== '' ? num_(f.ins) : round2_(Math.max(l - sat, 0)), sat,
    String(f.categoria || '').trim()];
  const s = sheet_(SH.ALIMENTI);
  let target = s.getLastRow() + 1;
  // l'ultima riga "piena" della colonna A (il filtro e le bande arrivano più in basso)
  const colA = s.getRange(2, 1, Math.max(s.getLastRow() - 1, 1), 1).getValues();
  for (let i = colA.length - 1; i >= 0; i--) {
    if (String(colA[i][0]).trim()) { target = i + 3; break; }
  }
  ensureRows_(s, target);
  s.getRange(target, 1, 1, 10).setValues([row.map((v, i) => ([0, 2, 9].indexOf(i) >= 0 ? txt_(v) : v))]);
  const passo = passo_(f.passo);
  if (passo) {
    colonnaPasso_(s);
    s.getRange(target, PASSO_COL.Alimenti).setValue(passo);
  }
  return { nome: nome, qta: qta, unita: row[2], kcal: row[3], p: row[4], c: row[5], l: row[6],
    ins: row[7], sat: row[8], categoria: row[9], tipo: 'alimento', passo: passo };
}

/**
 * Modifica un alimento della scheda Alimenti (le ricette passano da saveRecipe_).
 * f: { nome, qta, unita, kcal, p, c, l, sat, ins, categoria, passo }; i campi assenti restano come sono.
 * Se cambia il nome, aggiorna anche Ingredienti, preferiti, template, Diario e Archivio.
 * Le voci già nel Diario tengono i valori salvati.
 */
function updateFood_(nome, f) {
  const k = key_(nome);
  if (!k) throw new Error('Nome mancante');
  const cat = catalog_();
  const cur = cat.byName[k];
  if (!cur) throw new Error('"' + nome + '" non è negli Alimenti');
  if (cur.tipo === 'ricetta') throw new Error('Le ricette si modificano con "Modifica ricetta"');
  const nuovo = f.nome === undefined ? cur.nome : nome_(f.nome);
  if (key_(nuovo) !== k && cat.byName[key_(nuovo)]) throw new Error('Esiste già un alimento chiamato "' + nuovo + '"');

  const s = sheet_(SH.ALIMENTI);
  const colA = s.getRange(2, 1, s.getLastRow() - 1, 1).getValues();
  let rowNum = 0;
  for (let i = 0; i < colA.length; i++) if (key_(colA[i][0]) === k) { rowNum = i + 2; break; }
  if (!rowNum) throw new Error('"' + nome + '" non è negli Alimenti');
  const old = s.getRange(rowNum, 1, 1, 10).getValues()[0];
  const has = key => f[key] !== undefined && f[key] !== null && f[key] !== '';
  const val = (key, i) => (has(key) ? num_(f[key]) : num_(old[i]));
  const l = val('l', 6);
  const sat = val('sat', 8);
  s.getRange(rowNum, 1, 1, 7).setValues([[nuovo, val('qta', 1) || 100, txt_(has('unita') ? f.unita : old[2] || 'g'),
    val('kcal', 3), val('p', 4), val('c', 5), l]]);
  // Insaturi: se la cella ha una formula (=G-I) la lascio, si aggiorna da sola
  const ins = s.getRange(rowNum, 8);
  if (!ins.getFormula()) ins.setValue(has('ins') ? num_(f.ins) : round2_(Math.max(l - sat, 0)));
  s.getRange(rowNum, 9, 1, 2).setValues([[sat, txt_(f.categoria === undefined ? old[9] : f.categoria)]]);
  if (f.passo !== undefined) {
    const v = passo_(f.passo);
    if (v || s.getMaxColumns() >= PASSO_COL.Alimenti) s.getRange(rowNum, colonnaPasso_(s)).setValue(v === null ? '' : v);
  }
  const rinominate = nuovo !== cur.nome ? rinomina_(cur.nome, nuovo) : 0;
  SpreadsheetApp.flush();
  return { food: catalog_().byName[key_(nuovo)], vecchioNome: cur.nome, rinominate: rinominate };
}

/**
 * Sostituisce il nome di un alimento (o di una ricetta) ovunque sia citato per nome.
 * Restituisce quante celle ha cambiato. Gli ingredienti (Ingredienti B) solo per gli alimenti.
 */
function rinomina_(vecchio, nuovo, ricetta) {
  const dove = [
    [SH.DIARIO, 4, 2], [SH.ARCHIVIO, 4, 2],
    [SH.IMPOSTAZIONI, 7, 4], [SH.IMPOSTAZIONI, TPL_COL + 1, 4], // preferiti (G) e template (K)
  ];
  if (!ricetta) dove.push([SH.INGREDIENTI, 2, 2]);
  let n = 0;
  dove.forEach(([name, col, from]) => {
    const s = ss_().getSheetByName(name);
    if (!s || s.getLastRow() < from || s.getMaxColumns() < col) return;
    n += s.getRange(from, col, s.getLastRow() - from + 1, 1)
      .createTextFinder(vecchio).matchEntireCell(true).replaceAllWith(nuovo);
  });
  return n;
}

/* ------------------------------------------------------------------ */
/* Ricette                                                             */
/* ------------------------------------------------------------------ */

/** Ingredienti per ricetta: { chiave ricetta: [{ alimento, quantita }] } (Ingredienti A:C). */
function ingredienti_() {
  const out = {};
  const s = ss_().getSheetByName(SH.INGREDIENTI);
  if (!s || s.getLastRow() < 2) return out;
  s.getRange(2, 1, s.getLastRow() - 1, 3).getValues().forEach(r => {
    const k = key_(r[0]);
    const alimento = String(r[1] || '').trim();
    if (!k || !alimento) return;
    (out[k] = out[k] || []).push({ alimento: alimento, quantita: num_(r[2]) });
  });
  return out;
}

/**
 * Crea o modifica una ricetta.
 * nome: la ricetta da modificare (vuoto = nuova ricetta).
 * r: { nome, porzioni, passo, ingredienti: [{ alimento, quantita }] } (quantità della ricetta intera).
 * Scrive solo Ricette A, B, J e Ingredienti A:C: le colonne calcolate (ARRAYFORMULA) restano intatte.
 * Se cambia il nome lo aggiorna anche in Diario, Archivio, preferiti e template.
 */
function saveRecipe_(nome, r) {
  const cat = catalog_();
  const nuova = !key_(nome);
  const cur = nuova ? null : cat.byName[key_(nome)];
  if (!nuova && (!cur || cur.tipo !== 'ricetta')) throw new Error('"' + nome + '" non è tra le Ricette');
  const nuovo = nome_(r.nome === undefined ? (cur ? cur.nome : '') : r.nome);
  if ((nuova || key_(nuovo) !== key_(cur.nome)) && cat.byName[key_(nuovo)]) {
    throw new Error('Esiste già un alimento o una ricetta chiamata "' + nuovo + '"');
  }
  const porzioni = r.porzioni === undefined ? (cur ? cur.porzioni : 1) : num_(r.porzioni);
  if (!(porzioni > 0)) throw new Error('Le porzioni devono essere più di 0');
  const ingr = (r.ingredienti || [])
    .map(x => ({ alimento: String((x && x.alimento) || '').trim(), quantita: num_(x && x.quantita) }))
    .filter(x => x.alimento && x.quantita > 0);
  if (r.ingredienti !== undefined && !ingr.length) throw new Error('La ricetta deve avere almeno un ingrediente');

  // Ricette: riga esistente o nuova in fondo
  const rs = sheet_(SH.RICETTE);
  const colA = rs.getLastRow() > 1 ? rs.getRange(2, 1, rs.getLastRow() - 1, 1).getValues() : [];
  let row = 0;
  let lastFull = 1;
  colA.forEach((x, i) => {
    if (String(x[0]).trim()) lastFull = i + 2;
    if (!row && cur && key_(x[0]) === key_(cur.nome)) row = i + 2;
  });
  if (!row) { row = lastFull + 1; ensureRows_(rs, row); }
  rs.getRange(row, 1, 1, 2).setValues([[nuovo, porzioni]]);
  if (r.passo !== undefined) {
    const v = passo_(r.passo);
    if (v || rs.getMaxColumns() >= PASSO_COL.Ricette) rs.getRange(row, colonnaPasso_(rs)).setValue(v === null ? '' : v);
  }

  // Ingredienti: tolgo le righe della ricetta e metto le nuove al loro posto (o in fondo)
  const is = sheet_(SH.INGREDIENTI);
  const n0 = Math.max(is.getLastRow() - 1, 0);
  const old = n0 ? is.getRange(2, 1, n0, 3).getValues() : [];
  const kOld = cur ? key_(cur.nome) : null;
  if (r.ingredienti !== undefined || (cur && nuovo !== cur.nome)) {
    const mine = r.ingredienti !== undefined
      ? ingr.map(x => [nuovo, txt_(x.alimento), x.quantita])
      : old.filter(x => key_(x[0]) === kOld).map(x => [nuovo, txt_(x[1]), x[2]]);
    const rows = [];
    let placed = false;
    old.forEach(x => {
      if (kOld && key_(x[0]) === kOld) {
        if (!placed) { mine.forEach(m => rows.push(m)); placed = true; }
        return;
      }
      // righe delle altre ricette riscritte uguali (txt_: un nome con = resta testo)
      if (String(x[0]).trim() || String(x[1]).trim()) rows.push([txt_(x[0]), txt_(x[1]), x[2]]);
    });
    if (!placed) mine.forEach(m => rows.push(m));
    ensureRows_(is, rows.length + 1);
    if (n0) is.getRange(2, 1, n0, 3).clearContent();
    if (rows.length) is.getRange(2, 1, rows.length, 3).setValues(rows);
  }

  const rinominate = cur && nuovo !== cur.nome ? rinomina_(cur.nome, nuovo, true) : 0;
  SpreadsheetApp.flush();
  const food = catalog_().byName[key_(nuovo)];
  food.ingredienti = ingredienti_()[key_(nuovo)] || [];
  return { food: food, vecchioNome: cur ? cur.nome : null, rinominate: rinominate };
}

/**
 * Elimina un alimento o una ricetta.
 * Alimento: toglie la riga da Alimenti; nelle ricette che lo usano l'ingrediente resta e appare "mancante".
 * Ricetta: toglie la riga da Ricette (senza cancellare righe, per non perdere le ARRAYFORMULA della riga 2)
 * e i suoi ingredienti. In entrambi i casi lo toglie da preferiti e template; le voci del Diario restano.
 */
function deleteFood_(nome) {
  const cat = catalog_();
  const f = cat.byName[key_(nome)];
  if (!f) throw new Error('"' + nome + '" non è negli Alimenti né nelle Ricette');
  const k = key_(f.nome);
  const ingr = ingredienti_();
  let ricette = [];
  if (f.tipo === 'ricetta') {
    const rs = sheet_(SH.RICETTE);
    const n = rs.getLastRow() - 1;
    const hasJ = rs.getMaxColumns() >= PASSO_COL.Ricette;
    const ab = rs.getRange(2, 1, n, 2).getValues();
    const j = hasJ ? rs.getRange(2, PASSO_COL.Ricette, n, 1).getValues() : null;
    const keep = [];
    const keepJ = [];
    ab.forEach((r, i) => {
      if (key_(r[0]) === k || (!String(r[0]).trim() && !String(r[1]).trim())) return;
      keep.push([txt_(r[0]), r[1]]);
      if (j) keepJ.push(j[i]);
    });
    rs.getRange(2, 1, n, 2).clearContent();
    if (j) rs.getRange(2, PASSO_COL.Ricette, n, 1).clearContent();
    if (keep.length) {
      rs.getRange(2, 1, keep.length, 2).setValues(keep);
      if (j) rs.getRange(2, PASSO_COL.Ricette, keep.length, 1).setValues(keepJ);
    }
    const is = sheet_(SH.INGREDIENTI);
    const m = is.getLastRow() - 1;
    if (m > 0) {
      const rows = is.getRange(2, 1, m, 3).getValues()
        .filter(r => key_(r[0]) !== k && (String(r[0]).trim() || String(r[1]).trim()))
        .map(r => [txt_(r[0]), txt_(r[1]), r[2]]);
      is.getRange(2, 1, m, 3).clearContent();
      if (rows.length) is.getRange(2, 1, rows.length, 3).setValues(rows);
    }
  } else {
    const s = sheet_(SH.ALIMENTI);
    const colA = s.getRange(2, 1, s.getLastRow() - 1, 1).getValues();
    let row = 0;
    for (let i = 0; i < colA.length; i++) if (key_(colA[i][0]) === k) { row = i + 2; break; }
    if (!row) throw new Error('"' + nome + '" non è negli Alimenti');
    s.deleteRow(row);
    ricette = cat.foods.filter(x => x.tipo === 'ricetta' && (ingr[key_(x.nome)] || []).some(y => key_(y.alimento) === k))
      .map(x => x.nome);
  }
  const imp = togliDaImpostazioni_(k);
  SpreadsheetApp.flush();
  return { nome: f.nome, tipo: f.tipo, ricette: ricette, preferiti: imp.preferiti, template: imp.template };
}

/** Toglie un nome (chiave) da preferiti (F:H) e template (J:L). Restituisce quante righe ha tolto. */
function togliDaImpostazioni_(k) {
  const imp = sheet_(SH.IMPOSTAZIONI);
  let nPref = 0;
  const last = imp.getLastRow();
  if (last >= 4) {
    const pref = imp.getRange(4, 6, last - 3, 3).getValues();
    const keep = pref.filter(r => {
      if (key_(r[1]) === k) { nPref++; return false; }
      return String(r[0]).trim() || String(r[1]).trim() || String(r[2]).trim();
    });
    if (nPref) {
      imp.getRange(4, 6, last - 3, 3).clearContent();
      if (keep.length) imp.getRange(4, 6, keep.length, 3).setValues(keep.map(r => [txt_(r[0]), txt_(r[1]), r[2]]));
    }
  }
  const tpl = template_(imp);
  const rest = tpl.filter(t => key_(t.alimento) !== k);
  if (rest.length !== tpl.length) setTemplate_(rest);
  return { preferiti: nPref, template: tpl.length - rest.length };
}

/** Crea la colonna Passo se manca (fogli senza la colonna K in Alimenti o J in Ricette). */
function colonnaPasso_(s) {
  const col = PASSO_COL[s.getName()];
  if (s.getMaxColumns() < col) s.insertColumnsAfter(s.getMaxColumns(), col - s.getMaxColumns());
  const head = s.getRange(1, col);
  if (!String(head.getValue()).trim()) head.setValue('Passo');
  return col;
}

/**
 * Imposta il passo dei pulsanti − / + di un alimento o di una ricetta.
 * passo vuoto, 0 o non valido = torna al passo predefinito (cella vuota).
 */
function setPasso_(nome, passo) {
  const k = key_(nome);
  if (!k) throw new Error('Nome mancante');
  const v = passo_(passo);
  for (const name of [SH.ALIMENTI, SH.RICETTE]) {
    const s = sheet_(name);
    const last = s.getLastRow();
    if (last < 2) continue;
    const col = s.getRange(2, 1, last - 1, 1).getValues();
    for (let i = 0; i < col.length; i++) {
      if (key_(col[i][0]) !== k) continue;
      s.getRange(i + 2, colonnaPasso_(s)).setValue(v === null ? '' : v);
      return { nome: String(col[i][0]).trim(), passo: v };
    }
  }
  throw new Error('"' + nome + '" non è negli Alimenti né nelle Ricette');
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
