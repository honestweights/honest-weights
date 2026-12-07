// Shared by every page: the display name in the tab's title, and the light
// and dark switch.
//
// The name is written once, in style.css, as --name. Each page's own title
// says only what the page is, so it still reads properly with scripts off.

import { api } from './api.js';

const name = getComputedStyle(document.documentElement).getPropertyValue('--name').trim().replace(/^['"]|['"]$/g, '');
if (name && !document.title.includes(name)) document.title = document.title ? `${document.title} · ${name}` : name;

// The pages that lend, queue jobs and show the board need a coordinator behind
// them. Served as plain files there is none, and the page says so.
if (document.body.dataset.needs === 'swarm') {
  fetch(api('api/config'))
    .then((response) => {
      if (!response.ok) throw new Error('no swarm');
    })
    .catch(() => {
      const notice = document.getElementById('no-swarm');
      if (notice) notice.hidden = false;
    });
}

// The page follows the system unless the person picks one. The choice is kept
// in this browser. A line in each page's <head> applies it before the first
// paint, so the page never flashes the wrong one.

const KEY = 'gpu-swarm-theme';
const ORDER = ['auto', 'light', 'dark'];
const NAMES = { auto: 'Auto', light: 'Light', dark: 'Dark' };
const button = document.getElementById('theme');

function saved() {
  try {
    const value = localStorage.getItem(KEY);
    return ORDER.includes(value) ? value : 'auto';
  } catch {
    return 'auto'; // storage blocked, for example in a private window
  }
}

function apply(theme) {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  if (button) button.textContent = `Theme: ${NAMES[theme]}`;
}

let theme = saved();
apply(theme);

button?.addEventListener('click', () => {
  theme = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
  try {
    if (theme === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // The choice then lasts only as long as this page.
  }
  apply(theme);
});
