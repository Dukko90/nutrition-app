// Test del backend con fogli simulati: node tests/backend.test.js
const assert = require('assert');
const { Sheet, SS, contesto, d, righe } = require('./fake-sheets');

const HEAD_DIARIO = ['Data', 'Ora', 'Pasto', 'Alimento', 'Quantità', 'Unità', 'Kcal', 'Proteine', 'Carboidrati', 'Lipidi', 'Insaturi', 'Saturi', 'ID', 'Ordine'];

/** Un Nutrition Panel minimo: alimenti, una ricetta, i pasti in Impostazioni B9. */
function foglio() {
  const imp = [];
  for (let i = 0; i < 20; i++) imp.push([]);
  ['Colazione', 'Pasto 1', 'Pasto 2'].forEach((p, i) => { imp[8 + i][1] = p; });
  return new SS('Nutrition Panel 2.0', {
    Diario: new Sheet('Diario', [HEAD_DIARIO], 60),
    Alimenti: new Sheet('Alimenti', [
      ['Alimento', 'Q.tà rif.', 'Unità', 'Kcal', 'Proteine', 'Carboidrati', 'Lipidi', 'Insaturi', 'Saturi', 'Categoria', 'Passo'],
      ['Riso', 100, 'g', 350, 7, 77, 0.6, 0.4, 0.2, 'Cereali'],
      ['Pollo', 100, 'g', 110, 23, 0, 1.5, 1, 0.5, 'Carne'],
      ['Creatina', 1, 'g', 0, 0, 0, 0, 0, 0, 'Integratori'],
      ['Stima pasto fuori', 1, 'porz', 800, 30, 80, 35, 20, 15, 'Stime'],
    ], 40),
    Ricette: new Sheet('Ricette', [['Ricetta', 'Porzioni', 'Kcal', 'P', 'C', 'L', 'Ins', 'Sat', '', 'Passo']], 20),
    Ingredienti: new Sheet('Ingredienti', [['Ricetta', 'Ingrediente', 'Quantità']], 20),
    Impostazioni: new Sheet('Impostazioni', imp, 40),
  });
}

let n = 0;
const prova = (nome, fn) => { fn(); n++; console.log('ok  ' + nome); };

function nuovo(adesso) {
  const f = { NUT: foglio() };
  const ctx = contesto(f, { attivo: 'NUT', adesso: adesso && (() => new Date(adesso)) });
  const call = req => {
    const r = ctx.handle_(Object.assign({ token: 'segreto' }, req));
    return JSON.parse(r.s);
  };
  return { f, ctx, call, sh: name => f.NUT.sheets[name] };
}
const voce = (id, date, alimento, quantita, pasto = 'Pasto 1') => ({ id, date, alimento, quantita, pasto });
/** Le righe di Giorni come { data: [kcal, p, c, l, stimato, creatina, voci] }. */
const giorni = (x, gs) => Object.fromEntries(righe(x.sh('Giorni')).map(r => [gs.cellDate_(r[0]), r.slice(1)]));

/* ---------- token e scritture di base ---------- */
{
  const x = nuovo();
  prova('token sbagliato: errore da riprovare, nessuna scrittura', () => {
    const r = JSON.parse(x.ctx.handle_({ token: 'no', action: 'add', entries: [voce('a', '2026-12-01', 'Riso', 80)] }).s);
    assert.strictEqual(r.ok, false); assert.strictEqual(r.retry, true);
    assert.strictEqual(righe(x.sh('Diario')).length, 0);
  });

  prova('add calcola i valori dal catalogo e scrive il Diario', () => {
    const r = x.call({ action: 'add', entries: [voce('a', '2026-12-01', 'riso', 80), voce('b', '2026-12-01', 'Pollo', 150, 'Pasto 2')] });
    assert.ok(r.ok, r.error);
    assert.strictEqual(r.entries[0].alimento, 'Riso'); assert.strictEqual(r.entries[0].kcal, 280);
    assert.strictEqual(righe(x.sh('Diario')).length, 2);
  });

  prova('stessa voce rimandata dalla coda offline: nessun doppione', () => {
    x.call({ action: 'add', entries: [voce('a', '2026-12-01', 'Riso', 80)] });
    assert.strictEqual(righe(x.sh('Diario')).length, 2);
  });

  prova('Giorni: creata alla prima scrittura con i totali del giorno', () => {
    const g = giorni(x, x.ctx);
    assert.deepStrictEqual(g['2026-12-01'], [445, 40.1, 61.6, 2.73, '', 0, 2]);
  });

  prova('Giorni: modifica di quantità aggiorna il giorno', () => {
    assert.ok(x.call({ action: 'update', id: 'a', quantita: 100 }).ok);
    assert.strictEqual(giorni(x, x.ctx)['2026-12-01'][0], 515);
  });

  prova('Giorni: creatina in grammi, giorni nuovi in ordine di data', () => {
    x.call({ action: 'add', entries: [voce('c', '2026-12-03', 'Creatina', 5), voce('d', '2026-11-30', 'Pollo', 100)] });
    const g = giorni(x, x.ctx);
    assert.deepStrictEqual(Object.keys(g), ['2026-11-30', '2026-12-01', '2026-12-03']);
    assert.strictEqual(g['2026-12-03'][5], 5);
  });

  prova('Giorni: una voce di categoria Stime rende il giorno stimato', () => {
    x.call({ action: 'add', entries: [voce('e', '2026-12-03', 'Stima pasto fuori', 1)] });
    assert.strictEqual(giorni(x, x.ctx)['2026-12-03'][4], 'sì');
  });

  prova('Giorni: segnato a mano "no" vince sull\'automatico, poi torna automatico', () => {
    assert.ok(x.call({ action: 'setStimato', date: '2026-12-03', stimato: false }).ok);
    assert.strictEqual(giorni(x, x.ctx)['2026-12-03'][4], '');
    x.call({ action: 'setStimato', date: '2026-12-03', stimato: null });
    assert.strictEqual(giorni(x, x.ctx)['2026-12-03'][4], 'sì');
  });

  prova('Giorni: eliminando l\'ultima voce di un giorno la riga sparisce', () => {
    assert.ok(x.call({ action: 'delete', id: 'd' }).ok);
    assert.ok(!giorni(x, x.ctx)['2026-11-30']);
    assert.strictEqual(x.call({ action: 'delete', id: 'd' }).deleted, false, 'già eliminata');
  });

  prova('Giorni: cambiare categoria a un alimento ricalcola i giorni stimati', () => {
    assert.ok(x.call({ action: 'updateFood', nome: 'Stima pasto fuori', food: { categoria: 'Ricette varie' } }).ok);
    assert.strictEqual(giorni(x, x.ctx)['2026-12-03'][4], '');
    x.call({ action: 'updateFood', nome: 'Stima pasto fuori', food: { categoria: 'Stime' } });
    assert.strictEqual(giorni(x, x.ctx)['2026-12-03'][4], 'sì');
  });

  prova('Giorni: una modifica a mano nel foglio entra con la ricostruzione del mattino', () => {
    x.sh('Diario').data[1][6] = 1000; // kcal della prima voce cambiate a mano
    x.ctx.condensaMesi();
    assert.strictEqual(giorni(x, x.ctx)['2026-12-01'][0], 1165);
  });

  prova('testo che sembra una formula: scritto come testo', () => {
    x.call({ action: 'add', entries: [{ id: 'f', date: '2026-12-01', alimento: '=cosa', quantita: 1, pasto: 'Pasto 1', kcal: 10 }] });
    assert.ok(righe(x.sh('Diario')).some(r => r[3] === "'=cosa"));
  });

  prova('data non valida rifiutata senza scrivere', () => {
    const prima = righe(x.sh('Diario')).length;
    assert.strictEqual(x.call({ action: 'add', entries: [voce('g', '31/12', 'Riso', 10)] }).ok, false);
    assert.strictEqual(righe(x.sh('Diario')).length, prima);
  });
}

/* ---------- bootstrap ---------- */
{
  const x = nuovo();
  x.sh('Diario').data.push([d('2026-12-02'), '', 'Pasto 1', 'Riso', 100, 'g', 350, 7, 77, 0.6, 0.4, 0.2, 'z1', 1]);
  prova('bootstrap su un foglio senza Giorni: la crea dal Diario', () => {
    const r = x.call({ action: 'bootstrap' });
    assert.ok(r.ok, r.error);
    assert.deepStrictEqual(r.pasti, ['Colazione', 'Pasto 1', 'Pasto 2']);
    assert.strictEqual(giorni(x, x.ctx)['2026-12-02'][0], 350);
  });
}

/* ---------- condensazione ---------- */
{
  const x = nuovo('2026-12-16T10:00:00');
  const D = x.sh('Diario').data;
  D.push([d('2026-11-10'), '', 'Pasto 1', 'Riso', 100, 'g', 350, 7, 77, 0.6, 0.4, 0.2, 'n1', 1]);
  D.push([d('2026-11-10'), '', 'Pasto 2', 'Stima pasto fuori', 1, 'porz', 800, 30, 80, 35, 20, 15, 'n2', 1]);
  D.push([d('2026-11-11'), '', 'Pasto 1', 'Pollo', 200, 'g', 220, 46, 0, 3, 2, 1, 'n3', 1]);
  D.push([d('2026-12-02'), '', 'Pasto 1', 'Riso', 50, 'g', 175, 3.5, 38.5, 0.3, 0.2, 0.1, 'd1', 1]);
  prova('dal 15 il mese scorso va in Archivio e Mesi; Giorni non cambia', () => {
    x.ctx.ricostruisciGiorni_();
    const prima = JSON.stringify(giorni(x, x.ctx));
    const r = x.ctx.condensaMesi();
    assert.deepStrictEqual(r.mesi, ['2026-11']);
    assert.strictEqual(righe(x.sh('Diario')).length, 1);
    assert.strictEqual(righe(x.sh('Archivio')).length, 3);
    assert.strictEqual(righe(x.sh('Mesi')).length, 1);
    assert.strictEqual(JSON.stringify(giorni(x, x.ctx)), prima);
    assert.strictEqual(giorni(x, x.ctx)['2026-11-10'][4], 'sì');
  });
  prova('voce archiviata modificata: aggiornati Mesi e Giorni', () => {
    assert.ok(x.call({ action: 'update', id: 'n3', quantita: 100 }).ok);
    assert.strictEqual(giorni(x, x.ctx)['2026-11-11'][0], 110);
    assert.strictEqual(righe(x.sh('Archivio')).find(r => r[12] === 'n3')[6], 110);
  });
  prova('voce archiviata eliminata: il giorno sparisce da Giorni', () => {
    assert.ok(x.call({ action: 'delete', id: 'n3' }).ok);
    assert.ok(!giorni(x, x.ctx)['2026-11-11']);
  });
  prova('una seconda condensazione non crea doppioni', () => {
    x.ctx.condensaMesi();
    assert.strictEqual(righe(x.sh('Archivio')).length, 2);
    assert.strictEqual(Object.keys(giorni(x, x.ctx)).length, 2);
  });
  prova('storico: giorni sciolti e mesi condensati', () => {
    const r = x.call({ action: 'history', days: 40, end: '2026-12-16' });
    assert.ok(r.ok, r.error);
    assert.strictEqual(r.mesi.length, 1); assert.strictEqual(r.mesi[0].mese, '2026-11');
    assert.strictEqual(r.days.find(g => g.date === '2026-11-10').stimato, true);
  });
}

console.log(`\n${n} controlli superati`);
