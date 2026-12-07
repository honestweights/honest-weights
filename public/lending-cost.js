// The electricity part of "It costs you" on the lending page.
//
// The figures come from cost.js and are a rough guide, not a measurement. No
// price is ever shown unless the person types what they pay for a unit.

import { POWER_CLASSES, costOfLending, guessPowerClass } from './cost.js';

const $ = (id) => document.getElementById(id);
const NIGHT = 8; // hours

// The graphics card's name as the browser reports it, for a first guess only.
function rendererName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
  } catch {
    return null;
  }
}

const span = ({ low, high }) => (low === high ? `${low}` : `${low} to ${high}`);
const money = (value) => (value > 0 && value < 0.005 ? 'under 0.01' : value.toFixed(2));

function draw() {
  const powerClass = $('power-class').value;
  const typed = $('power-price').value.trim().replace(',', '.');
  const price = typed === '' ? NaN : Number(typed);
  const hour = costOfLending({ powerClass, hours: 1, pricePerKwh: price });
  const night = costOfLending({ powerClass, hours: NIGHT, pricePerKwh: price });
  $('power-hour').textContent = span(hour.units);
  $('power-night').textContent = span(night.units);
  let words = '';
  if (typed !== '' && !hour.cost) words = 'That is not a price this page can read. Type a number, such as 0.30.';
  else if (hour.cost) {
    words =
      `At that price: about ${money(hour.cost.low)} to ${money(hour.cost.high)} an hour, ` +
      `or ${money(night.cost.low)} to ${money(night.cost.high)} over an eight-hour night, in the money you typed the price in.`;
  }
  if ($('power-cost').textContent !== words) $('power-cost').textContent = words;
}

// Short names, so the menu is never cut off. cost.js has the full descriptions.
const NAMES = { 'built-in': 'Laptop or small computer', 'mid-card': 'Desktop, mid-range graphics card', 'big-card': 'Desktop, high-end graphics card' };
const select = $('power-class');
select.replaceChildren(...POWER_CLASSES.map((entry) => Object.assign(document.createElement('option'), { value: entry.id, textContent: NAMES[entry.id] ?? entry.name })));
const mobile = navigator.userAgentData?.mobile ?? /android|iphone|ipad|mobile/i.test(navigator.userAgent);
select.value = guessPowerClass(rendererName(), { mobile });
select.addEventListener('change', draw);
$('power-price').addEventListener('input', draw);
draw();
