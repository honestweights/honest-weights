// What may be shown in public on the front page, and what may be asked at all.
//
// Questions are private unless the asker ticks "show my question", and the
// model refuses harmful requests on its own. This list is the last line for
// the few things that should never appear on the page in anyone's name: slurs,
// and the most explicit sexual words. It is deliberately short. It is matched
// on whole words after undoing the usual disguises (capitals, digits for
// letters, letters spaced out), so ordinary words that contain one of these
// are not caught. Anything it misses, the operator can hide.

const WORDS = [
  // Slurs.
  'nigger', 'nigga', 'faggot', 'fag', 'kike', 'spic', 'chink', 'gook', 'wetback', 'tranny', 'retard', 'paki',
  'coon', 'raghead', 'towelhead', 'dyke', 'beaner',
  // Explicit sexual words.
  'cunt', 'cum', 'cock', 'dick', 'pussy', 'porn', 'porno', 'blowjob', 'handjob', 'rape', 'rapist', 'nude', 'nudes',
  'boobs', 'tits', 'dildo', 'hentai', 'incest', 'pedo', 'paedo', 'pedophile', 'paedophile', 'loli',
];

// Leetspeak and look-alikes, undone before matching.
const LOOKALIKE = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'l' };

function normalise(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // accents
    .toLowerCase()
    .replace(/[0134578@$!|]/g, (character) => LOOKALIKE[character]);
}

const PATTERN = new RegExp(`\\b(?:${WORDS.join('|')})(?:s|es|ed|ing|er|ers)?\\b`);

// Letters set apart to dodge a filter ("c u n t", "c.u.n.t") are joined up
// again, but only runs of single letters, so normal words stay as they are.
const joinSpacedLetters = (text) => text.replace(/\b(?:[a-z][\s._*-]+){2,}[a-z]\b/g, (run) => run.replace(/[\s._*-]+/g, ''));

// True if the text is fit to show on the page.
export function fitToShow(text) {
  const plain = normalise(text);
  return !PATTERN.test(plain) && !PATTERN.test(joinSpacedLetters(plain));
}

// A name shown beside a machine: what its owner called it, unless it is not
// fit to show, or is empty.
export function publicName(name, fallback = 'a lender') {
  const cleaned = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 48);
  return cleaned && fitToShow(cleaned) ? cleaned : fallback;
}
