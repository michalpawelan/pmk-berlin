// Regression test: zwei Termine mit gleichem Titel duerfen sich nicht ueberdecken.
// Run: node scripts/test-event-ids.cjs
// Bug (Kinga, 05./06.12.2026): Die Termin-ID wurde nur aus dem Titel gebaut.
// "Katecheza dla Maluszków" (Juni) und "Katecheza dla maluszków" (Oktober)
// bekamen dieselbe ID, die Detailseite zeigte immer den alten Juni-Termin.
// Der Helfer steht absichtlich identisch in main.js (Karten-Links) und
// js/events-manager.js (Detailseite); dieser Test prueft beide Kopien.
const fs = require('fs');
const path = require('path');

const BEGIN = '/* EVENT-IDS:BEGIN */';
const END = '/* EVENT-IDS:END */';

function load(file) {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const a = src.indexOf(BEGIN);
  const b = src.indexOf(END);
  if (a < 0 || b < 0) throw new Error(`Marker fehlen in ${file}`);
  const block = src.slice(a, b + END.length);
  // eslint-disable-next-line no-new-func
  const api = new Function(`${block}\nreturn { assignEventIds, findEventById };`)();
  return { block, api };
}

let fail = 0;
function check(label, ok, extra) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !extra ? '' : '  ' + extra}`);
}

const main = load('main.js');
const mgr = load('js/events-manager.js');
check('Helfer in main.js und events-manager.js identisch', main.block === mgr.block);

for (const [name, { api }] of [['main.js', main], ['events-manager.js', mgr]]) {
  const { assignEventIds, findEventById } = api;
  const evs = assignEventIds([
    { title: 'Katecheza dla Maluszków', date: '2026-06-13' },
    { title: 'Katecheza dla maluszków', date: '2026-10-10' },
    { title: 'Festyn', date: '2026-12-20', time: '10:00' },
    { title: 'Festyn', date: '2026-12-20', time: '16:00' },
    { title: 'Ąę Śż', date: '' },
  ]);
  const ids = evs.map(e => e.id);
  check(`[${name}] alle IDs verschieden`, new Set(ids).size === ids.length, JSON.stringify(ids));
  check(`[${name}] ID enthaelt Titel + Datum`, ids[1] === 'katecheza-dla-maluszkow-2026-10-10', ids[1]);
  check(`[${name}] gleicher Titel + Tag bekommt Zusatz`, ids[2] === 'festyn-2026-12-20' && ids[3] === 'festyn-2026-12-20-2', `${ids[2]} ${ids[3]}`);
  check(`[${name}] polnische Zeichen werden umgeschrieben`, ids[4] === 'ae-sz', ids[4]);

  const oct = findEventById(evs, 'katecheza-dla-maluszkow-2026-10-10', '2026-12-06');
  check(`[${name}] neue ID findet den Oktober-Termin`, oct && oct.date === '2026-10-10');

  // Alte Links (?id=nur-titel) duerfen nicht ins Leere laufen:
  // naechster kommender Termin, sonst der juengste vergangene.
  const old = findEventById(evs, 'katecheza-dla-maluszkow', '2026-12-06');
  check(`[${name}] alter Link ohne Datum -> juengster Termin`, old && old.date === '2026-10-10', old && old.date);
  const oldFuture = findEventById(evs, 'katecheza-dla-maluszkow', '2026-06-01');
  check(`[${name}] alter Link ohne Datum -> naechster kommender`, oldFuture && oldFuture.date === '2026-06-13', oldFuture && oldFuture.date);
  check(`[${name}] unbekannte ID -> nichts`, findEventById(evs, 'gibt-es-nicht', '2026-12-06') === undefined);
}

console.log(fail ? `\n${fail} FAIL` : '\nalle gruen');
process.exit(fail ? 1 : 0);
