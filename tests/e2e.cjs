// Prova end-to-end: l'app vera in Chromium, collegata al vero Code.gs che gira su fogli simulati.
// node tests/e2e.cjs [cartella-screenshot]
const path = require('path');
const assert = require('assert');
const { Sheet, SS, contesto, d, righe } = require('./fake-sheets');
const { avvia, contatore } = require('./e2e-base.cjs');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.argv[2] || '';

/* ---------- dati simulati: 20 giorni di diario fino a oggi (il giorno cambia alle 5) ---------- */
const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
const oggi = new Date(); if (oggi.getHours() < 5) oggi.setDate(oggi.getDate() - 1);
const giorno = k => { const x = new Date(oggi); x.setDate(x.getDate() - k); return iso(x); };
const diario = [['Data', 'Ora', 'Pasto', 'Alimento', 'Quantità', 'Unità', 'Kcal', 'Proteine', 'Carboidrati', 'Lipidi', 'Insaturi', 'Saturi', 'ID', 'Ordine']];
for (let k = 20; k >= 0; k--) {
  diario.push([d(giorno(k)), '08:00', 'Colazione', 'Yogurt greco', 170, 'g', 99, 17, 6.1, 0.5, 0.3, 0.2, 'y' + k, 1]);
  diario.push([d(giorno(k)), '13:00', 'Pasto 1', 'Riso', 80 + k, 'g', 280 + 3.5 * k, 5.6, 61.6, 0.5, 0.3, 0.2, 'r' + k, 1]);
  diario.push([d(giorno(k)), '13:00', 'Pasto 1', 'Pollo', 150, 'g', 165, 34.5, 0, 2.3, 1.5, 0.8, 'p' + k, 2]);
  if (k % 6 === 0 && k) diario.push([d(giorno(k)), '20:00', 'Pasto 2', 'Stima pasto fuori', 1, 'porz', 800, 30, 80, 35, 20, 15, 's' + k, 1]);
}
const imp = Array.from({ length: 20 }, () => []);
['Colazione', 'Pasto 1', 'Pasto 2', 'Varie'].forEach((p, i) => { imp[8 + i][1] = p; });
const ob = Array.from({ length: 12 }, () => []);
for (let i = 0; i < 7; i++) ob[4 + i] = ['', ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'][i], 2000, 2400, 140, '', '', '', '', 80];
const fogli = {
  NUT: new SS('Nutrition Panel 2.0', {
    Diario: new Sheet('Diario', diario, 200),
    Alimenti: new Sheet('Alimenti', [
      ['Alimento', 'Q.tà rif.', 'Unità', 'Kcal', 'Proteine', 'Carboidrati', 'Lipidi', 'Insaturi', 'Saturi', 'Categoria', 'Passo'],
      ['Riso', 100, 'g', 350, 7, 77, 0.6, 0.4, 0.2, 'Cereali'],
      ['Pollo', 100, 'g', 110, 23, 0, 1.5, 1, 0.5, 'Carne'],
      ['Yogurt greco', 170, 'g', 99, 17, 6.1, 0.5, 0.3, 0.2, 'Latticini'],
      ['Stima pasto fuori', 1, 'porz', 800, 30, 80, 35, 20, 15, 'Stime'],
    ], 40),
    Ricette: new Sheet('Ricette', [['Ricetta', 'Porzioni', 'Kcal', 'P', 'C', 'L', 'Ins', 'Sat', '', 'Passo']], 20),
    Ingredienti: new Sheet('Ingredienti', [['Ricetta', 'Ingrediente', 'Quantità']], 20),
    Impostazioni: new Sheet('Impostazioni', imp, 40),
    Obiettivi: new Sheet('Obiettivi', ob, 12),
  }, 'Europe/Rome', 'NUT'),
};
const gs = contesto(fogli, { attivo: 'NUT' });
const sh = n => fogli.NUT.sheets[n];
const giorniFoglio = () => Object.fromEntries(righe(sh('Giorni')).map(r => [gs.cellDate_(r[0]), r.slice(1)]));

(async () => {
  const app = await avvia(ROOT, gs);
  const ok = contatore();
  const errori = [];
  for (const scheme of ['light', 'dark']) {
    const page = await app.pagina(scheme, { shots: Boolean(SHOTS) });
    await page.goto(app.base);
    await page.evaluate(([u]) => localStorage.setItem('np:cfg', JSON.stringify({ url: u, token: 'segreto' })), [app.SCRIPT_URL]);
    await page.reload();
    await page.waitForSelector('.entry[data-id="r0"]');
    await page.waitForFunction(() => !document.querySelector('#syncDot').classList.contains('pending'));
    const shot = async nome => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${nome}-${scheme}.png`) }); };
    await shot('oggi');
    if (scheme === 'light') {
      ok('app collegata: diario di oggi dal foglio');
      assert.notStrictEqual(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
      ok('nessun campo prende il fuoco da solo');

      // + su una voce: quantità +10 senza aprirla, nel foglio e nella scheda Giorni
      const kcalPrima = giorniFoglio()[giorno(0)][0];
      await page.click('.entry[data-id="r0"] .qb[data-d="1"]');
      await page.waitForFunction(() => !document.querySelector('#syncDot').classList.contains('pending'));
      await page.waitForTimeout(300);
      assert.strictEqual(righe(sh('Diario')).find(r => r[12] === 'r0')[4], 90);
      assert.strictEqual(giorniFoglio()[giorno(0)][0], kcalPrima + 35);
      ok('pulsante + nella lista: quantità nel Diario e totale del giorno nella scheda Giorni');

      // aggiunta dalla ricerca
      await page.click('#fab');
      await page.fill('#q', 'pollo');
      await page.click('.res[data-n="Pollo"]');
      await page.fill('#qty', '120');
      await page.click('#ok');
      await page.waitForFunction(() => !document.querySelector('#syncDot').classList.contains('pending'));
      await page.waitForTimeout(300);
      const nuove = righe(sh('Diario')).filter(r => gs.cellDate_(r[0]) === giorno(0) && r[3] === 'Pollo');
      assert.strictEqual(nuove.length, 2);
      assert.strictEqual(giorniFoglio()[giorno(0)][6], 4);
      ok('aggiunta dalla ricerca: voce nel Diario, voci del giorno aggiornate in Giorni');

      // offline: la modifica resta in coda e parte al ritorno della rete
      app.rete(false);
      await page.context().setOffline(true);
      await page.click('.entry[data-id="p0"] .qb[data-d="1"]');
      await page.waitForTimeout(400);
      assert.strictEqual(righe(sh('Diario')).find(r => r[12] === 'p0')[4], 150);
      app.rete(true);
      await page.context().setOffline(false);
      await page.waitForFunction(() => !document.querySelector('#syncDot').classList.contains('pending'), null, { timeout: 15000 });
      await page.waitForTimeout(300);
      assert.strictEqual(righe(sh('Diario')).find(r => r[12] === 'p0')[4], 160);
      ok('offline: la modifica resta in coda e arriva al foglio quando torna la rete');
    }
    await page.click('.tabbar button[data-view="history"]');
    await page.waitForSelector('#histChart svg, #histChart canvas, #histList .day, #histList > *');
    await page.waitForTimeout(400);
    await shot('storico');
    await page.click('.tabbar button[data-view="book"]');
    await page.waitForSelector('#bookList > *');
    await shot('ricettario');
    await page.click('.tabbar button[data-view="settings"]');
    await page.waitForSelector('#appVersion');
    await shot('impostazioni');
    if (scheme === 'light') ok('Storico, Ricettario e Impostazioni si aprono');
    errori.push(...page.errori);
  }
  assert.deepStrictEqual(errori, []);
  ok('nessun errore JavaScript');
  await app.chiudi();
  console.log(`\n${ok.totale()} controlli end-to-end superati`);
})().catch(e => { console.error(e); process.exit(1); });
