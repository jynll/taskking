// Speech-to-text with the browser's built-in speech recognition (Chrome, Edge, Android, newer Safari).
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// Opera (and Brave) show the speech API but have no speech service behind it, so it always fails.
const blocked = !!window.opr || /\bOPR\/|\bOPX\//.test(navigator.userAgent) || !!navigator.brave;
export const speechSupported = !!SR && !blocked;
const WIN = /Windows/.test(navigator.userAgent), PHONE = /Android|iPhone|iPad/.test(navigator.userAgent);
export const NO_VOICE = `This browser can't turn speech into text. ${WIN ? 'Click the box below and press Windows key + H to talk (Windows voice typing),' : PHONE ? 'Tap the box below and use the 🎤 on your keyboard,' : 'Type below,'} or open TasKing in Chrome or Edge.`;

const ERRORS = {
  'not-allowed': 'Microphone is blocked. Allow the microphone for this site in your browser and try again.',
  'service-not-allowed': 'Speech service is blocked in this browser.',
  'no-speech': 'No speech heard. Tap the mic and talk.',
  'audio-capture': 'No microphone found.',
  network: 'Speech service is not available in this browser. Type below, or use Chrome or Edge.',
};

/**
 * Start listening. onText(fullTextSoFar) is called while you talk.
 * Returns a stop() function. onEnd(finalText) runs when listening stops.
 */
export function listen({ onText, onEnd, onError, lang }) {
  if (!speechSupported) { onError?.(NO_VOICE); onEnd?.(''); return () => {}; }
  const r = new SR();
  r.lang = lang || navigator.language || 'en-US';
  r.continuous = true;
  r.interimResults = true;
  let finalText = '', stopped = false;
  r.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += t.trim() + ' '; else interim += t;
    }
    onText?.((finalText + interim).trim());
  };
  r.onerror = e => { if (e.error !== 'aborted') onError?.(ERRORS[e.error] || `Voice error: ${e.error}`); };
  r.onend = () => { if (!stopped && r.continuous) { /* browser stopped on silence */ } onEnd?.(finalText.trim()); };
  try { r.start(); } catch (e) { onError?.(e.message); }
  return () => { stopped = true; try { r.stop(); } catch { /* already stopped */ } };
}
