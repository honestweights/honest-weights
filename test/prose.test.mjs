// public/prose.js sets out what a model writes. It must never turn that text
// into markup: these tests run it against a tiny stand-in for the page that
// records only the elements and text it is given.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
  }
  append(...items) {
    for (const item of items) this.children.push(typeof item === 'string' ? { text: item } : item);
  }
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }
  set textContent(text) {
    this.children = [{ text: String(text) }];
  }
  get lastChild() {
    return this.children.at(-1);
  }
}

globalThis.document = { createElement: (tag) => new Node(tag) };
const { setProse } = await import('../public/prose.js');

// Written out like HTML, with text escaped, to compare against.
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (node) =>
  'text' in node
    ? escape(node.text)
    : `<${node.tagName.toLowerCase()}>${node.children.map(html).join('')}</${node.tagName.toLowerCase()}>`;

function render(text) {
  const root = new Node('div');
  setProse(root, text);
  return root.children.map(html).join('');
}

test('sets out paragraphs, lists and emphasis', () => {
  assert.equal(
    render('Some **bold**, *italic* and `code`.\n\n*   **One:** first\n*   Two\n\n1. a\n2. b\n\n## Heading\nlast'),
    '<p>Some <strong>bold</strong>, <em>italic</em> and <code>code</code>.</p>' +
      '<ul><li><strong>One:</strong> first</li><li>Two</li></ul>' +
      '<ol><li>a</li><li>b</li></ol>' +
      '<p><strong>Heading</strong></p><p>last</p>',
  );
});

test('markup in an answer stays as text', () => {
  const out = render('<img src=x onerror=alert(1)> **<script>alert(1)</script>** [a](javascript:alert(1))');
  assert.equal(
    out,
    '<p>&lt;img src=x onerror=alert(1)&gt; <strong>&lt;script&gt;alert(1)&lt;/script&gt;</strong> [a](javascript:alert(1))</p>',
  );
});

test('leaves names with underscores and half-written emphasis alone', () => {
  assert.equal(render('use snake_case_name here'), '<p>use snake_case_name here</p>');
  assert.equal(render('still writing **this'), '<p>still writing **this</p>');
  assert.equal(render('2 * 3 * 4'), '<p>2 * 3 * 4</p>');
});

test('never parses HTML', () => {
  const source = readFileSync(new URL('../public/prose.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|DOMParser|createContextualFragment/);
});
