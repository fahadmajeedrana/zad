// Data: Quranic Arabic Corpus morphology 0.4 (Kais Dukes, GPL; https://corpus.quran.com). Not committed;
// download it first, e.g. from the CLTK mirror:
//   curl -L -o .cache/qac.txt https://raw.githubusercontent.com/cltk/arabic_morphology_quranic-corpus/master/quranic-corpus-morphology-0.4.txt
//   npm run content && node scripts/analysis/qac-overlap.mjs .cache/qac.txt .
// Overlap between Safwat-ul-Masadir (our masadir list) and Quranic verbs (Quranic Arabic Corpus 0.4).
// usage: node overlap.mjs <qac-morphology.txt> <zad-repo-dir>
import fs from 'node:fs';
import path from 'node:path';

const [qacFile, repo] = process.argv.slice(2);
const BW = { A: 'ء', "'": 'ء', '>': 'ء', '<': 'ء', '&': 'ء', '}': 'ء', b: 'ب', t: 'ت', v: 'ث', j: 'ج', H: 'ح', x: 'خ', d: 'د', '*': 'ذ', r: 'ر', z: 'ز', s: 'س', $: 'ش', S: 'ص', D: 'ض', T: 'ط', Z: 'ظ', E: 'ع', g: 'غ', f: 'ف', q: 'ق', k: 'ك', l: 'ل', m: 'م', n: 'ن', h: 'ه', w: 'و', y: 'ي' };
const root2ar = (r) => [...r].map((c) => BW[c] || '?').join('');
const FORM_OF = { n: 'I', d: 'I', s: 'I', f: 'I', k: 'I', h: 'I', if: 'IV', tf: 'II', mf: 'III', ft: 'VIII', nf: 'VII', tfl: 'V', tfa: 'VI', st: 'X', fl: 'IX', fy: 'XII' };
const BAB_OF_VOWELS = { au: 'n', ai: 'd', ia: 's', aa: 'f', uu: 'k', ii: 'h' };

// ---- Quran ----
const verbs = new Map(); // 'root|form' → { tokens, perfV: Map, impfV: Map, lemma }
const vn = new Map(); // 'root|form' → tokens
const rootTok = new Map(); // root → tokens (all POS)
const VOW = 'aiu';
const vowelAfter = (s, ch, fromIdx = 0) => {
  const i = s.indexOf(ch, fromIdx);
  if (i < 0) return null;
  let j = i + 1;
  while (s[j] === '~') j++;
  return VOW.includes(s[j]) ? s[j] : null;
};
for (const line of fs.readFileSync(qacFile, 'utf8').split('\n')) {
  if (!line.startsWith('(')) continue;
  const [, form, , feat] = line.split('\t');
  const root = feat.match(/ROOT:([^|]+)/)?.[1];
  if (!root) continue;
  const r = root2ar(root);
  rootTok.set(r, (rootTok.get(r) || 0) + 1);
  const vf = feat.match(/\|\(([IVX]+)\)\|/)?.[1] || 'I';
  if (feat.includes('POS:V|')) {
    const k = r + '|' + vf;
    if (!verbs.has(k)) verbs.set(k, { tokens: 0, perfV: new Map(), impfV: new Map(), lemma: feat.match(/LEM:([^|]+)/)?.[1], root });
    const v = verbs.get(k);
    v.tokens++;
    // form-I bab evidence for sound roots (no weak letter / hamza / doubled)
    if (vf === 'I' && root.length === 3 && !/[wyA]/.test(root) && root[1] !== root[2] && !feat.includes('PASS')) {
      const [r1, r2] = root;
      const i1 = form.indexOf(r1);
      if (i1 >= 0) {
        const vow = vowelAfter(form, r2, i1 + 1);
        if (vow) {
          const bucket = feat.includes('|PERF|') ? v.perfV : feat.includes('|IMPF|') ? v.impfV : null;
          if (bucket) bucket.set(vow, (bucket.get(vow) || 0) + 1);
        }
      }
    }
  } else if (feat.includes('|VN|')) {
    const k = r + '|' + vf;
    vn.set(k, (vn.get(k) || 0) + 1);
  }
}
const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
const quranBab = (v) => { const p = top(v.perfV), i = top(v.impfV); return p && i ? BAB_OF_VOWELS[p + i] || null : null; };

// ---- our masadir (same merge rule as the app) ----
const man = JSON.parse(fs.readFileSync(path.join(repo, 'src/generated/data-manifest.json'), 'utf8'));
const core = JSON.parse(fs.readFileSync(path.join(repo, 'public', man.files.core), 'utf8'));
const DATA = core.masadir.map(([m, r, b, u]) => ({ m, r, b, u }));
for (const v of core.verbs) {
  const [bk, , , , , ms, r, u, , b] = v;
  if (!b || [...r].length !== 3 || DATA.some((d) => d.r === r && d.b === b)) continue;
  DATA.push({ m: ms.split('/')[0], r, b, u, src: bk });
}
const norm = (r) => r.replace(/[أإؤئآ]/g, 'ء').replace(/ى/g, 'ي');

let rootHit = 0, formHit = 0, vnHit = 0, babChecked = 0, babSame = 0;
const ownOnly = DATA.filter((d) => !d.src);
const rows = [];
const covered = new Set();
for (const d of DATA) {
  const r = norm(d.r), f = FORM_OF[d.b];
  const v = verbs.get(r + '|' + f);
  if (rootTok.has(r)) rootHit++;
  if (v) { formHit++; covered.add(r + '|' + f); }
  if (vn.has(r + '|' + f)) vnHit++;
  let qb = null;
  if (v && f === 'I') { qb = quranBab(v); if (qb) { babChecked++; if (qb === d.b) babSame++; } }
  rows.push({ ...d, tokens: v?.tokens || 0, vn: vn.get(r + '|' + f) || 0, qb });
}

// ---- reverse: Quranic verbs covered by our list ----
const allVerbTokens = [...verbs.values()].reduce((a, v) => a + v.tokens, 0);
const coveredTokens = [...covered].reduce((a, k) => a + verbs.get(k).tokens, 0);
const missing = [...verbs.entries()].filter(([k]) => !covered.has(k)).sort((a, b) => b[1].tokens - a[1].tokens);
const pct = (a, b) => `${a}/${b} (${Math.round((100 * a) / b)}%)`;

console.log('== Our masadir (380 = 305 own + 75 from verb vocab) vs Quran ==');
console.log('root occurs in the Quran (any word):     ', pct(rootHit, DATA.length));
console.log('root + same verb form used as a verb:    ', pct(formHit, DATA.length));
console.log('same form\'s masdar itself occurs (VN):    ', pct(vnHit, DATA.length));
console.log(`form-I bab checkable (sound roots): ${babChecked}; same bab as ours: ${pct(babSame, babChecked)}`);
const own = rows.filter((x) => !x.src);
console.log(`(own 305 only: verb form in Quran ${pct(own.filter((x) => x.tokens).length, own.length)})`);
console.log('\n== Quranic verbs ==');
console.log('distinct root+form verbs in Quran:        ', verbs.size);
console.log('covered by our masadir:                   ', pct(covered.size, verbs.size));
console.log('Quranic verb OCCURRENCES covered:          ', pct(coveredTokens, allVerbTokens));
console.log('\nTop 40 most frequent Quranic verbs NOT in our list (root, form, occurrences, lemma):');
console.log(missing.slice(0, 40).map(([k, v]) => `${k.replace('|', ' ')} ${v.tokens} ${v.lemma}`).join('\n'));
console.log('\nOur masadir NOT used as verbs in the Quran (sample):');
console.log(rows.filter((x) => !x.tokens).slice(0, 25).map((x) => `${x.m} ${x.r} ${x.b}`).join('  ·  '));
console.log('\nForm-I bab disagreements (ours vs Quran evidence):');
console.log(rows.filter((x) => x.qb && x.qb !== x.b).map((x) => `${x.m} ${x.r}: ours ${x.b}, Quran ${x.qb}`).join('\n'));
const cum = []; let acc = 0; missing.forEach(([, v], i) => { acc += v.tokens; if ([50, 100, 200].includes(i + 1)) cum.push(`+top ${i + 1} missing → ${Math.round((100 * (coveredTokens + acc)) / allVerbTokens)}%`); });
console.log('\nCoverage if we add the most frequent missing verbs:', cum.join(', '));
