// Text-to-speech with the browser's voices (doc 02). Arabic by default; Urdu for the search answer.
// One utterance at a time; the caller gets an onEnd callback so its button can show a "playing" state.
import { toast } from './toast';

export type SpeechLang = 'ar' | 'ur';

const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
const voices: Record<SpeechLang, SpeechSynthesisVoice | null> = { ar: null, ur: null };
const warned: Record<SpeechLang, boolean> = { ar: false, ur: false };
const NO_VOICE: Record<SpeechLang, string> = {
  ar: 'اس ڈیوائس پر عربی آواز انسٹال نہیں؛ سیٹنگز میں عربی آواز شامل کریں',
  ur: 'اس ڈیوائس پر اردو آواز انسٹال نہیں؛ سیٹنگز میں (Text-to-speech) اردو آواز شامل کریں',
};
let stopCurrent: (() => void) | null = null;

function pickVoices() {
  if (!supported) return;
  const vs = speechSynthesis.getVoices();
  voices.ar = vs.find((v) => /^ar[-_]SA/i.test(v.lang)) || vs.find((v) => /^ar/i.test(v.lang)) || null;
  voices.ur = vs.find((v) => /^ur[-_]PK/i.test(v.lang)) || vs.find((v) => /^ur/i.test(v.lang)) || null;
}
if (supported) {
  pickVoices();
  speechSynthesis.addEventListener?.('voiceschanged', pickVoices);
}

export function speak(text: string, onEnd?: () => void, lang: SpeechLang = 'ar'): boolean {
  if (!supported) { toast('یہ براؤزر آواز نہیں چلا سکتا'); return false; }
  try {
    speechSynthesis.cancel();
    stopCurrent?.();
    if (!voices[lang]) pickVoices();
    const voice = voices[lang];
    if (!voice && speechSynthesis.getVoices().length) {
      // Arabic: the old behaviour (warn once, still try ar-SA). Urdu: an Arabic voice would mangle
      // Urdu text, so don't speak at all.
      if (lang === 'ur') { toast(NO_VOICE.ur); return false; }
      if (!warned[lang]) { warned[lang] = true; toast(NO_VOICE[lang]); }
    }
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice ? voice.lang : lang === 'ur' ? 'ur-PK' : 'ar-SA';
    u.rate = lang === 'ur' ? 0.95 : 0.8;
    let done = false;
    const end = () => { if (done) return; done = true; if (stopCurrent === end) stopCurrent = null; onEnd?.(); };
    stopCurrent = end;
    u.onend = end;
    u.onerror = end;
    speechSynthesis.speak(u);
    return true;
  } catch {
    toast('آواز نہیں چل سکی');
    return false;
  }
}
