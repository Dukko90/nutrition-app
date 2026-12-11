// comune.js - funzioni dell'interfaccia condivise dalle tre app (Nutrition Panel, Gym Tracker, Turboanalisi).
// Il file è identico nei tre repository: si cambia in uno e si ricopia negli altri
// (strumenti/comune.sh controlla che le copie siano uguali e le allinea).
// Qui solo funzioni che non dipendono dallo stato di un'app.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const pausa = ms => new Promise(r => { setTimeout(r, ms); });

/* ---------- salvataggio locale ---------- */

/** Stato in localStorage con un prefisso per app (np:, gt:, ta:). Se lo spazio manca, non si rompe nulla. */
export function creaStore(ns) {
  return {
    get(k, d) { try { const v = localStorage.getItem(ns + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(ns + k, JSON.stringify(v)); } catch { /* quota o modalità privata */ } },
  };
}

/* ---------- date e testo ---------- */

export function pad(n) { return String(n).padStart(2, '0'); }
export function dateStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- avvisi (toast) ---------- */

let toastTimer, toastFade;
/** Nasconde l'avviso con una breve dissolvenza. */
export function hideToast() {
  const t = $('#toast');
  clearTimeout(toastTimer);
  if (t.hidden) return;
  t.classList.add('out');
  clearTimeout(toastFade);
  toastFade = setTimeout(() => { t.hidden = true; t.classList.remove('out'); }, 250);
}
/** Avviso in basso; action = { label, fn } aggiunge un pulsante (es. Annulla) e lo tiene più a lungo. */
export function toast(msg, action) {
  const t = $('#toast');
  clearTimeout(toastFade);
  t.classList.remove('out');
  t.innerHTML = esc(msg) + (action ? ` <button type="button">${esc(action.label)}</button>` : '');
  t.hidden = false;
  if (action) $('button', t).onclick = () => { hideToast(); action.fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2800);
}

/* ---------- pulsanti che fanno aspettare ---------- */

/**
 * Pulsante che fa partire un aggiornamento: finché dura mostra una rotella e il testo "testo".
 * Resta così almeno mezzo secondo, perché si veda anche quando la risposta è immediata; altri tocchi non fanno nulla.
 */
export async function conRotella(btn, testo, fn) {
  if (btn.classList.contains('busy')) return;
  const prima = btn.textContent;
  btn.classList.add('busy');
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = testo;
  try {
    await Promise.all([fn(), pausa(500)]);
  } finally {
    btn.classList.remove('busy');
    btn.removeAttribute('aria-busy');
    btn.textContent = prima;
  }
}

/* ---------- pannello dal basso ---------- */

/**
 * Il pannello (#sheet) si chiude trascinando la maniglia in basso: segue il dito, si chiude oltre
 * il 25% dell'altezza (almeno 80 px) o con un gesto rapido, altrimenti torna su. chiudi = closeSheet dell'app.
 */
export function setupSheetDrag(chiudi) {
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
      setTimeout(() => chiudi(), 180);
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

/* ---------- tastiera ---------- */

/**
 * VirtualKeyboard API: la tastiera si sovrappone al contenuto e la sua altezza va in --kb,
 * così niente salta. I campi fuori dai pannelli (che stanno nel contenuto che scorre) si portano in vista.
 */
export function setupKeyboard() {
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
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (!el.matches || !el.matches('input, select, textarea') || el.closest('.sheet')) return;
    setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
  });
}
