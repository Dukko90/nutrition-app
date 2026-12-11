// Finti fogli Google e servizi Apps Script per provare il codice .gs in Node.
// File comune alle tre app (nutrition-app, gym-app, health-app): tienilo uguale (vedi strumenti/comune.sh).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// I metodi di stile (colori, bordi, formati...) non contano nei test: restituiscono l'oggetto stesso.
const tollerante = obj => new Proxy(obj, {
  get(t, k) {
    if (k in t || typeof k === 'symbol') return t[k];
    return function () { return this; };
  },
});

/* ---------- finto foglio Google ---------- */
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); return tollerante(this); }
  getRow() { return this.r; }
  getColumn() { return this.c; }
  getNumRows() { return this.nr; }
  getNumColumns() { return this.nc; }
  getLastRow() { return this.r + this.nr - 1; }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const v = (this.sh.data[this.r - 1 + i] || [])[this.c - 1 + j];
        row.push(v === undefined || v === null ? '' : v);
      }
      out.push(row);
    }
    return out;
  }
  getValue() { return this.getValues()[0][0]; }
  getDisplayValues() { return this.getValues().map(r => r.map(String)); }
  setValues(vals) {
    if (vals.length !== this.nr || vals.some(r => r.length !== this.nc)) {
      throw new Error(`dimensioni sbagliate: ${vals.length}x${(vals[0] || []).length} in ${this.nr}x${this.nc}`);
    }
    if (this.r + this.nr - 1 > this.sh.maxRows) throw new Error('fuori griglia');
    vals.forEach((row, i) => row.forEach((v, j) => {
      const ri = this.r - 1 + i;
      while (this.sh.data.length <= ri) this.sh.data.push([]);
      this.sh.data[ri][this.c - 1 + j] = v; // un testo con l'apostrofo davanti resta com'è, per controllarlo
    }));
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  setFormula(f) { return this.setValue(f); }
  clearContent() { return this.setValues(Array.from({ length: this.nr }, () => Array(this.nc).fill(''))); }
  clear() { return this.clearContent(); }
  copyTo(dest) {
    const vals = this.getValues();
    dest.sh.getRange(dest.r, dest.c, vals.length, vals[0].length).setValues(vals);
    return this;
  }
  createTextFinder(text) {
    const range = this;
    let intera = false;
    return {
      matchEntireCell(v) { intera = v; return this; },
      matchCase() { return this; },
      findNext() {
        const vals = range.getValues();
        for (let i = 0; i < vals.length; i++) {
          for (let j = 0; j < vals[i].length; j++) {
            const s = String(vals[i][j]);
            if (intera ? s === String(text) : s.indexOf(String(text)) >= 0) return range.sh.getRange(range.r + i, range.c + j);
          }
        }
        return null;
      },
      replaceAllWith(nuovo) {
        const vals = range.getValues();
        let n = 0;
        const out = vals.map(r => r.map(v => {
          const s = String(v);
          if (intera ? s === String(text) : s.indexOf(String(text)) >= 0) { n++; return intera ? nuovo : s.split(String(text)).join(nuovo); }
          return v;
        }));
        range.setValues(out);
        return n;
      },
    };
  }
  applyRowBanding() { return tollerante({}); }
}
class Sheet {
  constructor(name, data, maxRows = 1000, maxCols = 26) {
    this.name = name; this.data = data.map(r => r.slice()); this.maxRows = Math.max(maxRows, this.data.length); this.maxCols = maxCols;
    Object.defineProperty(this, 'ss', { value: null, writable: true, enumerable: false }); // niente cicli in JSON
    return tollerante(this);
  }
  getName() { return this.name; }
  setName(n) {
    if (this.ss) { delete this.ss.sheets[this.name]; this.ss.sheets[n] = this; }
    this.name = n; return this;
  }
  getParent() { return this.ss; }
  getIndex() { return this.ss ? Object.keys(this.ss.sheets).indexOf(this.name) + 1 : 1; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some(v => v !== '' && v !== undefined && v !== null)) return i + 1;
    return 0;
  }
  getLastColumn() { return Math.max(0, ...this.data.map(r => r.length)); }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  getRange(r, c, nr = 1, nc = 1) {
    if (typeof r === 'string') {
      const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(r);
      const col = s => s.split('').reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0);
      const r1 = Number(m[2]), c1 = col(m[1]);
      return this.getRange(r1, c1, m[3] ? Number(m[4]) - r1 + 1 : 1, m[3] ? col(m[3]) - c1 + 1 : 1);
    }
    if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error(`intervallo non valido ${r},${c},${nr},${nc}`);
    if (r + nr - 1 > this.maxRows) throw new Error('fuori griglia: riga ' + (r + nr - 1) + ' di ' + this.maxRows + ' in ' + this.name);
    if (c + nc - 1 > this.maxCols) throw new Error('fuori griglia: colonna ' + (c + nc - 1) + ' di ' + this.maxCols + ' in ' + this.name);
    return new Range(this, r, c, nr, nc);
  }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  deleteRow(r) { return this.deleteRows(r, 1); }
  deleteRows(r, n) {
    if (r + n - 1 > this.maxRows) throw new Error('righe inesistenti');
    this.data.splice(r - 1, n); this.maxRows -= n; return this;
  }
  insertRowBefore(r) { return this.insertRowsBefore(r, 1); }
  insertRowsBefore(r, n) { if (this.data.length >= r) this.data.splice(r - 1, 0, ...Array.from({ length: n }, () => [])); this.maxRows += n; return this; }
  insertRowsAfter(r, n) { if (this.data.length > r) this.data.splice(r, 0, ...Array.from({ length: n }, () => [])); this.maxRows += n; return this; }
  insertColumnsAfter(c, n) { this.maxCols += n; return this; }
  deleteColumns(c, n) { this.data.forEach(r => r.splice(c - 1, n)); this.maxCols -= n; return this; }
  copyTo(ss) {
    const s = new Sheet('Copia di ' + this.name, this.data, this.maxRows, this.maxCols);
    s.ss = ss; ss.sheets[s.name] = s; return s;
  }
  getBandings() { return []; }
  getConditionalFormatRules() { return []; }
  getFrozenRows() { return 0; }
}
class SS {
  constructor(name, sheets, tz = 'Europe/Rome', id = name) {
    this.name = name; this.sheets = sheets; this.tz = tz; this.id = id;
    Object.values(sheets).forEach(s => { s.ss = this; });
    return tollerante(this);
  }
  getSheetByName(n) { return this.sheets[n] || null; }
  getSheets() { return Object.values(this.sheets); }
  getName() { return this.name; }
  getId() { return this.id; }
  getSpreadsheetTimeZone() { return this.tz; }
  insertSheet(name) {
    if (this.sheets[name]) throw new Error('esiste già ' + name);
    const s = new Sheet(name, [], 1000, 26); s.ss = this; this.sheets[name] = s; return s;
  }
}
const pad = n => ('0' + n).slice(-2);
const d = s => { const [y, m, g] = s.split('-').map(Number); return new Date(y, m - 1, g); };
const t = hhmm => { const [h, m] = hhmm.split(':').map(Number); return new Date(1899, 11, 30, h, m); };
/** Le righe con almeno un valore, senza l'intestazione. */
const righe = sh => sh.data.slice(1).filter(r => (r || []).some(v => v !== '' && v !== undefined && v !== null));

/**
 * Carica tutti i file .gs di apps-script in un contesto con i servizi simulati.
 * fogli: { <id>: SS }; attivo = id del foglio a cui è legato lo script.
 */
function contesto(fogli, { attivo = 'turbo', dir = path.join(__dirname, '../apps-script'), adesso } = {}) {
  const props = { TOKEN: 'segreto' };
  const triggers = [];
  let uuid = 0;
  const cache = {};
  const RealDate = Date;
  // adesso: data finta (per le prove che dipendono dal giorno), come funzione che restituisce un Date
  const FakeDate = adesso ? class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(adesso().getTime()); }
    static now() { return adesso().getTime(); }
    static [Symbol.hasInstance](x) { return x instanceof RealDate; } // le date dei fogli finti sono Date veri
  } : RealDate;
  const ctx = {
    console, Date: FakeDate, JSON, Object, Array, Math, Number, String, RegExp, Error, Boolean, isFinite, parseFloat, parseInt,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => fogli[attivo],
      openById: id => { if (!fogli[id]) throw new Error('non trovato'); return fogli[id]; },
      flush() {},
      BandingTheme: { LIGHT_GREY: 'LIGHT_GREY' },
      BorderStyle: { SOLID: 'SOLID' },
      CopyPasteType: { PASTE_FORMAT: 'f', PASTE_DATA_VALIDATION: 'v', PASTE_VALUES: 'x' },
      WrapStrategy: { CLIP: 'CLIP' },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in props ? props[k] : null),
        setProperty(k, v) { props[k] = String(v); return this; },
        deleteProperty(k) { delete props[k]; return this; },
      }),
    },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: tr => { triggers.splice(triggers.indexOf(tr), 1); },
      newTrigger: fn => {
        const b = tollerante({ create() { const tr = { getHandlerFunction: () => fn }; triggers.push(tr); return tr; } });
        return b;
      },
      WeekDay: { SUNDAY: 'SUNDAY', MONDAY: 'MONDAY' },
    },
    ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
    Utilities: {
      formatDate(date, tz, fmt) {
        const y = date.getFullYear(), m = pad(date.getMonth() + 1), g = pad(date.getDate());
        const H = pad(date.getHours()), Mi = pad(date.getMinutes());
        return fmt.replace('yyyy', y).replace('MM', m).replace('dd', g).replace('HH', H).replace('mm', Mi).replace(/'/g, '');
      },
      getUuid: () => 'uuid-' + (++uuid),
      sleep() {},
    },
    Logger: { log() {} },
  };
  vm.createContext(ctx);
  fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort().forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
  });
  ctx.__props = props;
  ctx.__triggers = triggers;
  return ctx;
}

module.exports = { Range, Sheet, SS, contesto, d, t, righe };
