// "King", the TasKing owl: a blue owl with a gold crown (same glossy blue as the old logo).
// Parts carry classes so CSS can animate them: .ob (body bob), .lid (blink), .wl/.wr (wings), .crown, .spark.
let n = 0;
export function owlSVG(size = 120, { still = false } = {}) {
  const id = 'ow' + (++n);
  return `<svg class="owl${still ? ' still' : ''}" width="${size}" height="${size}" viewBox="0 0 120 120" aria-hidden="true">
  <defs>
    <linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4d94ff"/><stop offset=".55" stop-color="#2f7bff"/><stop offset="1" stop-color="#0b2a6b"/></linearGradient>
    <linearGradient id="${id}w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a6be0"/><stop offset="1" stop-color="#0b2a6b"/></linearGradient>
    <linearGradient id="${id}c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe27a"/><stop offset="1" stop-color="#f0a800"/></linearGradient>
    <radialGradient id="${id}e" cx=".5" cy=".45" r=".6"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d9e6ff"/></radialGradient>
    <filter id="${id}g" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <ellipse class="shadow2" cx="60" cy="112" rx="26" ry="4" fill="#000" opacity=".35"/>
  <g class="ob">
    <g class="wl"><path d="M27 62 C12 66 10 86 24 96 C30 88 34 76 33 64 Z" fill="url(#${id}w)"/></g>
    <g class="wr"><path d="M93 62 C108 66 110 86 96 96 C90 88 86 76 87 64 Z" fill="url(#${id}w)"/></g>
    <path d="M60 30 C84 30 96 50 96 72 C96 94 80 106 60 106 C40 106 24 94 24 72 C24 50 36 30 60 30 Z" fill="url(#${id}b)" filter="url(#${id}g)"/>
    <path d="M36 38 L30 22 L46 32 Z M84 38 L90 22 L74 32 Z" fill="#2f7bff"/>
    <ellipse cx="60" cy="86" rx="20" ry="17" fill="#9cc2ff" opacity=".28"/>
    <path d="M50 80 q4 4 8 0 M62 88 q4 4 8 0 M48 92 q4 4 8 0" stroke="#cfe0ff" stroke-width="1.6" fill="none" opacity=".45" stroke-linecap="round"/>
    <circle cx="45" cy="58" r="14" fill="url(#${id}e)"/><circle cx="75" cy="58" r="14" fill="url(#${id}e)"/>
    <g class="eyes"><circle cx="47" cy="59" r="6.5" fill="#0a1a3d"/><circle cx="73" cy="59" r="6.5" fill="#0a1a3d"/>
      <circle cx="49.5" cy="56.5" r="2.2" fill="#fff"/><circle cx="75.5" cy="56.5" r="2.2" fill="#fff"/></g>
    <g class="lid"><ellipse cx="45" cy="58" rx="14.5" ry="14.5" fill="#2f7bff"/><ellipse cx="75" cy="58" rx="14.5" ry="14.5" fill="#2f7bff"/></g>
    <path d="M55 68 L65 68 L60 77 Z" fill="url(#${id}c)"/>
    <path d="M50 108 l-3 5 M54 108 l0 6 M58 108 l3 5 M62 108 l-3 5 M66 108 l0 6 M70 108 l3 5" stroke="#f0a800" stroke-width="2.4" stroke-linecap="round"/>
    <g class="crown"><path d="M44 31 L40 13 L51 22 L60 8 L69 22 L80 13 L76 31 Z" fill="url(#${id}c)" stroke="#b37a00" stroke-width="1.2" stroke-linejoin="round"/>
      <rect x="43" y="28" width="34" height="5" rx="2" fill="#f0a800"/>
      <circle cx="60" cy="20" r="2.6" fill="#2f7bff"/><circle cx="48" cy="25" r="1.8" fill="#ff5a7a"/><circle cx="72" cy="25" r="1.8" fill="#ff5a7a"/></g>
    <g class="spark"><path d="M88 14 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2 Z" fill="#ffe27a"/><path d="M30 8 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4 Z" fill="#fff"/></g>
  </g>
</svg>`;
}
