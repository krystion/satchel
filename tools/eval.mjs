// Retrieval check: does the right article come back for real research questions?
// usage: node tools/eval.mjs [dataDir] > proof/retrieval.json
import fs from 'node:fs';
import path from 'node:path';
import { Index, comparisonParts } from '../search-core.js';

const DIR = process.argv[2] || 'data';
const rd = (f) => fs.readFileSync(path.join(DIR, f));
const arr = (f, T) => { const b = rd(f); return new T(b.buffer, b.byteOffset, b.byteLength / T.BYTES_PER_ELEMENT); };
const index = new Index({
  terms: JSON.parse(rd('terms.json')), df: arr('df.bin', Uint32Array), offsets: arr('off.bin', Uint32Array),
  postings: new Uint8Array(rd('post.bin')), lens: arr('len.bin', Uint16Array), pdoc: arr('pdoc.bin', Uint16Array),
  docs: JSON.parse(rd('docs.json')),
});

// question, any of these article titles counts as a hit, kind
const SET = [
  ['Difference between heat exhaustion and heat stroke', ['Heat stroke', 'Heat exhaustion'], 'compare'],
  ['How long should water boil to be safe to drink?', ['Boiling', 'Water purification', 'Portable water purification'], 'practical'],
  ['How did the printing press change Europe?', ['Printing press'], 'explain'],
  ['Compare the Roman Republic and the Roman Empire', ['Roman Republic', 'Roman Empire'], 'compare'],
  ['Travelling around Japan by train', ['Japan', 'Rail travel in Japan'], 'travel'],
  ['How do I ask for water in Spanish?', ['Spanish phrasebook'], 'phrase'],
  ['Why do vaccines need booster doses?', ['Vaccine', 'Vaccination', 'Booster dose'], 'explain'],
  ['What causes the seasons on Earth?', ['Season', 'Axial tilt'], 'explain'],
  ['How is a snake bite treated?', ['Snakebite'], 'first aid'],
  ['Why did the Bronze Age end?', ['Bronze Age', 'Late Bronze Age collapse'], 'history'],
  ['How does CPR work and when should you start it?', ['Cardiopulmonary resuscitation'], 'first aid'],
  ['What to do if someone is choking', ['Choking', 'Abdominal thrusts'], 'first aid'],
  ['Signs of hypothermia', ['Hypothermia'], 'first aid'],
  ['How does altitude sickness happen and how is it prevented?', ['Altitude sickness'], 'travel health'],
  ['How does photosynthesis turn light into sugar?', ['Photosynthesis'], 'science'],
  ['Why is the sky blue?', ['Rayleigh scattering', 'Sky', 'Diffuse sky radiation'], 'science'],
  ['What is the difference between a virus and a bacterium?', ['Virus', 'Bacteria'], 'compare'],
  ['How do antibiotics stop infections and why does resistance develop?', ['Antibiotic', 'Antimicrobial resistance'], 'medicine'],
  ['What started the First World War?', ['World War I', 'Causes of World War I'], 'history'],
  ['How did the Silk Road connect China and Europe?', ['Silk Road'], 'history'],
  ['Compare capitalism and socialism', ['Capitalism', 'Socialism'], 'compare'],
  ['How does inflation affect savings?', ['Inflation'], 'economics'],
  ['What is the theory of evolution by natural selection?', ['Natural selection', 'Evolution'], 'science'],
  ['How do vaccines work?', ['Vaccine', 'Vaccination'], 'medicine'],
  ['How does a nuclear reactor produce electricity?', ['Nuclear reactor', 'Nuclear power'], 'technology'],
  ['What is the difference between weather and climate?', ['Weather', 'Climate'], 'compare'],
  ['How do plate tectonics cause earthquakes?', ['Plate tectonics', 'Earthquake'], 'science'],
  ['Who was Genghis Khan and why did the Mongol Empire grow so fast?', ['Genghis Khan', 'Mongol Empire'], 'history'],
  ['What is Buddhism about?', ['Buddhism'], 'religion'],
  ['What should I see in Rome?', ['Rome'], 'travel'],
  ['Getting around Istanbul', ['Istanbul'], 'travel'],
  ['Is it safe to drink tap water in Mexico?', ['Mexico', 'Water purification'], 'travel'],
  ['How do I say thank you in Japanese?', ['Japanese phrasebook'], 'phrase'],
  ['Numbers in French', ['French phrasebook'], 'phrase'],
  ['How to treat a burn', ['Burn', 'First aid'], 'first aid'],
  ['What is the recovery position?', ['Recovery position'], 'first aid'],
  ['How do you purify water without boiling it?', ['Portable water purification', 'Water purification', 'Solar water disinfection', 'Water chlorination'], 'practical'],
  ['How to navigate with a compass and map', ['Orienteering', 'Compass', 'Navigation', 'Topographic map'], 'practical'],
  ['How do lithium-ion batteries degrade?', ['Lithium-ion battery'], 'technology'],
  ['What was the Industrial Revolution and why did it begin in Britain?', ['Industrial Revolution'], 'history'],
  ['How does the immune system fight a virus?', ['Immune system', 'Virus'], 'science'],
  ['What is the difference between a democracy and a republic?', ['Democracy', 'Republic'], 'compare'],
  ['How did the Black Death affect medieval Europe?', ['Black Death'], 'history'],
  ['Why do we have leap years?', ['Leap year', 'Calendar', 'Gregorian calendar'], 'science'],
  ['How does GPS know where I am?', ['Global Positioning System'], 'technology'],
  ['Malaria prevention when travelling', ['Malaria'], 'travel health'],
  ['What is the Great Barrier Reef and why is it threatened?', ['Great Barrier Reef', 'Coral reef'], 'nature'],
  ['Explain supply and demand', ['Supply and demand'], 'economics'],
  ['Compare Plato and Aristotle', ['Plato', 'Aristotle'], 'compare'],
  ['How do tsunamis form?', ['Tsunami'], 'science'],
];

const missing = [];
const rows = [];
let h1 = 0, h5 = 0, rr = 0, judged = 0;
for (const [q, want, kind] of SET) {
  const present = want.filter((t) => index.docs.titles.includes(t));
  if (!present.length) { missing.push(q); continue; }
  const parts = comparisonParts(q);
  let hits;
  if (parts) {
    const a = index.search(parts[0], { k: 3 }), b = index.search(parts[1], { k: 3 }), c = index.search(q, { k: 6 });
    const seen = new Set(); hits = [];
    for (let i = 0; i < 6; i++) for (const l of [a, b, c]) if (l[i] && !seen.has(l[i].pid)) { seen.add(l[i].pid); hits.push(l[i]); }
    hits = hits.slice(0, 6);
  } else hits = index.search(q, { k: 6 });
  const titles = hits.map((h) => index.docs.titles[h.doc]);
  const rank = titles.findIndex((t) => present.includes(t));
  judged++;
  if (rank === 0) h1++;
  if (rank >= 0 && rank < 5) h5++;
  if (rank >= 0) rr += 1 / (rank + 1);
  rows.push({ q, kind, want: present, rank: rank < 0 ? null : rank + 1, top: titles.slice(0, 4) });
}
const out = {
  built: new Date().toISOString(),
  questions: judged,
  hitAt1: +(h1 / judged).toFixed(3),
  hitAt5: +(h5 / judged).toFixed(3),
  mrr: +(rr / judged).toFixed(3),
  notInLibrary: missing,
  rows,
};
console.log(JSON.stringify(out, null, 1));
