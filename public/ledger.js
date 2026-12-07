// The record on the front page.
//
// index.html already carries the record, written into it by a build step, so
// it reads with scripts off. This script redraws it from ledger.json when the
// page loads, in case the file is newer than the page. Both use ledger-view.js,
// so they always agree on what the record looks like.

import { recordView } from './ledger-view.js';

const PLACES = { chart: 'chart-dots', 'chart-narrow': 'chart-dots-narrow', 'chart-source': 'chart-source', tables: 'record-tables', coverage: 'coverage' };

try {
  const response = await fetch('ledger.json');
  if (response.ok) {
    const { text, blocks } = recordView(await response.json(), '');
    // The markup is built from escaped text in ledger-view.js.
    for (const [name, markup] of Object.entries(blocks)) {
      const place = document.getElementById(PLACES[name]);
      if (place && place.innerHTML.trim() !== markup.trim()) place.innerHTML = markup;
    }
    for (const [id, words] of Object.entries(text)) {
      const element = document.getElementById(id);
      if (element && element.textContent !== words) element.textContent = words;
    }
  }
} catch {
  // No ledger file here: the record written into the page stays as it is.
}
