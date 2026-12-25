import { Recognizer, Mic, scoreWords } from './asr.js';
import { Quran, RULES, RECITERS, ayahAudioUrl, wordAudioUrl, normWord, skel, wordCost } from './data.js';
import { Tracker, ST } from './tracker.js';
import { Judge, loadRef } from './judge.js';
import { native } from './native.js';
import { sfx } from './sfx.js';

/* ============ helpers ============ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arDigits = n => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
const dayKey = (d = new Date()) => d.toLocaleDateString('en-CA');
const view = $('#view'), player = $('#player');

const ICON = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  book: '<path d="M4 4h6a3 3 0 013 3v13a2 2 0 00-2-2H4z"/><path d="M20 4h-6a3 3 0 00-3 3v13a2 2 0 012-2h7z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v4"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/>',
  play: '<path d="M8 4.5l12 7.5-12 7.5z" fill="currentColor"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3.2"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  prev: '<path d="M19 5L9 12l10 7zM5 5v14"/>',
  next: '<path d="M5 5l10 7-10 7zM19 5v14"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  flame: '<path d="M12 22c4 0 7-3 7-7 0-3-2-5-3-7-1 2-2 3-3 3 0-3-1-6-4-8 0 4-4 6-4 12 0 4 3 7 7 7z"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 010 7"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8" cy="10" r="1" fill="currentColor"/><circle cx="12" cy="7.5" r="1" fill="currentColor"/><circle cx="16" cy="10" r="1" fill="currentColor"/>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/>',
  eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 012-2h9"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 013-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 01-3 3H3"/>',
};
const ic = n => `<svg class="i" viewBox="0 0 24 24">${ICON[n] || ''}</svg>`;

/* ============ state ============ */
const DEF = { settings: { theme: 'auto', size: 36, tajweed: true, layout: 'mushaf', translation: true, reciter: 'Alafasy_128kbps', speed: 1, showHeard: true, goal: 10, hint: 'first', repeat: 1, madd: 'standard', sfx: true, judge: true, saveAudio: true },
  pos: { s: 1, a: 1 }, days: {}, sessions: [], mistakes: {}, bookmarks: [] };
let D;
try { D = JSON.parse(localStorage.getItem('tarteel.v2')); } catch {}
D = { ...DEF, ...(D || {}), settings: { ...DEF.settings, ...((D || {}).settings || {}) } };
const save = () => { try { localStorage.setItem('tarteel.v2', JSON.stringify(D)); } catch {} };
const S = D.settings; sfx.enabled = S.sfx !== false;
if (S.engine !== 2) { S.engine = 2; delete S.light; } // checks take a third of the time they took: a device that needed the light model may do without it now
/** Sessions are recorded only where the page comes from the user's own PC (Ekraa.exe or serve.py, also in its --phone mode at home): on a web site the recording would go to its server */
const OWN_PC = /^(localhost|127\.0\.0\.1|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+)$/.test(location.hostname);

function applyTheme() {
  const r = document.documentElement;
  if (S.theme === 'auto') delete r.dataset.theme; else r.dataset.theme = S.theme;
  r.style.setProperty('--ar', S.size + 'px');
  let st = $('#rules-css');
  if (!st) { st = document.createElement('style'); st.id = 'rules-css'; document.head.appendChild(st); }
  st.textContent = Object.entries(RULES).map(([k, v]) => `.taj .r-${k}{color:${v[1]}}`).join('');
}
applyTheme();

const today = () => D.days[dayKey()] || (D.days[dayKey()] = { ayahs: 0, words: 0, secs: 0 });
function streak() {
  let n = 0; const d = new Date();
  if (!(D.days[dayKey(d)]?.ayahs > 0)) d.setDate(d.getDate() - 1);
  while (D.days[dayKey(d)]?.ayahs > 0) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

/* ============ globals ============ */
const Q = new Quran();
const rec = new Recognizer();
let modelReady = false;
let route = {};

function toast(msg, action, fn, ms = 3500) {
  const t = $('#toast'); t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  if (action) $('button', t).onclick = () => { t.classList.remove('on'); fn?.(); };
  t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms);
}
function sheet(html, onOpen) {
  const sh = $('#sheet');
  sh.innerHTML = `<div class="grab"></div>${html}`; sh.classList.add('on'); $('#scrim').classList.add('on');
  onOpen?.(sh);
}
function closeSheet() { $('#sheet').classList.remove('on'); $('#scrim').classList.remove('on'); }
$('#scrim').onclick = closeSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

/* ============ navigation ============ */
const NAV = [['#/', 'home', 'Home'], ['#/quran', 'book', 'Quran'], ['#/search', 'search', 'Find'], ['#/progress', 'chart', 'Progress'], ['#/settings', 'gear', 'Settings']];
function renderNav() {
  const h = location.hash || '#/';
  $('#nav').innerHTML = `<img class="logo" src="logo.svg" alt="Ekraa">` + NAV.map(([href, i, label]) => {
    const on = href === '#/' ? (h === '#/' || h === '') : h.startsWith(href) || (href === '#/quran' && h.startsWith('#/read'));
    return `<a href="${href}" class="${on ? 'on' : ''}">${ic(i)}<span>${label}</span></a>`;
  }).join('');
}
let asked = 0; // how often another page was asked for
async function router() {
  const me = ++asked; closeSheet(); $('#toast')?.classList.remove('on'); await teardown(); if (me !== asked) return; // (meanwhile once more: that one is on show already)
  renderNav(); // a hint from the last page must not follow you
  const h = (location.hash || '#/').slice(2).split('/');
  const page = h[0] || 'home';
  view.scrollTop = 0;
  if (page === 'home') home();
  else if (page === 'quran') quranIndex();
  else if (page === 'read') reader(+h[1] || 1, +h[2] || 0, h[3]);
  else if (page === 'search') searchPage();
  else if (page === 'progress') progress();
  else if (page === 'settings') settingsPage();
  else home();
}
window.addEventListener('hashchange', router);
let teardownFns = [];
async function teardown() { for (const f of teardownFns.splice(0)) { try { await f(); } catch (e) { console.error(e); } } }

/* ============ home ============ */
function home() {
  const t = today(), pct = Math.min(100, Math.round(t.ayahs / S.goal * 100)), st = streak();
  const s = Q.surah(D.pos.s), a = Math.max(1, D.pos.a);
  const hr = new Date().getHours(), greet = hr < 5 ? 'Peaceful night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const week = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); const done = D.days[dayKey(d)]?.ayahs > 0; return `<div class="${done ? 'd' : ''} ${i === 6 ? 't' : ''}">${'SMTWTFS'[d.getDay()]}<i>${done ? ic('check').replace('class="i"', 'class="i" style="width:16px;height:16px"') : d.getDate()}</i></div>`; }).join('');
  const nMist = Object.keys(D.mistakes).length;
  view.innerHTML = `<div class="wrap">
    <div class="row" style="margin-bottom:18px"><div class="grow"><div class="mut sm">${greet} 🌿</div><h1 style="font-size:26px">Assalamu alaikum</h1></div>
      <span class="pill gold">${ic('flame').replace('class="i"', 'class="i" style="width:16px;height:16px"')} ${st} day streak</span></div>
    <div class="hero">
      <div class="sm" style="opacity:.8;margin-bottom:6px">Continue reciting</div>
      <div class="ar" style="text-align:left;direction:rtl;float:right">${esc(s.ar)}</div>
      <h2 style="font-size:22px">${esc(s.en)}</h2><div style="opacity:.85;margin:2px 0 16px">Ayah ${a} of ${s.ayahs.length} · ${esc(s.tr)}</div>
      <a class="btn" href="#/read/${s.n}/${a}/recite">${ic('mic')} Recite</a>
      <a class="btn" style="background:#ffffff26;color:#fff;margin-left:8px" href="#/read/${s.n}/${a}">Open</a>
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card row"><div class="ring" style="--p:${pct}"><div><div><b>${t.ayahs}</b><br><small>/ ${S.goal} ayat</small></div></div></div>
        <div class="grow"><b>Daily goal</b><div class="mut sm">${pct >= 100 ? 'Goal reached — mashaAllah! 🎉' : (S.goal - t.ayahs) + ' more ayat to go'}</div></div></div>
      <div class="card"><b>This week</b><div class="week" style="margin-top:8px">${week}</div></div>
    </div>
    <div class="sect">Practice</div>
    <div class="grid g4">
      <a class="tile" href="#/read/${s.n}/${a}/recite">${'<div class="ic">' + ic('mic') + '</div>'}<b>Recite</b><span>AI follows & corrects</span></a>
      <a class="tile" href="#/read/${s.n}/${a}/memorize"><div class="ic">${ic('eye')}</div><b>Memorize</b><span>Hide text, test yourself</span></a>
      <a class="tile" href="#/search"><div class="ic">${ic('search')}</div><b>Find ayah</b><span>Recite to identify it</span></a>
      <a class="tile" href="#/progress"><div class="ic">${ic('target')}</div><b>Mistakes</b><span>${nMist} word${nMist === 1 ? '' : 's'} to review</span></a>
    </div>
    <div class="sect">Popular surahs <a href="#/quran">See all</a></div>
    <div class="card" style="padding:6px">${[1, 18, 36, 55, 67, 112].map(n => srow(Q.surah(n))).join('')}</div>
  </div>`;
}
const srow = s => `<a class="srow" href="#/read/${s.n}"><div class="snum"><span>${s.n}</span></div><div class="grow"><b>${esc(s.en)}</b><div class="mut sm">${esc(s.tr)} · ${s.ayahs.length} ayat · ${s.type}</div></div><div class="ar">${esc(s.ar)}</div></a>`;

/* ============ quran index ============ */
let qTab = 'surah';
function quranIndex() {
  view.innerHTML = `<div class="wrap"><h1 style="font-size:26px;margin-bottom:14px">Quran</h1>
    <label class="search">${ic('search')}<input id="qs" placeholder="Search surah by name or number" autocomplete="off"></label>
    <div class="tabs"><button data-t="surah" class="${qTab === 'surah' ? 'on' : ''}">Surah</button><button data-t="juz" class="${qTab === 'juz' ? 'on' : ''}">Juz</button><button data-t="bm" class="${qTab === 'bm' ? 'on' : ''}">Bookmarks</button></div>
    <div id="ql"></div></div>`;
  const draw = () => {
    const f = $('#qs').value.trim().toLowerCase(); let h = '';
    if (qTab === 'surah') h = Q.surahs.filter(s => !f || s.en.toLowerCase().includes(f) || s.tr.toLowerCase().includes(f) || nameHit(s, f) || s.ar.includes($('#qs').value.trim()) || String(s.n) === f).map(srow).join('');
    else if (qTab === 'juz') {
      const starts = {}; Q.flat.forEach(a => { if (!starts[a.j]) starts[a.j] = a; });
      h = Object.values(starts).map(a => `<a class="srow" href="#/read/${a.s}/${a.i}"><div class="snum"><span>${a.j}</span></div><div class="grow"><b>Juz ${a.j}</b><div class="mut sm">Starts at ${esc(Q.surah(a.s).en)} · ayah ${a.i}</div></div></a>`).join('');
    } else h = D.bookmarks.length ? D.bookmarks.map(b => { const a = Q.ayah(b.s, b.a); return `<a class="srow" href="#/read/${b.s}/${b.a}"><div class="snum"><span>${ic('bookmark').replace('class="i"', 'class="i" style="width:16px;height:16px"')}</span></div><div class="grow"><b>${esc(Q.surah(b.s).en)} ${b.s}:${b.a}</b><div class="ar" style="font-size:22px;text-align:right">${esc(a.words.slice(0, 5).map(w => w.plain).join(' '))}…</div></div></a>`; }).join('') : '<div class="mut" style="padding:30px;text-align:center">No bookmarks yet.<br>Tap any ayah while reading and choose “Bookmark”.</div>';
    $('#ql').innerHTML = h || '<div class="mut" style="padding:30px;text-align:center">No results</div>';
  };
  $('#qs').oninput = draw; draw();
  $$('.tabs button').forEach(b => b.onclick = () => { qTab = b.dataset.t; quranIndex(); });
}

/* ============ READER ============ */
let R = null; // reader state
function reader(sn, an, mode0) {
  const s = Q.surah(sn); if (!s) return home();
  const startA = Math.max(1, Math.min(s.ayahs.length, an || (D.pos.s === sn ? D.pos.a : 1)));
  D.pos = { s: sn, a: startA }; save();
  R = { s, sel: startA - 1, mode: mode0 === 'memorize' ? 'memorize' : mode0 === 'listen' ? 'listen' : 'recite', E: [], els: [], ayEls: [], firstE: [], sess: null, turn: 0, listen: null, userScroll: 0 };
  // build tracked word list
  const E = R.E; s.ayahs.forEach((a, ai) => { R.firstE[ai] = E.length; a.words.forEach((w, wi) => { if (w.n) E.push({ n: w.n, ai, wi }); }); });
  view.innerHTML = `<div class="rd" id="rd">
    <div class="rbar"><button class="ib" id="bk" title="Back">${ic('back')}</button>
      <div class="ttl" id="ttl"><b>${esc(s.en)}</b><small>${esc(s.tr)} · ${s.ayahs.length} ayat</small></div>
      <button class="ib" id="lay" title="Layout">${ic('layout')}</button>
      <button class="ib" id="tj" title="Tajweed colors">${ic('palette')}</button>
      <button class="ib" id="rs" title="Reading settings">${ic('gear')}</button></div>
    <div class="rscroll" id="rsc"><div class="mushaf" id="mf"></div></div>
    <div class="dock"><div class="dpanel">
      <div class="livestat" id="ls"></div>
      <div class="heard status" id="heard"></div>
      <div class="dctl">
        <div class="modeseg" id="modes"><button data-m="recite">Recite</button><button data-m="memorize">Memorize</button><button data-m="listen">Listen</button></div>
        <div class="micwrap" id="mw"><button class="mic" id="mic" aria-label="Start"></button></div>
        <div class="row" style="gap:2px"><button class="ib" id="pa" title="Previous ayah">${ic('prev')}</button><button class="ib" id="na" title="Next ayah">${ic('next')}</button></div>
      </div>
      <div class="prog"><i id="pg"></i></div>
    </div></div></div>`;
  renderText(); setMode(R.mode, true); drawMic();
  $('#bk').onclick = () => history.length > 1 ? history.back() : (location.hash = '#/quran');
  $('#lay').onclick = () => { S.layout = S.layout === 'mushaf' ? 'verses' : 'mushaf'; save(); applyLayout(); toast(S.layout === 'verses' ? 'Verse-by-verse layout' : 'Mushaf layout'); };
  $('#tj').onclick = legendSheet; $('#rs').onclick = () => readSettings();
  $('#ttl').onclick = () => (location.hash = '#/quran');
  $('#modes').onclick = e => { const m = e.target.dataset.m; if (m) setMode(m); };
  $('#mic').onclick = onMic;
  $('#pa').onclick = () => moveAyah(-1); $('#na').onclick = () => moveAyah(1);
  const rsc = $('#rsc');
  const us = () => { R.userScroll = performance.now(); };
  rsc.addEventListener('wheel', us, { passive: true }); rsc.addEventListener('touchmove', us, { passive: true });
  rsc.addEventListener('click', onTextClick);
  const key = e => { if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); onMic(); } };
  document.addEventListener('keydown', key);
  const mine = R; teardownFns.push(async () => { document.removeEventListener('keydown', key); stopListen(); await stopSession(true); if (R === mine) R = null; });
  selectAyah(R.sel, true, true);
  if (mode0 === 'recite' || mode0 === 'memorize') { const here = location.hash; setTimeout(() => { if (location.hash === here && !R?.sess?.active) toast('Tap the microphone and start reciting'); }, 400); }
}
function applyLayout() {
  const mf = $('#mf'); if (!mf) return;
  mf.classList.toggle('verses', S.layout === 'verses'); mf.classList.toggle('notr', !S.translation);
  mf.classList.toggle('taj', S.tajweed);
}
function renderText() {
  const s = R.s, parts = []; let curPage = 0, buf = '';
  const flush = () => { if (buf) parts.push(`<div class="text">${buf}</div>`); buf = ''; };
  s.ayahs.forEach((a, ai) => {
    if (a.p !== curPage) { flush(); parts.push(`<div class="pagebreak">Page ${a.p} · Juz ${a.j}</div>`); curPage = a.p; }
    let k = R.firstE[ai];
    const ws = a.words.map(w => {
      const inner = w.segs.map(([c, t]) => c ? `<i class="r-${c}" data-r="${c}">${esc(t)}</i>` : esc(t)).join('');
      return w.n ? `<span class="w" data-k="${k++}" data-f="${esc(w.plain.slice(0, 2))}">${inner}</span>` : inner;
    }).join(' ');
    buf += `<span class="ay" data-a="${ai}">${ws}<span class="num">${arDigits(a.i)}</span>${a.e ? `<span class="tr"><b>${a.i}</b>${esc(a.e)}</span>` : ''}</span> `;
  });
  flush();
  const bism = (s.n !== 1 && s.n !== 9) ? '<div class="bism ar" title="Optional: shown green when you recite it">بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ</div>' : '';
  const head = `<div class="sbanner"><div class="ar">سورة ${esc(s.ar)}</div><small>${esc(s.en.toUpperCase())} · ${s.type.toUpperCase()} · ${s.ayahs.length} AYAT</small></div>${bism}`;
  $('#mf').innerHTML = head + parts.join('');
  applyLayout();
  R.els = $$('.w[data-k]'); R.ayEls = $$('.ay');
}
function setMode(m, silent) {
  R.turn++; if (R.sess) stopSession(false); // (one that still waits for the model is not started any more)
  stopListen();
  R.mode = m; $$('#modes button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  const rd = $('#rd'); rd.classList.toggle('mem', m === 'memorize'); rd.classList.toggle('hint', m === 'memorize' && S.hint === 'first');
  resetWords(); drawMic();
  setHeard(m === 'listen' ? 'Press play to listen' : m === 'memorize' ? 'Recite from memory — words appear as you say them' : 'Tap the microphone and recite', true);
  $('#ls').innerHTML = '';
}
/** back to unmarked, from this word on; with the session's tracker, mistakes stay */
function resetWords(from = 0, tr) { R.els.forEach((el, i) => { if (i >= from && !(tr?.st[i] >= ST.LETTER)) { el.classList.remove('ok', 'wait', 'letter', 'wrong', 'skip', 'sperr', 'now', 'peek', 'playing'); el.removeAttribute('data-h'); el.removeAttribute('data-j'); } }); }
function drawMic() {
  const on = !!R.sess?.active, listen = R.mode === 'listen', playing = !!R.listen;
  $('#mw').classList.toggle('on', on); $('#mic').innerHTML = ic(listen ? (playing ? 'pause' : 'play') : (on ? 'stop' : 'mic'));
  $('#mic').setAttribute('aria-label', listen ? 'Play' : on ? 'Stop' : 'Start reciting');
}
function setHeard(t, status) { const h = $('#heard'); if (!h) return; h.textContent = t; h.classList.toggle('status', !!status); }
function selectAyah(ai, quiet, init) {
  ai = Math.max(0, Math.min(R.s.ayahs.length - 1, ai)); R.sel = ai;
  $$('.ay.sel').forEach(x => x.classList.remove('sel')); R.ayEls[ai]?.classList.add('sel');
  D.pos = { s: R.s.n, a: ai + 1 }; save();
  if (!quiet) R.ayEls[ai]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  else if (init) setTimeout(() => R.ayEls[ai]?.scrollIntoView({ block: 'center' }), 60);
}
function moveAyah(d) {
  const to = R.sel + d; if (to < 0 || to >= R.s.ayahs.length) return;
  if (R.sess?.active) { const idx = R.firstE[to]; R.sess.tr.jump(idx); resetWords(idx, R.sess.tr); R.sess.counted.clear(); if (R.sess.judge) newJudge(R.sess, idx); rec.cutFrom(0); }
  if (R.listen) { selectAyah(to); playAyah(to); return; }
  selectAyah(to);
}
function onTextClick(e) {
  const w = e.target.closest('.w'), ay = e.target.closest('.ay');
  if (w && $('#rd').classList.contains('mem') && !w.classList.contains('ok') && !w.classList.contains('wrong')) { w.classList.toggle('peek'); return; }
  const r = e.target.closest('[data-r]');
  if (w && r && S.tajweed) { wordSheet(+w.dataset.k, r.dataset.r); return; }
  if (R.sess?.active) return; // don't interrupt a live recitation
  if (w) { wordSheet(+w.dataset.k); return; }
  if (ay) { ayahSheet(+ay.dataset.a); }
}

/* ---------- sheets ---------- */
function ayahSheet(ai) {
  const a = R.s.ayahs[ai], bm = D.bookmarks.some(b => b.s === R.s.n && b.a === a.i);
  selectAyah(ai, true);
  sheet(`<div class="sh-h"><h3>${esc(R.s.en)} · ${R.s.n}:${a.i}</h3><button class="ib" data-x>${ic('x')}</button></div>
    <div class="ar" style="font-size:24px;line-height:2;text-align:right;margin-bottom:6px">${esc(a.words.map(w => w.plain).join(' '))}</div>
    ${a.e ? `<div class="mut" style="margin-bottom:10px">${esc(a.e)}</div>` : ''}
    <button class="opt" data-o="play"><span class="ic">${ic('volume')}</span><b>Listen to this ayah</b></button>
    <button class="opt" data-o="recite"><span class="ic">${ic('mic')}</span><b>Recite from here</b></button>
    <button class="opt" data-o="memorize"><span class="ic">${ic('eye')}</span><b>Memorize from here</b></button>
    <button class="opt" data-o="bm"><span class="ic">${ic('bookmark')}</span><b>${bm ? 'Remove bookmark' : 'Bookmark'}</b></button>
    <button class="opt" data-o="copy"><span class="ic">${ic('copy')}</span><b>Copy text</b></button>`, sh => {
    $('[data-x]', sh).onclick = closeSheet;
    sh.onclick = e => {
      const o = e.target.closest('[data-o]')?.dataset.o; if (!o) return; closeSheet();
      if (o === 'play') { setMode('listen'); playAyah(ai); }
      else if (o === 'recite' || o === 'memorize') { setMode(o); startSession(ai); }
      else if (o === 'bm') { if (bm) D.bookmarks = D.bookmarks.filter(b => !(b.s === R.s.n && b.a === a.i)); else D.bookmarks.push({ s: R.s.n, a: a.i }); save(); toast(bm ? 'Bookmark removed' : 'Bookmarked'); }
      else if (o === 'copy') { navigator.clipboard?.writeText(`${a.words.map(w => w.plain).join(' ')} ﴿${a.i}﴾${a.e ? `\n${a.e}` : ''}\n— ${R.s.en} ${R.s.n}:${a.i}`); toast('Copied'); }
    };
  });
}
function wordSheet(k, rule) {
  const e = R.E[k], a = R.s.ayahs[e.ai], w = a.words[e.wi];
  const rules = [...new Set(w.segs.map(x => x[0]).filter(Boolean))];
  const shown = rule ? [rule, ...rules.filter(r => r !== rule)] : rules;
  const wa = wordAudioUrl(R.s.n, a.i, e.wi + 1);
  sheet(`<div class="sh-h"><h3>${R.s.n}:${a.i} · word ${e.wi + 1}</h3><button class="ib" data-x>${ic('x')}</button></div>
    <div class="ar taj" style="font-size:54px;text-align:center;line-height:1.8">${w.segs.map(([c, t]) => c ? `<i class="r-${c}" style="font-style:normal">${esc(t)}</i>` : esc(t)).join('')}</div>
    <div style="text-align:center;margin:4px 0 14px"><button class="btn" data-w>${ic('volume')} Hear this word</button></div>
    ${(R.tj && R.tj[k]) ? R.tj[k].map(m => `<div class="mi" style="margin-bottom:8px;background:var(--warnBg)"><div class="grow"><b>AI tajweed note</b><div class="sm">${esc(m)}</div></div></div>`).join('') : ''}
    ${shown.length ? shown.map(r => `<div class="mi" style="margin-bottom:8px"><i style="width:14px;height:14px;border-radius:50%;background:${RULES[r][1]};flex:none"></i><div class="grow"><b>${RULES[r][0]}</b><div class="mut sm">${RULES[r][2]}</div></div></div>`).join('') : '<div class="mut" style="text-align:center">No special tajweed rule in this word.</div>'}`, sh => {
    $('[data-x]', sh).onclick = closeSheet;
    $('[data-w]', sh).onclick = () => { stopListen(); player.src = wa; player.playbackRate = 1; player.play().catch(() => toast('Word audio unavailable')); };
  });
}
function legendSheet() {
  sheet(`<div class="sh-h"><h3>Tajweed colors</h3><button class="ib" data-x>${ic('x')}</button></div>
    <div class="set"><span>Show tajweed colors</span><button class="sw ${S.tajweed ? 'on' : ''}" data-tj></button></div>
    <div class="legend" style="margin-top:14px">${Object.values(RULES).map(r => `<div><i style="background:${r[1]}"></i><span><b>${r[0]}</b></span></div>`).join('')}</div>
    <div class="mut sm" style="margin-top:14px">Tap a coloured letter in the text to learn its rule.</div>`, sh => {
    $('[data-x]', sh).onclick = closeSheet;
    $('[data-tj]', sh).onclick = e => { S.tajweed = !S.tajweed; save(); e.currentTarget.classList.toggle('on', S.tajweed); applyLayout(); };
  });
}
function readSettings() {
  sheet(`<div class="sh-h"><h3>Reading settings</h3><button class="ib" data-x>${ic('x')}</button></div>${settingsBody(true)}`, sh => { $('[data-x]', sh).onclick = closeSheet; bindSettings(sh); });
}

/* ---------- LISTEN ---------- */
let raf = 0;
function playAyah(ai) {
  stopSessionQuiet();
  const a = R.s.ayahs[ai]; R.listen = { ai, rep: 0 }; selectAyah(ai);
  player.src = ayahAudioUrl(S.reciter, R.s.n, a.i); player.playbackRate = S.speed;
  player.play().catch(() => { toast('Could not load audio (check your connection)'); R.listen = null; drawMic(); });
  drawMic(); setHeard('Playing ' + R.s.en + ' ' + R.s.n + ':' + a.i, true);
  cancelAnimationFrame(raf); raf = requestAnimationFrame(tickAudio);
  $$('.ay.curr').forEach(x => x.classList.remove('curr')); R.ayEls[ai]?.classList.add('curr');
}
function tickAudio() {
  if (!R?.listen) return;
  const { ai } = R.listen, d = player.duration, t = player.currentTime;
  if (d > 0) {
    const first = R.firstE[ai], n = (R.firstE[ai + 1] ?? R.E.length) - first, ws = [];
    let tot = 0; for (let i = 0; i < n; i++) { const wgt = R.E[first + i].n.length + 2; ws.push(wgt); tot += wgt; }
    const p = Math.min(0.999, Math.max(0, (t - 0.15) / (d - 0.3))) * tot; let acc = 0, cur = 0;
    for (let i = 0; i < n; i++) { acc += ws[i]; if (p < acc) { cur = i; break; } cur = i; }
    for (let i = 0; i < n; i++) R.els[first + i]?.classList.toggle('playing', i === cur);
  }
  raf = requestAnimationFrame(tickAudio);
}
player.onended = () => {
  if (!R?.listen) return; const L = R.listen;
  $$('.w.playing').forEach(x => x.classList.remove('playing'));
  if (L.rep + 1 < S.repeat) { L.rep++; player.currentTime = 0; player.play(); return; }
  if (L.ai + 1 < R.s.ayahs.length) playAyah(L.ai + 1);
  else { stopListen(); toast('End of surah'); }
};
function stopListen() { cancelAnimationFrame(raf); player.pause(); if (R) { R.listen = null; $$('.w.playing').forEach(x => x.classList.remove('playing')); $$('.ay.curr').forEach(x => x.classList.remove('curr')); if ($('#mic')) drawMic(); } }

/* ---------- MIC button ---------- */
function onMic() {
  if (!R) return;
  if (R.mode === 'listen') { R.listen ? stopListen() : playAyah(R.sel); return; }
  if (R.sess?.active) stopSession(false); else if (!R.sess) startSession(R.sel); // (a tap while the last words are still being judged was meant to stop as well)
}
function stopSessionQuiet() { if (R?.sess?.active) stopSession(true); }

/* ============ RECITATION SESSION ============ */
async function ensureModel() {
  if (modelReady) return;
  const turn = R?.turn; setHeard('Loading AI model…', true);
  await loadModel(p => { if (R?.turn === turn) setHeard(`Loading AI model… ${Math.round(p * 100)}%`, true); });
}
async function loadModel(onProgress) {
  const model = rec.load(onProgress, !!S.light).catch(e => { // without the light one, the full one does it
    if (!S.light) throw e;
    console.warn('light model', e); S.light = false; save(); toast('The light model could not be loaded'); return rec.load(onProgress);
  });
  await Promise.all([model, loadRef()]); modelReady = true;
}
const SLOW = 400; // ms for one check: a device that needs longer goes over to the light model by itself
const makeMic = () => {
  if (window.__tarteelTestAudio) { // test hook: stream a prerecorded Float32Array as if it came from the microphone
    return { async start(onChunk, onLevel) { const a = window.__tarteelTestAudio; let p = 0; this.t = setInterval(() => { const c = a.subarray(p, p + 1600); p += 1600; if (c.length) { onChunk(c); let s = 0; for (const v of c) s += v * v; onLevel?.(Math.sqrt(s / c.length), c.length / 16000); } else { onChunk(new Float32Array(1600)); onLevel?.(0); } }, 100); }, stop() { clearInterval(this.t); } };
  }
  return new Mic();
};

async function startSession(ai) {
  const myR = R, turn = ++R.turn, before = R.sess; R.lastStart = ai;
  if (before) { stopSession(true); await before.over; closeSheet(); }
  stopListen();
  try { await ensureModel(); } catch (e) { console.error(e); toast('Could not load the AI model'); setHeard('Model failed to load', true); return; }
  if (R !== myR || R.turn !== turn) return; // the page was left, or another start asked for, meanwhile. Only the session in R.sess can be stopped: a second one would leave the first one's microphone open
  const s = R.s, startIdx = R.firstE[ai];
  const sess = R.sess = { active: true, tr: new Tracker(R.E, startIdx), startAi: ai, mic: makeMic(), busy: false, lastTotal: 0, lastVoice: 0, settled: true, win: 6, noMatch: 0, counted: new Set(), t0: performance.now(), level: 0, shownWords: 0, lastNow: -1, chunks: [], samples: 0, ayahEnd: {}, ayahStart: {}, restart: {}, credited: new Set(), judge: null, voiced: 0, peak: 0 };
  if (S.judge) newJudge(sess, startIdx);
  clearTajweedMarks();
  resetWords(startIdx); rec.reset();
  if (S.sfx) { sfx.prime(); sfx.start(); await sleep(280); } // chime first, so it is not picked up as recitation
  try {
    await sess.mic.start(c => { rec.feed(c); sess.chunks.push(c); sess.samples += c.length; }, (l, dt) => { sess.judge?.level(l, dt || 0, sess.samples); sess.level = l; sess.peak = Math.max((sess.peak || 0) * 0.9997, l); if (l > Math.max(0.008, 0.15 * sess.peak)) sess.voiced += dt; if (l > 0.01) { sess.lastVoice = performance.now(); sess.settled = false; } $('#mw')?.style.setProperty('--lvl', Math.min(1, l * 9).toFixed(2)); if (rec.phone) pass(sess); });
  } catch (e) {
    sess.mic.stop(); if (!sess.active) return; // (it may be open: what follows the permission can fail too)
    sess.active = false; R.sess = null; drawMic();
    toast(e.name === 'NotAllowedError' ? 'Microphone blocked — allow access in the address bar' : 'No microphone found');
    setHeard('Microphone unavailable', true); return;
  }
  if (!sess.active) { sess.mic.stop(); return; } // stopped, or the page was left, while the microphone was opening: it must not stay open
  drawMic(); setHeard(R.mode === 'memorize' ? 'Listening… recite from memory' : 'Listening… start reciting', true);
  paintNow();
  sess.timer = setInterval(() => pass(sess), 90);
}
async function pass(sess) {
  if (!sess.active || sess.busy) return;
  const now = performance.now(), fresh = rec.total - sess.lastTotal, awake = now - Math.max(sess.t0, sess.lastVoice) < 120000;
  if (awake !== !!sess.awake) keepAwake(sess.awake = awake); // two minutes of silence: a forgotten microphone
  if (sess.finishing) { // the follower may reach the end before the reciter does: end early only if the judge has heard the last word, otherwise wait for a long silence
    const heardEnd = !!R.els[R.E.length - 1]?.dataset.j;
    if (now - sess.lastVoice > (heardEnd ? 1500 : 6000)) { stopSession(false); return; }
  }
  if (fresh < (sess.need || 3072)) return;
  if (sess.settled && now - sess.lastVoice > 2500) return; // silence: nothing new to decode
  sess.busy = true; sess.lastTotal = rec.total;
  const quiet = now - sess.lastVoice > 700;
  try {
    const t0 = performance.now(), win = sess.win, hc = rec.headCut(win), voiced = sess.voiced; sess.voiced = 0;
    const out = await rec.recognize(win);
    const ms = performance.now() - t0;
    if (!sess.active || !out) return;
    if (out.ph) sess.judge?.sounds.add(out.part.g, out.part.T, out.ph, out.part.before); else if (out.T) sess.judge = null; // (T is 0 when there was too little to listen to)
    if (ms > 480 && sess.win > 4) sess.win = 4; // slow device: shrink the window
    sess.need = Math.min(5120, Math.max(3072, 32 * ms)); // new sound for the next check, in the microphone's pieces of 1024: 0.2 s, or up to 0.3 s so that half of a slow device's time stays free
    const times = sess.times ||= []; if (times.push(ms) > 9) times.shift();
    rec.pace = [...times].sort((a, b) => a - b)[times.length >> 1]; // the usual time of a check (the first ones may be slow), shown in Settings
    if (S.light === undefined && times.length === 9 && rec.pace > SLOW) { S.light = true; save(); loadModel().then(() => S.light && toast('This device is a little slow: using the light model now')).catch(() => {}); }
    if (quiet) sess.settled = true;
    const tr = sess.tr;
    (sess.log ||= []).push({ t: out.text, h: hc, o: !quiet, v: +voiced.toFixed(3) });
    const said = stripOpening(sess, out.text, hc); // a spoken opening (seeking refuge, bismillah) is welcome but not part of the text
    const changed = tr.update(said, { headCut: hc, tailOpen: !quiet, voiced, score: ws => scoreWords(out, ws), span: out.span, at: out.at });
    if (tr.rewound) { // the reciter went back and repeated: clear that stretch and follow them
      const rw = tr.rewound; tr.rewound = null;
      const ai0 = R.E[rw.from].ai; sess.restart[ai0] = Math.max(sess.ayahEnd[ai0] ?? 0, sess.samples - 6 * 16000);
      R.s.ayahs.forEach((_, ai) => { if (ai >= ai0 && ai <= R.E[Math.min(rw.to, R.E.length - 1)].ai) { sess.counted.delete(ai); delete sess.ayahEnd[ai]; if (ai > ai0) delete sess.ayahStart[ai]; } });
      sess.settled = false; sess.finishing = 0; R.userScroll = 0;
      const at = wordAt(rw.from); sess.judge?.move(at.a, at.w);
      cutAtPause(); // drop the old recitation from the audio window so it can't pull the cursor forward again
    }
    if (tr.leapt && sess.judge) { // a passage was left out: the judge goes on after it
      const { from, to } = tr.leapt, at = wordAt(to), skipped = [];
      for (let e = from; e < to; e++) if (tr.skipObs[e] && !tr.okSeen[e]) skipped.push(wordAt(e));
      sess.judge.move(at.a, at.w); applyJudgement(sess, { words: [], skipped });
    }
    if (R.s.n === 1) for (let e = tr.start; e < R.firstE[1]; e++) if (tr.st[e] === ST.SKIPPED) { tr.st[e] = ST.PENDING; tr.fin[e] = 1; R.els[e]?.classList.remove('skip'); }
    paintChanges(changed);
    if (sess.judge) { applyJudgement(sess, sess.judge.rule()); sess.judge.cursor = wordAt(tr.last + 1); }
    paintNow(); updateStats();
    if (S.showHeard && out.text) setHeard(out.text);
    // lost position? (user jumped elsewhere) -> relocate
    const nw = out.text.split(' ').filter(Boolean).length;
    if (tr.passGood < 0 && nw >= 4) sess.noMatch++; else if (tr.passGood >= 0) sess.noMatch = 0;
    if (sess.noMatch >= 3) { sess.noMatch = 0; relocate(sess, out.text); }
    // ayah completion & end of surah
    ayahProgress(sess);
    if (tr.last >= tr.N - 1 && tr.ptr >= tr.N - 2 && !sess.finishing) sess.finishing = performance.now(); // end of surah: stop once the reciter goes quiet (long final madd)
  } catch (e) { console.error(e); }
  finally { sess.busy = false; if (rec.phone) setTimeout(() => pass(sess)); } // the phone's engine is free: go on as soon as there is enough new sound (in a browser the model shares the page's time, so there the timer leaves it some)
}
function cutAtPause() { // the repeat usually starts after a short pause: keep only the audio after the last pause
  const b = rec.buf, n = Math.min(rec.len - (rec.floor || 0), 16000 * 8), F = 800; // 50 ms frames
  const nf = Math.floor(n / F), a = rec.len - nf * F, e = []; let pk = 0;
  for (let f = 0; f < nf; f++) { let s = 0; for (let i = 0; i < F; i++) { const v = b[a + f * F + i]; s += v * v; } e.push(Math.sqrt(s / F)); pk = Math.max(pk, e[f]); }
  const thr = Math.max(0.005, pk * 0.12);
  for (let f = nf - 1; f >= 6; f--) { // last quiet stretch of >= 0.3 s followed by speech
    let q = 0; for (let g = f; g >= 0 && e[g] < thr; g--) q++;
    if (q >= 6 && e.slice(f + 1).some(x => x >= thr)) { rec.cutFrom((nf - f) * F / 16000 + 0.15); return; }
  }
}
const ISTIADHA = 'اعوذ بالله من الشيطن الرجيم'.split(' ').map(normWord), BISMILLAH = 'بسم الله الرحمن الرحيم'.split(' ').map(normWord);
/** Remove a spoken opening from the start of the transcript. Optional: nothing is marked if it is left out.
 *  The bismillah before a surah (not al-Fatiha, where it is ayah 1, nor at-Tawbah) is shown as read when it is heard. */
/** loose match for surah names typed in Latin letters: "ikhlas" finds Al-Ikhlaas, "fatiha" finds Al-Faatiha */
const nameKey = t => t.toLowerCase().replace(/^(al|an|ar|as|at|ad|adh|ash|az)[- ]/, '').replace(/[^a-z]/g, '').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/([aeiou])\1+/g, '$1').replace(/h(?=$)/, '');
const nameHit = (s, q) => { const k = nameKey(q); return !!k && (nameKey(s.en).includes(k) || nameKey(s.tr).includes(k)); };
function stripOpening(sess, text, headCut) {
  const tr = sess.tr; if (tr.last >= tr.start + 8) return text;
  const bism = R.s.n !== 1 && R.s.n !== 9 && sess.startAi === 0;
  const open = bism ? [...ISTIADHA, ...BISMILLAH] : ISTIADHA, starts = bism ? [0, ISTIADHA.length] : [0];
  const H = text.split(' ').filter(Boolean); let i = 0, j = 0, hits = 0;
  while (i < H.length) { // the opening in order, at most one word missed; it has to begin at its first word unless the window cut it
    const near = i === 0 ? (headCut ? open.map((_, k) => k) : starts) : [j, j + 1];
    const k = near.find(k => k < open.length && (wordCost(H[i], open[k]) <= 0.34 || (i === 0 && headCut && H[i].length >= 2 && open[k].endsWith(H[i]))));
    if (k === undefined) break;
    if (bism && k >= ISTIADHA.length) hits++;
    j = k + 1; i++;
  }
  if (hits >= 3 && !sess.bismSaid) { sess.bismSaid = true; $('.bism')?.classList.add('said'); }
  return i ? H.slice(i).join(' ') : text;
}
function paintChanges(changed) {
  const tr = R.sess.tr;
  for (const e of changed) {
    const el = R.els[e]; if (!el || el.dataset.j) continue; const st = tr.st[e]; // words the judge has ruled on keep its ruling
    const was = el.classList.contains('letter') || el.classList.contains('wrong') || el.classList.contains('skip');
    el.classList.remove('ok', 'wait', 'letter', 'wrong', 'skip');
    if (R.sess?.judge) { if (st !== ST.PENDING) el.classList.add('wait'); el.removeAttribute('data-h'); continue; } // the judge decides every colour; until then a word is only 'wait'
    if (st === ST.OK) el.classList.add('ok');
    else if (st === ST.LETTER) { el.classList.add('letter'); if (tr.heard[e]) el.dataset.h = tr.heard[e]; else el.removeAttribute('data-h'); }
    else if (st === ST.WRONG) { el.classList.add('wrong'); el.dataset.h = tr.heard[e]; }
    else if (st === ST.SKIPPED) el.classList.add('skip');
    if (!was && (st === ST.LETTER || st === ST.WRONG || st === ST.SKIPPED) && R.sess?.active) sfx.mistake();
    if (st !== ST.LETTER && st !== ST.WRONG) el.removeAttribute('data-h');
  }
}
function paintNow() {
  const sess = R.sess; if (!sess) return;
  // stay on the word just recited until the next word is actually heard; never pre-advance into the next ayah
  const lastI = Math.max(sess.tr.start, sess.tr.last);
  let idx = Math.min(R.E.length - 1, lastI + 1);
  if (sess.tr.last >= sess.tr.start && R.E[idx].ai !== R.E[lastI].ai) idx = lastI;
  if (sess.tr.last < sess.tr.start) idx = sess.tr.start;
  if (idx === sess.lastNow) return;
  R.els[sess.lastNow]?.classList.remove('now'); R.els[idx]?.classList.add('now'); sess.lastNow = idx;
  const ai = R.E[idx].ai;
  if (R.sel !== ai) { selectAyah(ai, true); }
  $$('.ay.curr').forEach(x => x.classList.remove('curr')); R.ayEls[ai]?.classList.add('curr');
  const nowT = performance.now();
  if (nowT - R.userScroll > 3000 && nowT - (R.lastScroll || 0) > 900) { // one gentle scroll at a time, never fighting a scroll in progress
    const sc = $('#rsc'), box = sc.getBoundingClientRect(), r = R.els[idx].getBoundingClientRect();
    if (r.top < box.top + box.height * 0.12 || r.bottom > box.top + box.height * 0.55) {
      R.lastScroll = nowT; sc.scrollTo({ top: sc.scrollTop + (r.top - box.top) - box.height * 0.3, behavior: 'smooth' });
    }
  }
  $('#pg').style.width = Math.round(100 * (idx - sess.tr.start) / Math.max(1, R.E.length - sess.tr.start)) + '%';
}
function updateStats() {
  const st = R.sess.tr.stats();
  $('#ls').innerHTML = (st.ok ? `<span class="ls-ok">${st.ok} correct</span>` : '') + (st.letter ? `<span class="ls-w">${st.letter} pronunciation</span>` : '') + ((st.wrong + st.skipped) ? `<span class="ls-b">${st.wrong + st.skipped} to review</span>` : '');
}
function ayahProgress(sess) {
  const tr = sess.tr;
  R.s.ayahs.forEach((a, ai) => {
    if (ai >= sess.startAi && sess.ayahStart[ai] === undefined && tr.last >= R.firstE[ai]) sess.ayahStart[ai] = sess.samples;
    if (ai < sess.startAi || sess.counted.has(ai)) return;
    const lastE = (R.firstE[ai + 1] ?? R.E.length) - 1;
    if (tr.last >= lastE) { sess.counted.add(ai); sess.ayahEnd[ai] = sess.samples; sfx.ayah(); if (!sess.credited.has(ai)) { sess.credited.add(ai); const t = today(); t.ayahs++; save(); } R.ayEls[ai]?.animate([{ background: 'var(--brandSoft)' }, { background: 'transparent' }], { duration: 900 }); D.pos = { s: R.s.n, a: Math.min(R.s.ayahs.length, ai + 2) }; }
  });
}
function relocate(sess, text) {
  const s = R.s, a0 = Q.sf[s.n], restrict = [a0, a0 + s.ayahs.length];
  const here = Q.firstWord(a0) + sess.tr.ptr; // where the reciter is now, as a word index in the whole Quran
  let loc = Q.locate(text, restrict, here);
  if (loc) {
    const ai = loc.ayahIdx - a0, idx = R.firstE[ai] + loc.word - loc.k + 1;
    // a jump far back needs a clear, long match: repeated phrases (الرحمن الرحيم, ...) must not send the cursor to an old ayah
    const farBack = idx < sess.tr.ptr - 12 && !(loc.cost <= 0.08 && loc.k >= 5);
    if (Math.abs(idx - sess.tr.ptr) > 6 && !farBack) { const at = wordAt(Math.max(0, idx)); sess.tr.jump(Math.max(0, idx)); sess.counted.clear(); sess.judge?.move(at.a, at.w); paintNow(); toast(`Jumped to ayah ${s.ayahs[ai].i}`); }
    return;
  }
  loc = Q.locate(text, null);
  if (loc && loc.ayah.s !== s.n) { const t = Q.surah(loc.ayah.s); toast(`Sounds like ${t.en} ${loc.ayah.s}:${loc.ayah.i}`, 'Switch', () => { location.hash = `#/read/${t.n}/${loc.ayah.i}/${R.mode}`; }, 6000); }
}

function saveRecording(sess, sid) { // 16-bit mono WAV of what the microphone heard
  try {
    const n = sess.samples; if (n < 16000) return;
    const b = new DataView(new ArrayBuffer(44 + n * 2)), tag = (o, t) => { for (let i = 0; i < t.length; i++) b.setUint8(o + i, t.charCodeAt(i)); };
    tag(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); tag(8, 'WAVE'); tag(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, 16000, true); b.setUint32(28, 32000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); tag(36, 'data'); b.setUint32(40, n * 2, true);
    let o = 44; for (const c of sess.chunks) for (let i = 0; i < c.length && o < 44 + n * 2; i++, o += 2) b.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true);
    fetch('/__audio?id=' + sid, { method: 'POST', body: b.buffer }).catch(() => {});
  } catch (e) { console.warn('could not save the recording', e); }
}
/** a phone's screen stays on while it listens: once dark, the app hears nothing more */
let screenLock = null; // a promise: it may have to be given back before it is granted
function keepAwake(on) {
  if (native) return native.awake(on);
  screenLock?.then(x => x.release()).catch(() => {});
  screenLock = on ? navigator.wakeLock?.request('screen') : null;
  screenLock?.catch(() => {}); // not allowed, on a low battery for example
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && R?.sess?.active && R.sess.awake) keepAwake(true); }); // the browser drops it when the page is out of sight

/** sess.over: a promise, kept when the last words are judged; R.sess stays until then */
function stopSession(silent) {
  const view = R, sess = view?.sess;
  if (sess?.active) return sess.over = endSession(sess, silent).catch(e => { console.error(e); view.sess = null; });
}
async function endSession(sess, silent) {
  const heardAll = !sess.busy && sess.settled && performance.now() - sess.lastVoice > 2500; // it has been silent for so long that pass() had nothing left to do
  sess.active = false; clearInterval(sess.timer); keepAwake(false);
  try { sess.mic.stop(); } catch {}
  if (!silent) (sess.finishing ? sfx.done : sfx.stop).call(sfx);
  const view = R, judge = sess.judge;
  if (judge) { // the last words were said after the last pass
    while (sess.busy) await sleep(20);
    try { const out = !heardAll && rec.total > sess.lastTotal && await rec.recognize(Math.min(28, Math.max(sess.win, sess.samples / 16000 - judge.sounds.n * 0.04 + 2))); if (out?.ph) /* (the phone's engine takes 30 s at most) */ judge.sounds.add(out.part.g, out.part.T, out.ph, out.part.before); } catch (e) { console.warn('last pass', e); }
  } else await sleep(0);
  if (R !== view || !$('#mic')) return;
  const tr = sess.tr; tr.closeOut();
  if (judge) {
    applyJudgement(sess, judge.rule(true));
    for (const [k, r] of sess.ruled) { tr.st[k] = r.st; tr.fin[k] = 1; tr.start = Math.min(tr.start, k); tr.last = Math.max(tr.last, k); } // every ruling counts, also past the place the reciter went back to
    // what the judge did not hear is neither right nor wrong: don't count it as correct
    for (let e = tr.start; e <= tr.last; e++) if (tr.st[e] !== ST.PENDING && R.els[e] && !R.els[e].dataset.j) { tr.st[e] = ST.PENDING; R.els[e].classList.remove('ok', 'letter', 'wrong', 'skip'); R.els[e].classList.add('wait'); }
  }
  paintChanges([...Array(R.E.length).keys()].filter(i => i >= tr.start && i <= tr.last && !(judge && tr.st[i] === ST.PENDING)));
  R.els[sess.lastNow]?.classList.remove('now');
  drawMic(); $('#mw')?.style.setProperty('--lvl', 0); $$('.ay.curr').forEach(x => x.classList.remove('curr'));
  setHeard(R.mode === 'memorize' ? 'Recite from memory — words appear as you say them' : 'Tap the microphone and recite', true);
  const st = tr.stats(); const secs = Math.round((performance.now() - sess.t0) / 1000);
  if (st.total === 0) { R.sess = null; return; }
  const t = today(); t.words += st.total; t.secs += secs;
  const acc = Math.round(100 * (st.ok + 0.5 * st.letter) / st.total);
  const items = [];
  for (let e = tr.start; e <= tr.last; e++) {
    const s2 = tr.st[e]; if (s2 < ST.LETTER) continue;
    const E = R.E[e], key = `${R.s.n}:${R.s.ayahs[E.ai].i}:${E.wi + 1}`;
    items.push({ e, key, kind: s2, heard: tr.heard[e] });
    const m = D.mistakes[key] || (D.mistakes[key] = { c: 0, s: R.s.n, a: R.s.ayahs[E.ai].i, w: E.wi + 1, plain: R.s.ayahs[E.ai].words[E.wi].plain });
    m.c++; m.last = Date.now();
  }
  // words recited correctly repeatedly clear from the notebook
  for (let e = tr.start; e <= tr.last; e++) if (tr.st[e] === ST.OK) { const E = R.E[e], key = `${R.s.n}:${R.s.ayahs[E.ai].i}:${E.wi + 1}`; if (D.mistakes[key]) { D.mistakes[key].c--; if (D.mistakes[key].c <= 0) delete D.mistakes[key]; } }
  D.sessions.push({ t: Date.now(), s: R.s.n, from: R.s.ayahs[sess.startAi].i, to: R.s.ayahs[R.E[Math.min(tr.last, R.E.length - 1)].ai].i, acc, secs, ...st });
  D.sessions = D.sessions.slice(-200); save();
  const sid = Date.now(); if (OWN_PC && S.saveAudio) saveRecording(sess, sid); // for checking missed mistakes
  if (OWN_PC) try { const E = R.E; fetch('/__log?id=' + sid, { method: 'POST', body: JSON.stringify({ surah: R.s.n, startAyah: R.s.ayahs[sess.startAi].i, words: E.slice(tr.start, tr.last + 1).map(w => w.n), states: [...tr.st].slice(tr.start, tr.last + 1), passes: sess.log || [] }) }).catch(() => {}); } catch {} // local debug recording (text only, no audio)
  R.last = { chunks: sess.chunks, ayahEnd: sess.ayahEnd, ayahStart: sess.ayahStart, restart: sess.restart, startAi: sess.startAi, counted: [...sess.counted].sort((a, b) => a - b), samples: sess.samples };
  R.sess = null;
  if (!silent) summarySheet(acc, st, items, secs);
}
function summarySheet(acc, st, items, secs) {
  const c = acc >= 90 ? 'var(--brand)' : acc >= 70 ? 'var(--warn)' : 'var(--bad)';
  const msg = acc >= 95 ? 'Excellent recitation, mashaAllah!' : acc >= 80 ? 'Very good — a few words to polish.' : acc >= 60 ? 'Good effort — review the words below.' : 'Keep practising — go slowly and listen first.';
  sheet(`<div class="sh-h"><h3>Session summary</h3><button class="ib" data-x>${ic('x')}</button></div>
    <div class="sumring" style="--p:${acc};--c:${c}"><div><span>${acc}%<small>accuracy</small></span></div></div>
    <div style="text-align:center;font-weight:600">${msg}</div>
    <div class="grid g4" style="margin-top:14px;grid-template-columns:repeat(4,1fr)"><div class="stat"><b>${st.total}</b><span>words</span></div><div class="stat"><b style="color:var(--ok)">${st.ok}</b><span>correct</span></div><div class="stat"><b style="color:var(--warn)">${st.letter}</b><span>pronun.</span></div><div class="stat"><b style="color:var(--bad)">${st.wrong + st.skipped}</b><span>missed</span></div></div>
    ${items.length ? `<div class="sect" style="margin-top:20px">Words to review</div><div class="mlist">${items.slice(0, 14).map(m => { const E = R.E[m.e], w = R.s.ayahs[E.ai].words[E.wi]; return `<div class="mi"><div class="ar" style="font-size:28px">${esc(w.plain)}</div><div class="grow">${m.kind === ST.SKIPPED ? '<span class="kind">skipped</span>' : m.kind === ST.LETTER ? '<span class="kind l">pronunciation</span>' : '<span class="kind">different word</span>'}<div class="mut sm">${R.s.n}:${R.s.ayahs[E.ai].i}${m.heard ? ` · heard <span class="ar heardw" style="font-size:18px">${esc(m.heard)}</span>` : ''}</div></div><button class="ib" data-hear="${m.e}">${ic('volume')}</button></div>`; }).join('')}</div>` : '<div style="text-align:center;margin:18px 0 6px;color:var(--ok);font-weight:600">No mistakes — perfect! ✨</div>'}
    <div id="tjcard" class="card" style="margin-top:16px;padding:14px"></div>
    <div class="row" style="margin-top:18px"><button class="btn ghost grow" data-x2>Done</button><button class="btn grow" data-again>${ic('mic')} Recite again</button></div>`, sh => {
    $('[data-x]', sh).onclick = closeSheet; $('[data-x2]', sh).onclick = closeSheet;
    tajweedCard($('#tjcard', sh));
    $('[data-again]', sh).onclick = () => { closeSheet(); const a = R.lastStart ?? R.sel; selectAyah(a); startSession(a); };
    sh.onclick = e => { const b = e.target.closest('[data-hear]'); if (!b) return; const E = R.E[+b.dataset.hear]; player.src = wordAudioUrl(R.s.n, R.s.ayahs[E.ai].i, E.wi + 1); player.playbackRate = 1; player.play().catch(() => toast('Word audio unavailable')); };
  });
}

/* ============ SEARCH (find the ayah by voice or text) ============ */
function searchPage() {
  view.innerHTML = `<div class="wrap"><h1 style="font-size:26px;margin-bottom:6px">Find an ayah</h1><div class="mut">Recite any part of the Quran and the AI will find it — or type to search.</div>
    <div class="orb" id="orb" role="button" tabindex="0" aria-label="Listen">${ic('mic')}</div>
    <div id="sst" class="mut" style="text-align:center;min-height:24px">Tap the microphone, then recite 5–10 seconds</div>
    <div id="sheard" class="ar" style="text-align:center;font-size:26px;min-height:40px;margin-top:6px"></div>
    <label class="search" style="margin:14px 0">${ic('search')}<input id="sq" placeholder="Search in Arabic, or a surah name" autocomplete="off"></label>
    <div id="sres"></div></div>`;
  let live = null;
  const hits = (arr, voiceCost) => { $('#sres').innerHTML = arr.map(({ ayah: a }) => { const s = Q.surah(a.s); return `<a class="hit" href="#/read/${a.s}/${a.i}"><div class="row"><b class="grow">${esc(s.en)} · ${a.s}:${a.i}</b><span class="pill brand">Open</span></div><div class="ar taj" style="margin-top:6px;text-align:right">${a.words.map(w => esc(w.plain)).join(' ')}</div><div class="mut sm">${esc(a.e)}</div></a>`; }).join('') || '<div class="mut" style="text-align:center;padding:20px">No matches</div>'; };
  $('#sq').oninput = e => {
    const v = e.target.value.trim(); if (!v) { $('#sres').innerHTML = ''; return; }
    if (/[؀-ۿ]/.test(v)) hits(Q.search(v.split(/\s+/).map(normWord).join(' ')));
    else { const q = v.toLowerCase(), names = new Set(Q.surahs.filter(s => nameHit(s, q)).map(s => s.n)); hits(Q.flat.filter(a => (a.i === 1 && names.has(a.s)) || (a.e && a.e.toLowerCase().includes(q))).slice(0, 10).map(a => ({ ayah: a }))); } // surah names; translation text only if the data has one
  };
  const stop = () => { if (!live) return; live.stop = true; clearInterval(live.timer); try { live.mic.stop(); } catch {} live = null; $('#orb').style.setProperty('--lvl', 0); };
  teardownFns.push(stop);
  $('#orb').onclick = async () => {
    if (live) { stop(); $('#sst').textContent = 'Stopped'; return; }
    const orb = $('#orb');
    try { $('#sst').textContent = 'Loading AI model…'; await ensureModel(); } catch { $('#sst').textContent = 'Could not load AI model'; return; }
    if (live || !orb.isConnected) return; // tapped twice, or the page was left, while the model was loading
    rec.reset(); const mic = makeMic(), L = live = { mic, busy: false, last: 0, t0: performance.now(), lastVoice: 0 };
    try { await mic.start(c => rec.feed(c), l => { live && (live.lastVoice = l > 0.015 ? performance.now() : live.lastVoice); $('#orb')?.style.setProperty('--lvl', Math.min(1, l * 9).toFixed(2)); }); } catch { mic.stop(); if (L.stop) return; live = null; $('#sst').textContent = 'Microphone unavailable — allow access and retry'; return; }
    if (L.stop) { mic.stop(); return; } // stopped, or the page was left, while the microphone was opening
    $('#sst').textContent = 'Listening… recite now';
    L.timer = setInterval(async () => {
      if (L.busy || L.stop || rec.total - L.last < 4800) return; L.busy = true; L.last = rec.total;
      try {
        const out = await rec.recognize(10); if (L.stop || !out) return;
        $('#sheard').textContent = out.text;
        const loc = Q.locate(out.text, null);
        const list = Q.search(out.text, 6);
        if (loc) {
          const top = loc.ayah, rest = list.filter(x => x.ayah.g !== top.g);
          hits([{ ayah: top }, ...rest].slice(0, 6));
          if (loc.cost < 0.15 && loc.k >= 5) { $('#sst').textContent = '✓ Found it'; stop(); }
        } else if (list.length && out.text.split(' ').length >= 3) hits(list);
      } catch (e) { console.error(e); } finally { L.busy = false; }
      if (performance.now() - L.t0 > 30000) { stop(); $('#sst').textContent = 'Tap the microphone to try again'; }
    }, 150);
  };
}

/* ============ PROGRESS ============ */
function progress() {
  const days = Object.entries(D.days), totalAy = days.reduce((a, [, v]) => a + v.ayahs, 0), totalW = days.reduce((a, [, v]) => a + v.words, 0);
  const ss = D.sessions, avg = ss.length ? Math.round(ss.reduce((a, x) => a + x.acc, 0) / ss.length) : 0;
  const week = [...Array(7)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); return { l: 'SMTWTFS'[d.getDay()], v: D.days[dayKey(d)]?.ayahs || 0, t: i === 6 }; });
  const mx = Math.max(5, ...week.map(w => w.v));
  const heat = [...Array(35)].map((_, i) => { const d = new Date(); d.setDate(d.getDate() - (34 - i)); const v = D.days[dayKey(d)]?.ayahs || 0; return `<i class="${v >= S.goal ? 'l3' : v >= S.goal / 2 ? 'l2' : v > 0 ? 'l1' : ''}" title="${dayKey(d)}: ${v} ayat"></i>`; }).join('');
  const m = Object.values(D.mistakes).sort((a, b) => b.c - a.c).slice(0, 30);
  view.innerHTML = `<div class="wrap"><h1 style="font-size:26px;margin-bottom:14px">Your progress</h1>
    <div class="grid g4"><div class="stat"><b>${streak()}</b><span>day streak 🔥</span></div><div class="stat"><b>${totalAy}</b><span>ayat recited</span></div><div class="stat"><b>${totalW}</b><span>words checked</span></div><div class="stat"><b>${avg}%</b><span>avg accuracy</span></div></div>
    <div class="sect">Last 7 days</div><div class="card"><div class="chart" style="margin-bottom:16px">${week.map(w => `<div class="${w.t ? 't' : ''}" style="height:${Math.max(4, w.v / mx * 100)}%" title="${w.v} ayat"><small>${w.l}</small></div>`).join('')}</div></div>
    <div class="sect">Consistency</div><div class="card"><div class="heat">${heat}</div></div>
    <div class="sect">Mistakes notebook <span class="mut sm" style="text-transform:none">${Object.keys(D.mistakes).length} words</span></div>
    <div class="card">${m.length ? `<div class="mlist" style="margin:0">${m.map(x => `<a class="mi" href="#/read/${x.s}/${x.a}/recite" style="text-decoration:none;color:inherit"><div class="ar" style="font-size:28px">${esc(x.plain)}</div><div class="grow"><div class="mut sm">${esc(Q.surah(x.s).en)} ${x.s}:${x.a}</div></div><span class="pill warn">${x.c}×</span></a>`).join('')}</div>` : '<div class="mut" style="text-align:center;padding:20px">Nothing here yet. Words you get wrong are collected here until you recite them correctly.</div>'}</div>
    <div class="sect">Recent sessions</div>
    <div class="card" style="padding:6px">${ss.length ? ss.slice(-12).reverse().map(x => `<a class="srow" href="#/read/${x.s}/${x.from}"><div class="snum"><span>${x.s}</span></div><div class="grow"><b>${esc(Q.surah(x.s).en)} ${x.from}–${x.to}</b><div class="mut sm">${new Date(x.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${x.total} words</div></div><span class="pill ${x.acc >= 90 ? 'brand' : 'warn'}">${x.acc}%</span></a>`).join('') : '<div class="mut" style="text-align:center;padding:20px">No sessions yet — start reciting!</div>'}</div></div>`;
}

/* ============ SETTINGS ============ */
function settingsBody(compact) {
  const sw = (k, label, hint) => `<div class="set"><div><b>${label}</b>${hint ? `<div class="mut sm">${hint}</div>` : ''}</div><button class="sw ${S[k] ? 'on' : ''}" data-sw="${k}"></button></div>`;
  const sel = (k, label, opts) => `<div class="set"><b>${label}</b><select data-sel="${k}">${opts.map(([v, l]) => `<option value="${v}" ${String(S[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
  return `<div class="set"><b>Text size</b><input type="range" min="26" max="60" value="${S.size}" data-rng="size"></div>
    ${sel('theme', 'Theme', [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark'], ['sepia', 'Sepia']])}
    ${sel('layout', 'Layout', [['mushaf', 'Mushaf (flowing)'], ['verses', 'Verse by verse']])}
    ${sw('tajweed', 'Tajweed colors', 'Color-coded rules in the text')}
    ${Q.surah(1).ayahs[0].e ? sw('translation', 'Show translation', 'In verse-by-verse layout') : ''}
    ${sw('showHeard', 'Show what the AI hears', 'Live transcript while reciting')}
    ${OWN_PC ? sw('saveAudio', 'Save my recitations', 'Keeps audio of the last 20 sessions on this PC, to check missed mistakes') : ''}
    ${sw('judge', 'Spelling judge', 'Checks every word you recite for wrong letters and vowels, on this device and without internet')}
    ${sw('light', 'Light model', 'Half the size and faster, but a little less exact. A slow device turns it on by itself')}
    <div class="set"><div class="grow"><b>Tajweed teacher server</b><div class="mut sm">For the check of madd and ghunnah after a session. Leave empty to use the default${location.protocol === 'https:' ? '' : ' (this computer)'}. An online one must start with https://</div>
      <input id="judgeUrl" class="field" style="margin-top:8px;width:100%" placeholder="${esc(HELPER)}" value="${esc(S.judgeUrl || '')}" inputmode="url" autocomplete="off" spellcheck="false"></div></div>
    ${sw('sfx', 'Sound effects', 'Chimes for start, finished ayah and mistakes')}
    ${sel('hint', 'Memorize hints', [['first', 'First letter'], ['none', 'Blank']])}
    ${sel('madd', 'Madd length (tajweed check)', [['short', 'Short (2 · 4 · 2)'], ['standard', 'Standard (4 · 4 · 4)'], ['long', 'Long (5 · 5 · 6)']])}
    ${sel('reciter', 'Reciter', Object.entries(RECITERS))}
    ${sel('speed', 'Playback speed', [[0.75, '0.75×'], [1, '1×'], [1.25, '1.25×'], [1.5, '1.5×']])}
    ${sel('repeat', 'Repeat each ayah', [[1, 'Once'], [2, '2 times'], [3, '3 times'], [5, '5 times']])}
    ${compact ? '' : sel('goal', 'Daily goal', [[3, '3 ayat'], [5, '5 ayat'], [10, '10 ayat'], [20, '20 ayat'], [50, '50 ayat']])}`;
}
function bindSettings(root) {
  const ju = $('#judgeUrl', root);
  if (ju) ju.onchange = () => {
    const v = ju.value.trim().replace(/\/+$/, '');
    const okUrl = !v || /^https:\/\/[^\s/]+/.test(v) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(v);
    if (!okUrl) { toast('Use an https:// address (or http://127.0.0.1:PORT on this computer)'); ju.value = S.judgeUrl || ''; return; }
    S.judgeUrl = v; save(); judgeTarget(); judgeServerStatus().then(st => toast(st?.ready || st?.idle ? 'Teacher connected' : st ? 'The teacher is starting…' : 'Teacher not reachable'));
  };
  $$('[data-sw]', root).forEach(b => b.onclick = () => { const k = b.dataset.sw; S[k] = !S[k]; b.classList.toggle('on', S[k]); save(); sfx.enabled = S.sfx !== false; if (k === 'sfx' && S.sfx) sfx.start(); if (k === 'light') loadModel().catch(() => toast('The model could not be loaded')).then(() => b.classList.toggle('on', !!S.light)); if (R) applyLayout(); });
  $$('[data-sel]', root).forEach(s => s.onchange = () => {
    const k = s.dataset.sel, v = s.value; S[k] = ['speed', 'repeat', 'goal'].includes(k) ? +v : v; save(); applyTheme();
    if (R) { if (k === 'layout') applyLayout(); if (k === 'hint') $('#rd')?.classList.toggle('hint', R.mode === 'memorize' && S.hint === 'first'); if (k === 'speed') player.playbackRate = S.speed; if (k === 'reciter' && R.listen) playAyah(R.listen.ai); }
  });
  $$('[data-rng]', root).forEach(r => r.oninput = () => { S[r.dataset.rng] = +r.value; applyTheme(); save(); });
}
function settingsPage() {
  view.innerHTML = `<div class="wrap"><h1 style="font-size:26px;margin-bottom:10px">Settings</h1><div class="card">${settingsBody(false)}</div>
    <div class="sect">AI model</div><div class="card"><b>Quran recognizer</b><div class="mut sm" style="margin-top:4px">One small model follows your recitation and checks its letters and vowels.<br>Runs entirely on your device (${rec.phone ? 'the phone’s own engine' : 'WebAssembly, ' + (self.crossOriginIsolated ? 'multi-threaded' : 'single-thread')}). Your voice never leaves it.<br>${rec.pace ? `Speed on this device: ${Math.round(rec.pace)} ms per check.<br>` : ''}Built on quran-asr-small (Abdou) and taught by Muaalem (obadx), both MIT.</div></div>
    <div class="sect">Data</div><div class="card row"><div class="grow"><b>Reset progress</b><div class="mut sm">Clears streak, sessions, bookmarks and mistakes.</div></div><button class="btn sm ghost" id="reset">Reset</button></div></div>`;
  bindSettings(view);
  $('#reset').onclick = () => { if (confirm('Delete all progress, bookmarks and mistakes?')) { D.pos = { s: 1, a: 1 }; D.days = {}; D.sessions = []; D.mistakes = {}; D.bookmarks = []; save(); toast('Progress reset'); } };
}

/* ============ AI TAJWEED TEACHER (local Muaalem helper) ============ */
/* The teacher checks how long sounds are held, after a session, with a much larger model. It runs on this computer (the Windows
 * app), on the server in config.json, or on one set in Settings. ?judge=PORT takes another port of this computer, for testing
 * (never another server: a link must not decide where a recitation is sent). */
let HELPER = 'http://127.0.0.1:8765', JUDGE_KEY = '';
function judgeTarget(cfg = {}) {
  const q = new URLSearchParams(location.search).get('judge');
  const url = /^\d+$/.test(q) ? 'http://127.0.0.1:' + q : (S.judgeUrl || cfg.judge || 'http://127.0.0.1:8765');
  HELPER = url.replace(/\/+$/, ''); JUDGE_KEY = cfg.key || '';
}
const judgeFetch = (path, opts = {}) => fetch(HELPER + path, { ...opts, headers: { ...(opts.headers || {}), ...(JUDGE_KEY ? { 'X-Ekraa-Key': JUDGE_KEY } : {}) } });
const MADD = { short: [2, 4, 2], standard: [4, 4, 4], long: [5, 5, 6] };
/** load: also have it load its model (on this computer it does so only when it is needed) */
async function judgeServerStatus(load) {
  try { const c = new AbortController(); setTimeout(() => c.abort(), 1200); const r = await judgeFetch(load ? '/load' : '/status', { signal: c.signal, method: load ? 'POST' : 'GET' }); return await r.json(); } catch { return null; }
}
function clearTajweedMarks() { R?.els?.forEach(el => { el.classList.remove('tjerr', 'sperr'); el.removeAttribute('data-tj'); }); if (R) R.tj = {}; }
async function tajweedCard(box) {
  if (!box) return;
  const draw = html => { if (box.isConnected) box.innerHTML = html; };
  const adv = '<div class="mut" style="font-size:11px;margin-top:10px;line-height:1.4">AI advisory: this teacher is an AI model that may make mistakes. It is for assistance only and must not be relied upon. It is not a replacement for a proficient, authorized teacher, because the Quran is only received through oral transmission (mushafahah).</div>';
  const st = await judgeServerStatus();
  const last = R?.last;
  if (!last || !last.counted.length) { draw(`<b>AI tajweed teacher</b><div class="mut sm">Recite at least one full ayah to enable the check.</div>`); return; }
  if (!st) { draw(`<b>AI tajweed teacher</b><div class="mut sm" style="margin:4px 0 8px">Checks elongation (madd), nasal sounds (ghunnah), letters and vowels with the Muaalem model. It runs on your computer — start it with <code>python serve.py --tajweed</code> (or <code>helper\\run-helper.bat</code>), then reopen this summary.</div>${adv}`); return; }
  if (!st.ready && !st.idle) { draw(`<b>AI tajweed teacher</b><div class="mut sm">${st.error ? 'Model failed: ' + esc(st.error) : 'The model is still loading… try again in a moment.'}</div><button class="btn sm ghost" data-retry style="margin-top:8px">Retry</button>${adv}`); $('[data-retry]', box).onclick = () => tajweedCard(box); return; }
  draw(`<div class="row"><div class="grow"><b>AI tajweed teacher</b><div class="mut sm">${last.counted.length} ayah${last.counted.length > 1 ? 's' : ''} ready · ${st.ready ? 'runs on ' + esc(st.device.toUpperCase()) : 'the teacher loads when you start the check'}</div></div><button class="btn sm" data-tj>Check tajweed</button></div><div id="tjout"></div>${adv}`);
  $('[data-tj]', box).onclick = async e => {
    const btn = e.currentTarget; btn.disabled = true;
    for (let n = 0, now = st; !now?.ready && !now?.error && n < 90; n++) { btn.textContent = 'Loading…'; now = await judgeServerStatus(true); if (!now?.ready) await new Promise(f => setTimeout(f, 1000)); }
    btn.textContent = 'Analyzing…';
    await runTajweed(last, $('#tjout', box), btn);
  };
}
/* The spelling judge (js/judge.js). The live follower leans towards the words it expects, so it cannot be trusted with mistakes:
 * the sounds the same model writes down are compared with the text, and that decides what is green and what is red. */
const wordAt = k => { const e = R.E[Math.min(k, R.E.length - 1)]; return { a: R.s.ayahs[e.ai].i, w: e.wi }; };
function newJudge(sess, k) {
  const { a, w } = wordAt(k); sess.judge = new Judge(R.s.n, a, w);
  sess.ruled = new Map([...(sess.ruled || [])].filter(x => x[0] < k || x[1].mark !== 'ok')); // word -> {mark, st, live: its stretch is still being said, left: in a passage that was left out}
}
const RANK = { ok: 0, letter: 1, skip: 1, sperr: 2 };
function applyJudgement(sess, { words, skipped }) {
  const tr = sess.tr; let bad = 0; R.tj ||= {};
  for (const v of [...words, ...skipped.map(x => ({ ...x, left: true }))]) {
    const k = R.E.findIndex(x => x.wi === v.w && R.s.ayahs[x.ai].i === v.a), el = R.els[k]; if (!el) continue;
    const gone = v.left || (!v.ok && v.heard.length < 0.35 * v.expected.length); // not said, or another word in its place
    const mark = gone ? 'skip' : v.ok ? 'ok' : v.soft || v.unsure ? 'letter' : 'sperr', old = sess.ruled.get(k);
    if (old && (v.left || (!old.live && !old.left && RANK[mark] <= RANK[old.mark]))) continue; // a mistake already made stays, even if the word is read right later; a passage that was left out may still be read
    if (sess.active && !gone) tr.reach(k, v.row * 640); // the cursor follows over a word or two; a bigger gap is for the follower to judge (tr.leapt)
    if (old?.mark === mark) { old.live &&= !!v.live; old.left &&= !!v.left; continue; }
    const st = v.ok ? ST.OK : gone ? ST.SKIPPED : !v.unsure && v.n > 0.6 * v.expected.length ? ST.WRONG : ST.LETTER;
    sess.ruled.set(k, { mark, st, live: !!v.live, left: !!v.left });
    el.classList.remove('ok', 'wait', 'letter', 'wrong', 'skip', 'sperr'); el.classList.add(mark); el.removeAttribute('data-h'); el.dataset.j = '1';
    tr.fin[k] = 1; tr.st[k] = st; tr.heard[k] = '';
    if (mark === 'sperr' || mark === 'skip') bad++;
    const why = v.ok ? '' : gone ? 'This word was not heard' : v.soft ? `The ${v.letters[0]} sounded light, like ${v.letters[1]}. Raise the back of your tongue.` // yellow: a heavy letter said lightly
      : v.unsure ? 'Check this word: it may not have sounded as written, but the judge is not sure' : 'It did not sound as written here';
    if (why) { R.tj[k] = [why]; el.dataset.tj = why; } else { delete R.tj[k]; el.removeAttribute('data-tj'); }
  }
  if (bad) sfx.mistake();
}
function audioSlice(last, a, b) { // samples [a, b) of the session audio
  const out = new Float32Array(Math.max(0, b - a)); let pos = 0;
  for (const c of last.chunks) { const s = Math.max(a - pos, 0), e = Math.min(b - pos, c.length); if (e > s) out.set(c.subarray(s, e), Math.max(pos - a, 0)); pos += c.length; if (pos >= b) break; }
  return out;
}
function rmsAt(last, a, n) { const seg = audioSlice(last, Math.max(0, a), Math.min(last.samples, a + n)); let e = 0; for (let i = 0; i < seg.length; i++) e += seg[i] * seg[i]; return Math.sqrt(e / Math.max(1, seg.length)); }
/** first sustained speech after `from` (ignores low-level tails of the previous ayah), minus a short lead-in */
function speechStart(last, from, to) {
  const W = 1280, level = rmsAt(last, to - 48000, 48000), thr = Math.max(0.01, 0.5 * level);
  for (let t = from; t + 2 * W <= to; t += W) if (rmsAt(last, t, W) > thr && rmsAt(last, t + W, W) > thr) return Math.max(from, t - 4800);
  return from;
}
/** where the ayah really ends: first real pause after `from`; if the reciter never pauses before `cap`, the quietest spot (the breath between ayat) */
function speechEnd(last, from, cap) {
  const W = 1920, hi = Math.min(cap, last.samples), level = rmsAt(last, from - 24000, 24000), thr = Math.max(0.003, 0.12 * level);
  for (let t = Math.max(0, from - 8000); t + 3 * W <= hi; t += 640)
    if (rmsAt(last, t, W) < thr && rmsAt(last, t + W, W) < thr && rmsAt(last, t + 2 * W, W) < thr) return Math.min(hi, t + 2 * W + 3200);
  const lo = Math.max(0, from - 16000), es = []; for (let t = lo; t + W <= hi; t += 480) es.push([t, rmsAt(last, t, W)]);
  if (!es.length) return hi;
  const mn = Math.min(...es.map(x => x[1])), pick = es.find(x => x[1] <= mn * 1.5 + 0.002);
  return Math.min(hi, pick[0] + W + 3200);
}
async function runTajweed(last, out, btn) {
  const preset = MADD[S.madd] || MADD.standard, results = [];
  out.innerHTML = '<div class="mut sm" style="margin-top:10px" id="tjp"></div>';
  const bounds = []; let prevEnd = null;
  last.counted.forEach((ai, i) => {
    const nextStart = last.ayahStart[ai + 1]; // when the next ayah was first heard (it lags the real start by ~0.5 s)
    const cap = nextStart !== undefined ? Math.min(last.ayahEnd[ai] + 96000, Math.max(last.ayahEnd[ai], nextStart - 8000)) : last.samples;
    const end = speechEnd(last, last.ayahEnd[ai], cap);
    const start = last.restart?.[ai] ?? prevEnd ?? Math.max(0, (last.ayahStart[ai] ?? 0) - 24000);
    bounds.push({ ai, a: speechStart(last, start, end), b: end }); prevEnd = end;
  });
  for (let i = 0; i < bounds.length; i++) {
    const { ai, a, b } = bounds[i]; const ay = R.s.ayahs[ai];
    $('#tjp', out) && ($('#tjp', out).textContent = `Analyzing ayah ${ay.i} (${i + 1}/${bounds.length})…`);
    if (b - a < 16000 * 0.6) continue;
    const pcm = audioSlice(last, a, b);
    try {
      const r = await judgeFetch(`/analyze?s=${R.s.n}&a=${ay.i}&monfasel=${preset[0]}&mottasel=${preset[1]}&aared=${preset[2]}`, { method: 'POST', body: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) });
      const j = await r.json(); if (j.error) throw new Error(j.error); results.push({ ...j, ai });
    } catch (e) { results.push({ ai, error: String(e.message || e) }); }
  }
  paintTajweed(results);
  const real = results.reduce((n, r) => n + (r.issues || []).filter(x => x.kind !== 'unclear').length, 0);
  const KIND = { madd_short: 'warn', madd_long: 'warn', ghunna_short: 'warn', ghunna_long: 'warn', letter: 'bad', vowel: 'bad', missing: 'bad', extra: 'bad', unclear: 'mut' };
  const card = r => {
    const ay = R.s.ayahs[r.ai];
    const head = (pill, cls) => `<div class="row" style="margin-bottom:6px"><b class="grow">Ayah ${ay.i}</b><span class="pill ${cls}">${pill}</span></div>`;
    if (r.error) return `<div class="mi tjc">${head('could not check', 'warn')}<div class="mut sm">${esc(r.error)}</div></div>`;
    if (r.unclear) return `<div class="mi tjc">${head('audio unclear', 'warn')}<div class="sm">The model could not hear this ayah clearly enough to judge it (background noise, or the start or end was cut off). Recite it again a little slower and closer to the microphone.</div><button class="btn sm ghost" data-redo="${r.ai}" style="margin-top:8px;align-self:flex-start">Recite this ayah again</button></div>`;
    if (!r.issues.length) return `<div class="mi tjc">${head('sounds right ✓', 'brand')}<div class="mut sm">No difference from the standard reading.</div></div>`;
    return `<div class="mi tjc">${head(r.issues.length + ' to review', 'warn')}${r.issues.map(x => {
      const w = ay.words[x.word], k = KIND[x.kind] || 'warn';
      return `<div class="tji ${k}"><div class="ar tjw">${esc(w ? w.plain : '')}</div><div class="grow"><span class="tjtag ${k}">${esc(x.tag || x.kind)}</span><div class="sm" style="margin-top:3px">${esc(x.msg)}</div>${x.tip ? `<div class="mut sm" style="margin-top:2px">💡 ${esc(x.tip)}</div>` : ''}</div><button class="ib" data-hearw="${r.ai}:${+x.word}" title="Hear the correct word">${ic('volume')}</button></div>`;
    }).join('')}</div>`;
  };
  out.innerHTML = `<div style="margin-top:12px"><div class="sm" style="margin-bottom:8px"><b>${real ? real + ' thing' + (real > 1 ? 's' : '') + ' to practise' : 'Nothing to correct'}</b> <span class="mut">· compared with the standard Hafs reading (madd ${esc(S.madd)})</span></div>${results.map(card).join('') || '<div class="mut sm">Nothing to analyze.</div>'}${real ? '<div class="mut sm" style="margin-top:6px">Marked words are underlined in the text. Tap the speaker to hear the correct word.</div>' : ''}</div>`;
  out.onclick = e => {
    const h = e.target.closest('[data-hearw]'), rd = e.target.closest('[data-redo]');
    if (h) { const [ai, wi] = h.dataset.hearw.split(':').map(Number); player.src = wordAudioUrl(R.s.n, R.s.ayahs[ai].i, wi + 1); player.playbackRate = 1; player.play().catch(() => toast('Word audio unavailable')); }
    if (rd) { closeSheet(); const ai = +rd.dataset.redo; selectAyah(ai); startSession(ai); }
  };
  btn.textContent = 'Check again'; btn.disabled = false;
}
function paintTajweed(results) {
  clearTajweedMarks();
  for (const r of results) {
    if (!r.issues) continue;
    const first = R.firstE[r.ai], n = (R.firstE[r.ai + 1] ?? R.E.length) - first;
    for (const x of r.issues) { if (x.word >= n || x.kind === 'unclear') continue; const k = first + x.word; (R.tj[k] = R.tj[k] || []).push(x.msg); const el = R.els[k]; if (el) { el.classList.add('tjerr'); el.dataset.tj = R.tj[k].join(' · '); } }
  }
}

/* ============ boot ============ */
(async () => {
  const sw = !navigator.webdriver && location.hostname !== 'appassets.androidplatform.net' && navigator.serviceWorker, firstVisit = sw && !sw.controller;
  if (sw) sw.register('sw.js').catch(() => {}); // works offline after the first visit
  judgeTarget(await fetch('config.json', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})));
  try { await Q.load(); } catch (e) { view.innerHTML = '<div class="loading">Could not load Quran data. Run <code>python tools/build_data.py</code> once, then start the app with <code>python serve.py</code>.</div>'; console.error(e); return; }
  window.__app = { Q, rec, get R() { return R; }, D };
  navigator.storage?.getDirectory?.()?.then(async d => { for (const n of ['judge.web.onnx', 'judge.web.onnx.part', 'judge.int8.onnx']) await d.removeEntry(n).catch(() => {}); }).catch(() => {}); // the old 611 MB judge, no longer used
  router();
  // warm the AI model in the background so the first recitation starts instantly
  setTimeout(async () => {
    await ensureModelQuiet();
    if (!firstVisit || !sw.controller) return; // what was loaded before sw.js took over goes into its store now
    const own = performance.getEntriesByType('resource').map(r => r.name).filter(u => u.startsWith(location.origin));
    for (const u of new Set(['./', 'js/mic-worklet.js', ...own].map(u => new URL(u, location.href).href))) await fetch(u).catch(() => {});
  }, 800);
})();
async function ensureModelQuiet() { try { await loadModel(); } catch (e) { console.warn('model preload failed', e); } }
