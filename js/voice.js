// Speech-to-text with the browser's built-in speech recognition (Chrome, Edge, Android, newer Safari).
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const speechSupported = !!SR;

const ERRORS = {
  'not-allowed': 'Microphone is blocked. Allow the microphone for this site in your browser and try again.',
  'service-not-allowed': 'Speech service is blocked in this browser.',
  'no-speech': 'No speech heard. Tap the mic and talk.',
  'audio-capture': 'No microphone found.',
  network: 'Speech-to-text needs an internet connection.',
};

/**
 * Start listening. onText(fullTextSoFar) is called while you talk.
 * Returns a stop() function. onEnd(finalText) runs when listening stops.
 */
export function listen({ onText, onEnd, onError, lang }) {
  if (!SR) { onError?.('Voice typing is not supported in this browser. Try Chrome or Edge.'); return () => {}; }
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
