// Draws the social card, 1280 by 640, from the record.
//
// It uses the same figures as the front page's headline, so the card and the
// page cannot disagree. scripts/build-ledger.mjs writes the result to
// brand/social-card.svg. The picture people share is social-card.png, which
// has to be made from the SVG by hand: see the README's notes for maintainers.

import { recordView } from '../public/ledger-view.js';

const X0 = 104; // left edge of the chart's track
const WIDTH = 1072;
const SCALE = 45; // the chart runs from 0 to 45
const x = (value) => X0 + (WIDTH * value) / SCALE;

export function cardSvg(ledger) {
  const { rows, text } = recordView(ledger);
  const count = text['h1-count'];
  const gap = text['h1-gap'];
  const off = text['h1-swapped'];
  // A measurement of exactly 0 is drawn just inside the track's edge.
  const marks = rows.map((row) => `    <rect x="${(x(Math.max(row.worstMargin, 0.12)) - 2).toFixed(1)}" y="467" width="4" height="22" fill="#3b2fb5"/>`).join('\n');
  const swapped = x(rows.reduce((sum, row) => sum + row.tamperedMargin, 0) / rows.length);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640" role="img" aria-labelledby="t d">
  <title id="t">On Loan: a public record of how far honest computers disagree</title>
  <desc id="d">${count} honest measurements agreed to within ${gap}. One changed word was off by ${off}. A scale from 0 to 45 shows the honest measurements clustered near 0 and the changed word near 40.</desc>
  <!--
    The social card, 1280 by 640. Do not edit it by hand: brand/social-card.mjs
    draws it from public/ledger.json, and scripts/build-ledger.mjs writes it.
    The fonts are read from public/fonts, so open this file from the repository.
  -->
  <style>
    @font-face { font-family: 'Besley'; src: url('../public/fonts/besley-bold.woff2') format('woff2'); font-weight: 700; }
    @font-face { font-family: 'Atkinson Hyperlegible Next'; src: url('../public/fonts/atkinson-hyperlegible-next.woff2') format('woff2'); font-weight: 200 800; }
    @font-face { font-family: 'Atkinson Hyperlegible Mono'; src: url('../public/fonts/atkinson-hyperlegible-mono.woff2') format('woff2'); font-weight: 200 800; }
    .display { font: 700 60px 'Besley', Georgia, serif; fill: #14162b; letter-spacing: -1px; }
    .mark { font: 700 26px 'Besley', Georgia, serif; fill: #3b2fb5; letter-spacing: 2.5px; }
    .label { font: 700 15px 'Atkinson Hyperlegible Mono', ui-monospace, monospace; letter-spacing: 1.4px; }
    .scale { font: 400 15px 'Atkinson Hyperlegible Mono', ui-monospace, monospace; fill: #55566a; }
    .foot { font: 400 20px 'Atkinson Hyperlegible Next', system-ui, sans-serif; fill: #14162b; }
  </style>
  <defs>
    <pattern id="hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="9" stroke="#6f6c58" stroke-width="2.4"/>
    </pattern>
  </defs>

  <rect width="1280" height="640" fill="#ffffff"/>

  <!-- The mark: the name as a stamp, turned two degrees. -->
  <g transform="rotate(-2 170 92)">
    <rect x="80" y="66" width="182" height="52" rx="7" fill="none" stroke="#3b2fb5" stroke-width="3.5"/>
    <text class="mark" x="171" y="101" text-anchor="middle">ON LOAN</text>
  </g>
  <rect x="286" y="76" width="132" height="32" rx="4" fill="none" stroke="#734600" stroke-width="2" stroke-dasharray="5 4"/>
  <text class="label" x="352" y="98" text-anchor="middle" fill="#734600">PROTOTYPE</text>

  <text class="display" x="78" y="212">${count} honest measurements</text>
  <text class="display" x="78" y="280">agreed to within ${gap}.</text>
  <text class="display" x="78" y="348">One changed word was off by ${off}.</text>

  <!-- The record as a slip: where honest measurements land, and where one changed word lands. -->
  <rect x="80" y="400" width="1120" height="150" rx="8" fill="#f3e6c0" stroke="#e6d49f" stroke-width="2"/>
  <text class="label" x="${X0}" y="438" fill="#3b2fb5">${count.toUpperCase()} HONEST MEASUREMENTS</text>
  <text class="label" x="${X0 + WIDTH}" y="438" text-anchor="end" fill="#a3231c">ONE WORD CHANGED</text>
  <rect x="${X0}" y="456" width="${WIDTH}" height="44" fill="#ffffff"/>
  <rect x="${X0}" y="456" width="${((WIDTH * 3) / SCALE).toFixed(1)}" height="44" fill="#3b2fb5" opacity="0.2"/>
  <rect x="${x(3).toFixed(1)}" y="456" width="${((WIDTH * 7) / SCALE).toFixed(1)}" height="44" fill="url(#hatch)" opacity="0.6"/>
  <line x1="${x(3).toFixed(1)}" y1="456" x2="${x(3).toFixed(1)}" y2="500" stroke="#14162b" stroke-width="2"/>
  <line x1="${x(10).toFixed(1)}" y1="456" x2="${x(10).toFixed(1)}" y2="500" stroke="#14162b" stroke-width="2"/>
${marks}
    <rect x="${(swapped - 8).toFixed(1)}" y="470" width="16" height="16" fill="#a3231c" transform="rotate(45 ${swapped.toFixed(1)} 478)"/>
  <rect x="${X0}" y="456" width="${WIDTH}" height="44" fill="none" stroke="#14162b" stroke-width="2"/>
  <text class="scale" x="${X0}" y="526">0</text>
  <text class="scale" x="${x(3).toFixed(1)}" y="526" text-anchor="middle">3</text>
  <text class="scale" x="${x(10).toFixed(1)}" y="526" text-anchor="middle">10</text>
  <text class="scale" x="${x(40).toFixed(1)}" y="526" text-anchor="middle">40</text>

  <text class="foot" x="80" y="598">A public record of how far honest computers disagree. No token, no coin.</text>
  <text class="scale" x="1200" y="598" text-anchor="end">github.com/patrickballard/gpu-swarm</text>
</svg>
`;
}
