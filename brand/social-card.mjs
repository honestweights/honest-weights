// Draws the social card, 1280 by 640, from the record.
//
// It is the same picture as the front page's chart, with the same figures, so
// the card and the page cannot disagree. scripts/build-ledger.mjs writes the
// result to brand/social-card.svg. The picture people share is
// social-card.png, which has to be made from the SVG by hand: see docs/technical.md's
// notes for maintainers.

import { placeDots, recordView } from '../public/ledger-view.js';
import { NAME as RAW_NAME } from './name.mjs';

const NAME = RAW_NAME.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const INK = '#18181b';
const MUTED = '#5d5d63';
const RULE = '#e4e3df';
const VERMILION = '#c2361b';
const GEOMETRY = { left: 92, right: 1188, line: 440, radius: 11 };
const across = (value) => placeDots([value], GEOMETRY)[0].x;

export function cardSvg(ledger) {
  const { rows, text } = recordView(ledger);
  const dots = placeDots(rows.map((row) => row.worstMargin), GEOMETRY)
    .map((dot) => `  <circle cx="${dot.x.toFixed(1)}" cy="${dot.y.toFixed(1)}" r="${GEOMETRY.radius}" fill="${INK}"/>`)
    .join('\n');
  const swapped = across(rows.reduce((sum, row) => sum + row.tamperedMargin, 0) / rows.length);
  const ticks = [0, 10, 20, 30, 40].map((value) => `  <text class="axis" x="${across(value).toFixed(1)}" y="528" text-anchor="middle">${value}</text>`).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640" width="1280" height="640" role="img" aria-labelledby="t d">
  <title id="t">${NAME}: honest computers disagree a little, a lie disagrees a lot</title>
  <desc id="d">A line from 0 to 45. The ${text['cap-count']} honest measurements sit together between 0 and ${text['cap-honest']}. One dot, for an answer with one word changed, sits alone at about ${text['cap-swapped']}.</desc>
  <!--
    The social card, 1280 by 640. Do not edit it by hand: brand/social-card.mjs
    draws it from public/ledger.json, and scripts/build-ledger.mjs writes it.
    The fonts are read from public/fonts, so open this file from the repository.
  -->
  <style>
    @font-face { font-family: 'Newsreader'; src: url('../public/fonts/newsreader.woff2') format('woff2'); font-weight: 400 500; }
    @font-face { font-family: 'Hanken Grotesk'; src: url('../public/fonts/hanken-grotesk.woff2') format('woff2'); font-weight: 400 700; }
    @font-face { font-family: 'Martian Mono'; src: url('../public/fonts/martian-mono.woff2') format('woff2'); font-weight: 400 500; }
    .name { font: 650 30px 'Hanken Grotesk', system-ui, sans-serif; fill: ${INK}; }
    .head { font: 500 72px 'Newsreader', Georgia, serif; fill: ${INK}; letter-spacing: -1.1px; }
    .axis { font: 400 17px 'Martian Mono', ui-monospace, monospace; fill: ${MUTED}; }
    .note { font: 400 23px 'Hanken Grotesk', system-ui, sans-serif; fill: ${MUTED}; }
  </style>

  <rect width="1280" height="640" fill="#fbfbf9"/>

  <!-- The mark: two dots close together and one set apart, then the name. -->
  <circle cx="90" cy="88" r="9" fill="${INK}"/>
  <circle cx="113" cy="88" r="9" fill="${INK}"/>
  <circle cx="156" cy="88" r="9" fill="${VERMILION}"/>
  <text class="name" x="182" y="98">${NAME}</text>

  <text class="head" x="78" y="228">Honest computers disagree a little.</text>
  <text class="head" x="78" y="310">A lie disagrees a lot.</text>

  <!-- The record: one dot for each honest measurement, and one for an answer with a word changed. -->
  <line x1="80" y1="${GEOMETRY.line}" x2="1200" y2="${GEOMETRY.line}" stroke="${RULE}" stroke-width="2"/>
${dots}
  <circle cx="${swapped.toFixed(1)}" cy="${GEOMETRY.line}" r="${GEOMETRY.radius}" fill="${VERMILION}"/>
${ticks}

  <text class="note" x="80" y="590">The ${text['cap-count']} honest measurements landed between 0 and ${text['cap-honest']}. One changed word landed at about ${text['cap-swapped']}.</text>
</svg>
`;
}
