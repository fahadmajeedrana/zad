// Data: see qac-overlap.mjs. Usage: node scripts/analysis/qac-lemmas.mjs .cache/qac.txt
// How many Quranic lemmas cover how much of the text (word stems, with/without particles).
import fs from 'node:fs';
const lem = new Map(), lemNP = new Map(); let tok = 0, tokNP = 0;
const pos = new Map();
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line.startsWith('(') || !line.includes('STEM|')) continue;
  const f = line.split('\t')[3];
  const l = f.match(/LEM:([^|]+)/)?.[1]; const p = f.match(/POS:([^|]+)/)?.[1];
  if (!l) continue;
  tok++; lem.set(l, (lem.get(l) || 0) + 1); pos.set(l, p);
  if (['N', 'V', 'ADJ', 'PN'].includes(p)) { tokNP++; lemNP.set(l, (lemNP.get(l) || 0) + 1); }
}
const curve = (m, total) => { const s = [...m.values()].sort((a, b) => b - a); let acc = 0; const out = {}; s.forEach((c, i) => { acc += c; for (const t of [50, 60, 70, 80, 90]) if (!out[t] && acc / total >= t / 100) out[t] = i + 1; }); return { lemmas: s.length, ...out }; };
console.log('all word stems (incl. particles/pronouns): tokens', tok, curve(lem, tok));
console.log('nouns, verbs, adjectives, names only:      tokens', tokNP, curve(lemNP, tokNP));
const byPos = {}; for (const [l, c] of lemNP) { const p = pos.get(l); byPos[p] = (byPos[p] || 0) + 1; } console.log('distinct content lemmas by POS', byPos);
