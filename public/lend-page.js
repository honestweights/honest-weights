// Small decisions the lending page makes, kept apart from the page itself so
// the tests can run them under Node: which devices are held back, how the
// page's address is passed on to a computer, and how a failure is worded.

import { isIPhone } from './crosscheck-engine.js';

// The address a phone passes on, wherever this copy of the page is served from.
export const LEND_PAGE = 'https://honestweights.github.io/honest-weights/donate.html';

// What the lending page does about the device it is opened on:
//   'iphone'  lending is not offered and nothing is downloaded. The measuring
//             page holds iPhones back for the same reason: the browser closed
//             the tab, out of memory (see isIPhone in crosscheck-engine.js).
//             iPads present themselves as Macs and are let through.
//   'phone'   any other phone or tablet: lending is offered, with one line of
//             advice beside the button.
//   ''        a computer.
// `mobile` is the browser's own answer where it gives one (userAgentData).
// ?try=1 lets a tester lend from an iPhone anyway, as on the measuring page.
export function lendGate({ userAgent = '', mobile, tryAnyway = false } = {}) {
  if (isIPhone(userAgent) && !tryAnyway) return 'iphone';
  return (mobile ?? /android|iphone|ipad|mobile/i.test(userAgent)) ? 'phone' : '';
}

// Passes the page's address on: through the phone's own share sheet where
// there is one, otherwise by copying it. Resolves to the line to show under
// the button, which is empty when the share sheet has already said what
// happened. `share` and `copy` are the browser's own functions, or null where
// it has none.
export async function sendLink({ title, url = LEND_PAGE, share = null, copy = null }) {
  if (share) {
    try {
      await share({ title, url });
      return '';
    } catch (error) {
      if (error?.name === 'AbortError') return ''; // the person closed the sheet
    }
  }
  if (copy) {
    try {
      await copy(url);
      return 'Link copied. Open it on a computer.';
    } catch {
      // Copying was refused: show the address to copy by hand.
    }
  }
  return `Open this address on a computer: ${url}`;
}

// A model runtime's error can run to many lines. The status line takes the
// first of them, cut to a length that fits.
export function shortReason(message, limit = 140) {
  const line = String(message ?? '').split('\n').map((part) => part.trim()).find(Boolean) ?? '';
  const tidy = line.replace(/[.\s]+$/, '');
  if (!tidy) return 'no reason was given';
  return tidy.length > limit ? `${tidy.slice(0, limit - 1).trimEnd()}…` : tidy;
}
