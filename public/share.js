// What an asker may post about the answer they just got (the Share button on
// the front page). It is theirs to send or not: nothing leaves the page until
// they press the button, and the app or site it opens shows the words before
// anything is posted.
//
// Lenders are not named in it. "@someone" on this site is a GitHub username,
// and in a post it would call out whoever holds that name on the other site.
//
// With the site's address after it, the longest of these fits in one post
// (280 characters, of which a link takes 23).

const QUESTION_MAX = 80;

export function shareText({ question, trusted = false, checkers = [], seconds }) {
  const asked = question.length > QUESTION_MAX ? `${question.slice(0, QUESTION_MAX - 1).trimEnd()}\u2026` : question;
  const took = `${seconds.toLocaleString('en')} s`;
  const how = trusted
    ? `a lent computer running an open AI model answered in ${took}.`
    : `a stranger\u2019s computer answered in ${took}. ${checkers.length === 1 ? 'Another computer' : `${checkers.length} other computers`} checked every word.`;
  return `I asked \u201c${asked}\u201d and ${how} Idle computers, lent to run open AI for anyone:`;
}
