// Shared by every page: the light and dark switch.
//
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
