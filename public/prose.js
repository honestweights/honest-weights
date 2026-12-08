// The models answer in a little Markdown: paragraphs, lists, **bold**,
// *italics* and `code`. This sets that out as text on the page. It builds
// elements and text nodes only and never parses HTML, so nothing a machine
// writes can add a link, a script or a style. Anything it does not recognise
// stays as plain text, which is also how half-written text looks mid-stream.

// **bold** or __bold__; *italic* or _italic_, but not the underscores inside
// a name like snake_case_name; `code`.
const INLINE = /(\*\*|__)(?=\S)(.*?\S)\1|(?<![\p{L}\p{N}*_])(\*|_)(?=\S)([^*_]*?\S)\3(?![\p{L}\p{N}*_])|`([^`]+)`/gu;

function inline(parent, text) {
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parent.append(text.slice(at, match.index));
    if (match[2] !== undefined) {
      const strong = document.createElement('strong');
      inline(strong, match[2]);
      parent.append(strong);
    } else if (match[4] !== undefined) {
      const em = document.createElement('em');
      em.textContent = match[4];
      parent.append(em);
    } else {
      const code = document.createElement('code');
      code.textContent = match[5];
      parent.append(code);
    }
    at = match.index + match[0].length;
  }
  if (at < text.length) parent.append(text.slice(at));
}

const BULLET = /^\s*[*+-]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

// Fill `target` with the text set out as paragraphs and lists.
export function setProse(target, text) {
  const blocks = [];
  let paragraph = null;
  let list = null;
  const close = () => {
    paragraph = null;
    list = null;
  };
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) {
      close();
      continue;
    }
    const bullet = line.match(BULLET);
    const numbered = !bullet && line.match(NUMBERED);
    if (bullet || numbered) {
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tagName.toLowerCase() !== tag) {
        list = document.createElement(tag);
        if (numbered && numbered[1] !== '1') list.start = Number(numbered[1]);
        blocks.push(list);
      }
      paragraph = null;
      const item = document.createElement('li');
      inline(item, bullet ? bullet[1] : numbered[2]);
      list.append(item);
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      close();
      const p = document.createElement('p');
      const strong = document.createElement('strong');
      inline(strong, heading[1]);
      p.append(strong);
      blocks.push(p);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // A wrapped line belongs to the list item above it.
      list.lastChild.append(' ');
      inline(list.lastChild, line.trim());
      continue;
    }
    list = null;
    if (paragraph) {
      paragraph.append(document.createElement('br'));
    } else {
      paragraph = document.createElement('p');
      blocks.push(paragraph);
    }
    inline(paragraph, line.trim());
  }
  target.replaceChildren(...blocks);
}
