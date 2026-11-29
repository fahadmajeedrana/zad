// تلاش بالمعنی (experimental): ask in your own words, get the books' own passages back.
// Retrieval only — no AI-written answers. Runs fully in the browser; works offline once the
// model has been downloaded.
import { useEffect, useMemo, useRef, useState } from 'react';
import { loadData } from '../../data/loader';
import { navigate, useRoute, type View } from '../../router';
import { getPref, usePref } from '../../state/prefs';
import { Empty, RichText, SayButton, SectionTitle } from '../../ui/controls';
import { buildLexicon, hasLatin, lexiconTexts, transliterate, type LexEntry } from '../../core/roman';
import { collectUnits, pickAnswer, type Books, type Picked } from './answer';
import { decodeIndex, embedPassages, embedQuery, loadModel, onModelProgress, rank, type Hit, type RefKey, type SemanticIndex } from './semantic';

const KINDS: [string, string, string[] | null][] = [
  ['all', 'سب', null], ['fiqh', 'فقہ', ['fiqh']], ['hadith', 'احادیث', ['hadith']], ['uhadith', 'اصول حدیث', ['uhadith']],
  ['tafsir', 'اصول تفسیر', ['tafsir']], ['guide', 'قواعد', ['guide']],
];
const EXAMPLES = ['وضو کن چیزوں سے ٹوٹ جاتا ہے؟', 'زکوٰۃ کن لوگوں کو دی جا سکتی ہے؟', 'قرآن کو ایک کتاب کی شکل میں کس نے جمع کیا؟', 'ضعیف اور موضوع حدیث میں فرق', 'ماں باپ کے ساتھ اچھا سلوک', 'لازم اور متعدی فعل میں فرق', 'wuzu kin cheezon se toot jata hai?'];
const VIEW_OF: Record<RefKey, View> = { guide: 'qawaid', fiqh: 'fiqh', uhadith: 'uhadith', tafsir: 'tafsir' };
const BOOK_NAME: Record<RefKey, string> = { guide: 'قواعد', fiqh: 'کتاب الفقہ', uhadith: 'اصول حدیث', tafsir: 'اصول تفسیر' };

type ModelState = 'unknown' | 'loading' | 'ready' | 'error';

let indexPromise: Promise<SemanticIndex> | null = null;
const getIndex = () => (indexPromise ??= loadData('semantic').then(decodeIndex).catch((e) => { indexPromise = null; throw e; }));

// Roman Urdu support: vocabulary learned from the books themselves (built once, ~100 ms).
let lexPromise: Promise<LexEntry[]> | null = null;
const getLexicon = () => (lexPromise ??= Promise.all([loadData('guide'), loadData('fiqh'), loadData('uhadith'), loadData('tafsir'), loadData('hadith')])
  .then(([g, f, u, t, h]) => buildLexicon(lexiconTexts([g, f, u, t], h)))
  .catch((e) => { lexPromise = null; throw e; }));

export function SemanticSearch() {
  const [modelOk, setModelOk] = usePref('semModel', false);
  const [model, setModel] = useState<ModelState>('unknown');
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('all');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [asked, setAsked] = useState('');
  const [understood, setUnderstood] = useState('');
  const [answer, setAnswer] = useState<Picked[] | null>(null);
  const [answerBusy, setAnswerBusy] = useState(false);
  const [history, setHistory] = usePref<HistoryEntry[]>('semHistory', []);
  // Newest first; asking the same question again moves it to the top.
  const remember = (e: HistoryEntry) => setHistory([e, ...getPref<HistoryEntry[]>('semHistory', []).filter((h) => h.q !== e.q)].slice(0, HISTORY_MAX));
  const answerRun = useRef(0);
  // Result items quoted in the answer get highlighted: 'cardIndex:itemIndex' (-1 = hadith translation).
  const marked = useMemo(() => new Set((answer || []).map((p) => `${p.unit.hit}:${p.unit.item}`)), [answer]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [books, setBooks] = useState<Books>({});
  const [ms, setMs] = useState(0);
  const files = useRef(new Map<string, { loaded: number; total: number }>());
  const inputRef = useRef<HTMLInputElement>(null);
  const { view, params } = useRoute();
  const linkQ = view === 'search' ? params.get('q') : null;

  useEffect(() => onModelProgress((p) => {
    if (p.status === 'progress' && p.file && p.total) {
      files.current.set(p.file, { loaded: p.loaded || 0, total: p.total });
      let loaded = 0, total = 0;
      files.current.forEach((f) => { loaded += f.loaded; total += f.total; });
      setProgress({ loaded, total });
    }
  }), []);

  const startModel = async () => {
    setModel('loading');
    setError('');
    try {
      await loadModel(await getIndex());
      setModel('ready');
      setModelOk(true);
    } catch (e) {
      setModel('error');
      setError(navigator.onLine ? `ماڈل لوڈ نہیں ہو سکا: ${(e as Error).message}` : 'ماڈل ڈاؤن لوڈ کرنے کے لیے انٹرنیٹ درکار ہے۔');
    }
  };
  // Already downloaded on this device before: load it straight away (from cache, works offline).
  useEffect(() => { if (modelOk && model === 'unknown') startModel(); }, [modelOk]);

  const search = async (text: string) => {
    const query = text.trim();
    if (!query || model !== 'ready') return;
    setBusy(true);
    setError('');
    // Clear the previous answer at once so it never sits above the new results.
    const run = ++answerRun.current;
    setAnswer(null);
    try {
      const t0 = performance.now();
      const idx = await getIndex();
      // Roman Urdu → Urdu script (the model only understands Urdu script).
      const urdu = hasLatin(query) ? transliterate(await getLexicon(), query) : query;
      setUnderstood(urdu !== query ? urdu : '');
      const qv = await embedQuery(idx, urdu);
      const k = KINDS.find((x) => x[0] === kind)![2];
      const found = rank(idx, qv, k ? new Set(k) : null, 10);
      // Load the books the results come from (precached, so this is instant offline).
      const need = new Set(found.map((h) => h.ref[0]));
      const loaded: Books = { ...books };
      await Promise.all([...need].filter((d) => !loaded[d as keyof Books]).map(async (d) => {
        if (d === 'hadith') loaded.hadith = await loadData('hadith');
        else loaded[d as RefKey] = await loadData(d as RefKey);
      }));
      setBooks(loaded);
      setHits(found);
      setAsked(query);
      setMs(Math.round(performance.now() - t0));
      setBusy(false);
      // Second step: pick the best sentences from the top passages for the cited answer.
      if (run !== answerRun.current) return; // a newer search has started
      const units = collectUnits(found, loaded);
      if (units.length) {
        setAnswerBusy(true);
        const vecs = await embedPassages(idx, units.map((u) => u.embed));
        if (run === answerRun.current) {
          const picked = pickAnswer(units, vecs, qv);
          setAnswer(picked);
          remember({ q: query, urdu: urdu !== query ? urdu : undefined, at: Date.now(), answer: picked.map((p) => ({ text: p.unit.text, cite: citation(found[p.unit.hit], loaded) })) });
        }
      } else {
        remember({ q: query, urdu: urdu !== query ? urdu : undefined, at: Date.now(), answer: [] });
      }
    } catch (e) {
      setError(`تلاش نہیں ہو سکی: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      setAnswerBusy(false);
    }
  };
  // Opened from the header: put the cursor in the box. A ?q= link runs that question once the model is ready.
  useEffect(() => { if (view === 'search' && model === 'ready') inputRef.current?.focus(); }, [view, model]);
  useEffect(() => { if (linkQ && model === 'ready') { setQ(linkQ); search(linkQ); } }, [linkQ, model]);
  // Re-run when the filter changes.
  useEffect(() => { if (asked) search(asked); }, [kind]);

  const pct = progress && progress.total ? Math.round((progress.loaded / progress.total) * 100) : 0;
  const mb = (n: number) => (n / 1e6).toFixed(0);

  return (
    <>
      <SectionTitle title="کتابوں میں تلاش" sub="تجرباتی · اپنے الفاظ میں سوال لکھیں، اردو یا رومن اردو میں" />
      <div className="note sem-note">
        یہ صفحہ آپ کے سوال کے مطلب سے ملتے جلتے حصے کتابوں سے ڈھونڈ کر دکھاتا ہے اور اوپر انہی میں سے سب سے موزوں جملے حوالے کے ساتھ پیش کرتا ہے۔ کوئی بات اپنی طرف سے نہیں لکھی جاتی۔
      </div>

      {model !== 'ready' && (
        <div className="sem-model">
          {model === 'loading' ? (
            <>
              <div>ماڈل لوڈ ہو رہا ہے… {progress && progress.total > 1e6 ? `${mb(progress.loaded)} / ${mb(progress.total)} MB` : ''}</div>
              <div className="progress"><span className="bar"><i style={{ width: `${pct}%` }} /></span><span>{pct}%</span></div>
            </>
          ) : (
            <>
              <div>اس تلاش کے لیے ایک دفعہ تقریباً <b>120 MB</b> کا ماڈل ڈاؤن لوڈ ہوگا (وائی فائی بہتر ہے)۔ اس کے بعد یہ بغیر انٹرنیٹ کے بھی چلے گا۔</div>
              <button type="button" className="btn primary" onClick={startModel}>ماڈل ڈاؤن لوڈ کریں</button>
            </>
          )}
        </div>
      )}

      <div className="maker">
        <div className="row">
          <input ref={inputRef} className="sem-input" dir="auto" placeholder="مثلاً: وضو کن چیزوں سے ٹوٹ جاتا ہے؟ یا wuzu kin cheezon se toot jata hai" autoComplete="off" aria-label="سوال" value={q}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(q); }} disabled={model !== 'ready'} />
          <button type="button" className="btn accent" onClick={() => search(q)} disabled={model !== 'ready' || busy}>{busy ? '…' : 'تلاش'}</button>
        </div>
        {!hits && (
          <>
            <div className="examples sem-examples">
              <span>مثالیں:</span>
              {EXAMPLES.map((x) => <button type="button" key={x} disabled={model !== 'ready'} onClick={() => { setQ(x); search(x); }}>{x}</button>)}
            </div>
            <div className="note sem-hint">🎤 بول کر پوچھنا ہو تو کی بورڈ (Gboard) کا مائیک دبا کر اردو میں بولیں؛ رومن اردو میں لکھنا بھی ٹھیک ہے۔</div>
          </>
        )}
        <div className="filters">
          <div className="seg sem-kinds" role="group" aria-label="کتاب">
            {KINDS.map(([k, n]) => <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{n}</button>)}
          </div>
          {hits && <span className="count">{hits.length} نتائج · {ms} ms</span>}
        </div>
      </div>

      {understood && hits && <div className="note sem-understood">رومن اردو سے: <b>{understood}</b> <span className="muted">(غلط ہو تو اردو میں لکھیں)</span></div>}
      {error && <div className="warn">{error}</div>}
      {hits && hits.length === 0 && <Empty>کچھ نہیں ملا۔</Empty>}
      {hits && hits.length > 0 && (answerBusy || (answer && answer.length > 0)) && (
        <section className="sem-answer" aria-live="polite">
          <div className="sem-answer-head">
            <h3>کتابوں سے جواب <small>کتابوں کے اپنے جملے، حوالے کے ساتھ</small></h3>
            {answer && answer.length > 0 && (
              <SayButton sm lang="ur" label="جواب سنیں" text={speechOf(answer.map((p) => p.unit.text))}>
                <span className="sem-listen">سنیں</span>
              </SayButton>
            )}
          </div>
          {answerBusy && !answer ? <div className="muted">جواب تیار ہو رہا ہے…</div> : (
            <ol>
              {answer!.map((p, i) => (
                <li key={i}>
                  <span className="sem-quote"><RichText text={p.unit.text} q="" /></span>{' '}
                  <a className="sem-cite" href={`#sem-r${p.unit.hit + 1}`} onClick={(e) => { e.preventDefault(); document.getElementById(`sem-r${p.unit.hit + 1}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
                    [{p.unit.hit + 1}] {citation(hits[p.unit.hit], books)}
                  </a>
                </li>
              ))}
            </ol>
          )}
          <div className="note">یہ جملے خودکار طور پر چنے گئے ہیں اور کبھی سوال سے پوری طرح میل نہیں کھاتے؛ مکمل بات کے لیے نیچے پورا حوالہ پڑھیں۔ فتویٰ اور عملی مسائل کے لیے اپنے استاد سے رجوع کریں۔</div>
        </section>
      )}
      {hits && hits.length > 0 && (
        <div className="vtables sem-results">
          {hits.map((h, i) => <Result key={i} rank={i + 1} hit={h} books={books} marked={marked} />)}
        </div>
      )}
      {history.length > 0 && (
        <details className="sem-history" open={!hits}>
          <summary>پچھلے سوالات ({history.length})</summary>
          <ul>
            {history.map((h) => (
              <li key={h.at}>
                {/* Collapsed by default: only the question shows; tap to see the saved answer. */}
                <details className="sem-hitem">
                  <summary className="sem-hq">
                    <b dir="auto">{h.q}</b>
                    {h.urdu && <small> ({h.urdu})</small>}
                  </summary>
                  {h.answer.length > 0
                    ? <ol>{h.answer.map((a, i) => <li key={i}><RichText text={a.text} q="" /> <span className="sem-cite">{a.cite}</span></li>)}</ol>
                    : <div className="muted sem-hnone">کوئی جملہ محفوظ نہیں۔</div>}
                  <div className="sem-hactions">
                    {h.answer.length > 0 && (
                      <SayButton sm lang="ur" label="جواب سنیں" text={speechOf(h.answer.map((a) => a.text))}>
                        <span className="sem-listen">سنیں</span>
                      </SayButton>
                    )}
                    <button type="button" className="btn ghost sem-open" disabled={model !== 'ready'} onClick={() => { setQ(h.q); search(h.q); scrollTo({ top: 0, behavior: 'smooth' }); }}>دوبارہ پوچھیں ›</button>
                  </div>
                </details>
              </li>
            ))}
          </ul>
          <button type="button" className="btn ghost" onClick={() => setHistory([])}>سب مٹائیں</button>
        </details>
      )}
    </>
  );
}

/** Sentences joined for reading aloud: quote marks dropped, one full stop between sentences. */
const speechOf = (texts: string[]) => texts.map((t) => t.replace(/[«»"]/g, '').trim().replace(/[۔.]$/, '')).join('۔ ') + '۔';

// ---- question history (kept on this device only) ----
export interface HistoryEntry { q: string; urdu?: string; at: number; answer: { text: string; cite: string }[] }
const HISTORY_MAX = 30;

/** Short source line for a citation: book › topic, page — or part › باب, hadith number. */
function citation(hit: Hit, books: Books): string {
  const r = hit.ref;
  if (r[0] === 'hadith') {
    const part = books.hadith?.find((x) => x.k === r[1]);
    const bab = part?.b[r[2]];
    return part && bab ? `${part.n.replace('کتاب الحدیث · ', 'کتاب الحدیث، ')} › ${bab.t.split(' — ').pop()}، حدیث ${r[3]}` : '';
  }
  const t = books[r[0]]?.find((x) => x.k === r[1])?.x[r[2] - 1];
  return t ? `${BOOK_NAME[r[0]]} › ${t.t}${t.p ? `، ص ${t.p}` : ''}` : '';
}

function Result({ rank, hit, books, marked }: { rank: number; hit: Hit; books: Books; marked: Set<string> }) {
  const r = hit.ref;
  const isMarked = (item: number) => marked.has(`${rank - 1}:${item}`);
  const score = <span className="pill sem-score" title="مطابقت">{Math.round(hit.score * 100)}%</span>;
  if (r[0] === 'hadith') {
    const [, p, bi, n] = r;
    const part = books.hadith?.find((x) => x.k === p);
    const bab = part?.b[bi];
    const h = bab?.h.find((x) => x.n === n);
    if (!part || !bab || !h) return null;
    return (
      <article className="hcard sem-card" id={`sem-r${rank}`}>
        <div className="hh">
          <span className="hn">{rank}</span>
          <span className="sem-src">{part.n} · <span className="ar">{bab.t.split(' — ')[0]}</span> · حدیث {n}</span>
          {score}
        </div>
        <div className="ha" lang="ar" dir="rtl">{h.a}</div>
        <div className={`hu${isMarked(-1) ? ' sem-hit' : ''}`}><b>ترجمہ:</b>{h.u}</div>
        <div className="sem-foot">
          <span className="hs">{h.s}</span>
          <SayButton text={h.a.replace(/[﴾﴿]/g, '')} sm label="حدیث سنیں" />
          <button type="button" className="btn ghost sem-open" onClick={() => navigate('ahadith', { b: `${p}:${bi}` })}>باب کھولیں ›</button>
        </div>
      </article>
    );
  }
  const [d, s, n, a, b] = r;
  const sec = books[d]?.find((x) => x.k === s);
  const t = sec?.x[n - 1];
  if (!sec || !t) return null;
  const items = t.i.slice(a, b);
  return (
    <article className="rule sem-card sem-topic" id={`sem-r${rank}`}>
      <div className="sem-head">
        <span className="rn">{rank}</span>
        <div className="sem-title">
          <b>{t.t}</b>
          <small>{BOOK_NAME[d]} · {sec.n}{t.p ? ` · ص ${t.p}` : ''}</small>
        </div>
        {score}
      </div>
      <ul>
        {a > 0 && <li className="l0 sem-more">…</li>}
        {items.map(([l, x, num], i) => (
          <li key={i} className={`${l ? 'l1' : 'l0'}${num ? ' num' : ''}${isMarked(a + i) ? ' sem-hit' : ''}`}>
            {num ? <b className="k">{num}.</b> : null}
            <RichText text={x} q="" />
          </li>
        ))}
        {b < t.i.length && <li className="l0 sem-more">…</li>}
      </ul>
      <div className="sem-foot">
        <button type="button" className="btn ghost sem-open" onClick={() => navigate(VIEW_OF[d], { t: `${s}:${n}` })}>پورا عنوان کھولیں ›</button>
      </div>
    </article>
  );
}

