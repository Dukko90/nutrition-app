// Base comune delle prove end-to-end: l'app vera in Chromium (Brave se c'è), collegata al vero codice .gs
// che gira su fogli simulati. File comune alle tre app: tienilo uguale (vedi strumenti/comune.sh).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const SCRIPT_URL = 'https://script.google.com/macros/s/finto/exec';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

/**
 * root: cartella dell'app; gs: contesto di contesto() da fake-sheets.
 * Restituisce { base, pagina(scheme), rete(on), chiamate, chiudi }.
 */
async function avvia(root, gs) {
  const server = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!p.startsWith(root) || !fs.existsSync(p)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
    res.end(fs.readFileSync(p));
  });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}/`;
  const exe = process.env.CHROME || ['/usr/bin/brave', '/usr/bin/chromium'].find(f => fs.existsSync(f));
  const browser = await chromium.launch({ executablePath: exe });
  const stato = { rete: true, chiamate: [] };
  async function pagina(scheme, { shots = false } = {}) {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: shots ? 2 : 1, colorScheme: scheme, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    page.errori = [];
    page.on('pageerror', e => page.errori.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) page.errori.push(m.text()); });
    await page.route(SCRIPT_URL, async route => {
      if (!stato.rete) { await route.abort('internetdisconnected'); return; }
      const body = JSON.parse(route.request().postData());
      stato.chiamate.push(body.action);
      const r = gs.handle_(body);
      await route.fulfill({ status: 200, contentType: 'application/json', body: r && typeof r.s === 'string' ? r.s : JSON.stringify(r) });
    });
    // le richieste verso altri siti (es. Open Food Facts) non escono
    await page.route(u => !u.href.startsWith(base) && u.href !== SCRIPT_URL, route => route.abort());
    return page;
  }
  return {
    base, pagina, SCRIPT_URL, chiamate: stato.chiamate,
    rete(on) { stato.rete = on; },
    async chiudi() { await browser.close(); server.close(); },
  };
}

/** Contatore dei controlli: ok('messaggio'). */
function contatore() {
  let n = 0;
  const ok = msg => { n++; console.log('ok  ' + msg); };
  ok.totale = () => n;
  return ok;
}

module.exports = { avvia, contatore, SCRIPT_URL };
