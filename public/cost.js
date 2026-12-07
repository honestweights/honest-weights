// What lending a machine costs its owner, as numbers a page can show before
// anything starts. No other project in this field tells people this up front.
//
// The power figures are a rough guide, not measurements: they are whole-machine
// draw under load, put together from manufacturers' published power figures
// for graphics cards plus an allowance for the rest of the computer. A plug-in
// power meter at the wall is the only way to know for one particular machine,
// and pages that show these numbers should say so.

export const POWER_CLASSES = [
  { id: 'built-in', name: 'A laptop or small computer with built-in graphics, including Apple silicon', watts: [20, 70] },
  { id: 'mid-card', name: 'A desktop with a mid-range graphics card', watts: [150, 300] },
  { id: 'big-card', name: 'A desktop with a high-end graphics card', watts: [300, 600] },
];

// A best guess at the class from the graphics name a browser reports. It is
// only a starting point: the page should let the person correct it.
export function guessPowerClass(renderer, { mobile = false } = {}) {
  const name = String(renderer ?? '');
  if (mobile || /apple|iris|uhd|intel|adreno|mali|snapdragon|radeon\(tm\) graphics|vega \d/i.test(name)) return 'built-in';
  if (/(rtx|gtx) ?\d0[89]\d|rx ?[679]9\d\d|titan/i.test(name)) return 'big-card';
  if (/rtx|gtx|geforce|radeon|\brx ?\d{3,4}|\barc\b/i.test(name)) return 'mid-card';
  return 'built-in';
}

// Electricity used and its cost, as low and high figures for a power class.
// `pricePerKwh` is what the person pays for a unit of electricity, in their
// own currency. There is no default, because it varies several-fold between
// countries; without it only the units are returned.
export function costOfLending({ powerClass, hours, pricePerKwh }) {
  const found = POWER_CLASSES.find((entry) => entry.id === powerClass);
  if (!found) throw new Error(`unknown power class: ${powerClass}`);
  const [lowWatts, highWatts] = found.watts;
  const units = (watts) => (watts * hours) / 1000; // kilowatt-hours, the "units" on a bill
  // The tiny nudge stops a figure like 0.045 being held as 0.04499... and rounding down.
  const round = (value, places) => Number((value + 1e-9).toFixed(places));
  const result = {
    watts: { low: lowWatts, high: highWatts },
    units: { low: round(units(lowWatts), 3), high: round(units(highWatts), 3) },
  };
  if (Number.isFinite(pricePerKwh) && pricePerKwh >= 0) {
    result.cost = { low: round(units(lowWatts) * pricePerKwh, 2), high: round(units(highWatts) * pricePerKwh, 2) };
  }
  return result;
}

// The one-off measurement is short, so its electricity is tiny. This puts a
// number on "tiny": watt-hours used, low and high, for a run of `seconds`.
export function energyOfMeasurement({ powerClass, seconds }) {
  const { watts } = costOfLending({ powerClass, hours: 0 });
  const wattHours = (power) => Number(((power * seconds) / 3600 + 1e-9).toFixed(2));
  return { wattHours: { low: wattHours(watts.low), high: wattHours(watts.high) } };
}
