/**
 * Comune.gs - codice condiviso dai backend delle tre app (Nutrition Panel, Gym Tracker, Turboanalisi).
 *
 * Il file è identico nei tre repository: si cambia in uno e si ricopia negli altri
 * (strumenti/comune.sh controlla che le copie siano uguali e le allinea).
 * Ogni app definisce nel suo Code.gs: handle_(req), fmtDate_(d), key_(nome), BACKUP e,
 * se ha la scheda Giorni, GIORNI = { NOME, HEAD, LARGHEZZE, formati(s, righe) }.
 */

/* ------------------------------------------------------------------ */
/* Token di accesso (dall'editor)                                      */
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

/* ------------------------------------------------------------------ */
/* Richieste                                                           */
/* ------------------------------------------------------------------ */

/** Solo POST: così il token non finisce mai in un URL. */
function doGet() {
  return json_({ ok: false, error: 'Usa una richiesta POST' });
}

function doPost(e) {
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'JSON non valido' });
  }
  const r = handle_(body);
  return r && typeof r.setMimeType === 'function' ? r : json_(r);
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

/** Esegue fn con il foglio bloccato per le altre richieste; se resta occupato, errore da riprovare. */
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

/* ------------------------------------------------------------------ */
/* Fogli e valori                                                      */
/* ------------------------------------------------------------------ */

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  const s = ss_().getSheetByName(name);
  if (!s) throw new Error('Scheda mancante: ' + name);
  return s;
}

/**
 * Numero da una cella o da un campo; vuoto o non valido = null. Punto decimale e virgole delle
 * migliaia (1,250.5); una virgola da sola vale come decimale (42,5 = 42.5).
 */
function numOrNull_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const s = String(v).trim();
  const n = typeof v === 'number' ? v : Number(/^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.'));
  return isFinite(n) ? n : null;
}

/** Come numOrNull_, ma vuoto o non valido = 0. */
function num_(v) {
  return numOrNull_(v) || 0;
}

/**
 * Testo da scrivere in una cella (al massimo 500 caratteri): se comincia con = + - @ il foglio
 * lo leggerebbe come formula, quindi lo forzo a testo con l'apostrofo, che non fa parte del valore.
 */
function txt_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim().slice(0, 500);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/** 'yyyy-MM-dd' → Date a mezzanotte; errore se non è una data. */
function parseDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw new Error('Data non valida: ' + s);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Data di una cella come yyyy-MM-dd (anche se scritta a mano come 27/11/2026). */
function cellDate_(v) {
  if (v instanceof Date) return fmtDate_(v);
  if (typeof v === 'string') {
    const it = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
    if (it) return it[3] + '-' + ('0' + it[2]).slice(-2) + '-' + ('0' + it[1]).slice(-2);
    return v.trim();
  }
  return '';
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

/* ------------------------------------------------------------------ */
/* Backup settimanale                                                  */
/* ------------------------------------------------------------------ */
/*
 * BACKUP = { CARTELLA, PREFISSO, TENERE, GIORNO, ORA, PROP } nel Code.gs di ogni app.
 * La copia si chiama PREFISSO + aaaa-mm-gg e va nella cartella CARTELLA accanto al foglio.
 * Si tengono le ultime TENERE copie; una copia rinominata a mano non viene mai cestinata.
 */

/** Lanciata dal trigger settimanale (o a mano): aspetta le scritture in corso e copia il foglio. */
function backupFoglio() {
  const lock = LockService.getScriptLock();
  let preso = false;
  try { lock.waitLock(60000); preso = true; } catch (err) { /* meglio un backup che nessuno */ }
  let r;
  try {
    r = copiaBackup_();
  } finally {
    if (preso) lock.releaseLock();
  }
  Logger.log('Backup creato: ' + r.nome + ' (' + r.url + '). Copie tenute: ' + r.tenute +
    (r.cestinate.length ? '; nel cestino: ' + r.cestinate.join(', ') : '') + '.');
  return r;
}

/** Copia il foglio nella cartella dei backup e cestina le copie in più (senza prendere il lock). */
function copiaBackup_() {
  const ss = ss_();
  const cartella = cartellaBackup_(ss);
  const nome = BACKUP.PREFISSO + fmtDate_(new Date());
  SpreadsheetApp.flush();
  const copia = DriveApp.getFileById(ss.getId()).makeCopy(nome, cartella);
  const r = ruotaBackup_(cartella, copia, nome);
  return { nome: nome, url: copia.getUrl(), cartella: cartella.getUrl(), tenute: r.tenute, cestinate: r.cestinate };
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
  return { tenute: Math.min(altre.length - cestinate.length + 1, BACKUP.TENERE), cestinate: cestinate };
}

/* ------------------------------------------------------------------ */
/* Scheda Giorni: una riga per giorno, dal più vecchio                 */
/* ------------------------------------------------------------------ */
/*
 * Nutrition e palestra la scrivono per Turboanalisi, che la legge cercando le colonne per
 * intestazione; Turboanalisi ci ricopia i giorni delle altre due. La prima colonna è la data.
 */

/** Scrive tutte le righe della scheda Giorni (senza intestazione), creandola se manca. */
function scriviGiorni_(rows) {
  const n = GIORNI.HEAD.length;
  const s = ss_().getSheetByName(GIORNI.NOME) || creaGiorni_();
  const need = 1 + rows.length;
  const max = s.getMaxRows();
  // righe nuove inserite prima dell'ultima: bande e formati si allargano da soli
  if (max < need + 1) s.insertRowsAfter(max - 1, need + 50 - max);
  const vecchie = Math.max(s.getLastRow() - 1, 0);
  if (vecchie > rows.length) s.getRange(rows.length + 2, 1, vecchie - rows.length, n).clearContent();
  if (rows.length) s.getRange(2, 1, rows.length, n).setValues(rows);
  // niente troppe righe vuote in fondo (ne restano 10)
  if (s.getMaxRows() > need + 60) s.deleteRows(need + 11, s.getMaxRows() - need - 10);
}

/**
 * Aggiorna in Giorni i giorni indicati (keys, 'yyyy-MM-dd'): per[k] = riga nuova, assente = giorno da togliere.
 * Se tutti i giorni ci sono già e restano, riscrive solo quelle righe; altrimenti l'intera scheda in ordine.
 */
function aggiornaRigheGiorni_(per, keys) {
  const n = GIORNI.HEAD.length;
  const s = ss_().getSheetByName(GIORNI.NOME);
  const last = s ? s.getLastRow() : 0;
  const vals = last > 1 ? s.getRange(2, 1, last - 1, n).getValues() : [];
  const dove = {};
  vals.forEach((r, i) => { dove[cellDate_(r[0])] = i + 2; });
  if (s && keys.every(k => dove[k] && per[k])) {
    keys.forEach(k => s.getRange(dove[k], 1, 1, n).setValues([per[k]]));
    return;
  }
  const tutte = {};
  vals.forEach(r => { const k = cellDate_(r[0]); if (/^\d{4}-\d{2}-\d{2}$/.test(k)) tutte[k] = r; });
  keys.forEach(k => { if (per[k]) tutte[k] = per[k]; else delete tutte[k]; });
  scriviGiorni_(Object.keys(tutte).sort().map(k => tutte[k]));
}

/** Crea la scheda Giorni in fondo al foglio, nello stile Primer delle altre schede. */
function creaGiorni_() {
  const n = GIORNI.HEAD.length;
  const ss = ss_();
  const s = ss.insertSheet(GIORNI.NOME, ss.getSheets().length);
  if (s.getMaxColumns() > n) s.deleteColumns(n + 1, s.getMaxColumns() - n);
  if (s.getMaxRows() > 400) s.deleteRows(401, s.getMaxRows() - 400);
  s.setHiddenGridlines(true);
  s.setFrozenRows(1);
  s.getRange(1, 1, 1, n).setValues([GIORNI.HEAD])
    .setFontColor('#ffffff').setFontWeight('bold').setBackground('#24292f')
    .setHorizontalAlignment('center').setVerticalAlignment('middle').setWrap(true);
  s.setRowHeight(1, 36);
  GIORNI.LARGHEZZE.forEach((w, i) => s.setColumnWidth(i + 1, w));
  s.getRange(1, 1, s.getMaxRows(), n).applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor('#24292f').setFirstRowColor('#ffffff').setSecondRowColor('#f6f8fa');
  const righe = s.getMaxRows() - 1;
  s.getRange(2, 1, righe, n).setFontColor('#24292f').setHorizontalAlignment('center');
  s.getRange(2, 1, righe, 1).setNumberFormat('dd/mm/yyyy').setFontWeight('bold');
  GIORNI.formati(s, righe);
  return s;
}
