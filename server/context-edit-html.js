import { parseFragment } from "parse5";
import { CONTEXT_DOCUMENT_MAX_CHARS } from "../shared/context-budget.js";
import { contextTextToHtml, escapeContextHtml, normalizeContextBodyForStorage } from "../shared/context-html.js";
import { hiddenHtmlTags } from "../shared/html-tree.js";
import { contextBodyText } from "../shared/context-line-map.js";

// Context Refine works on numbered lines of plain text, the website's editor stores HTML. This file knows where every
// character of a numbered line stands in the stored HTML, so that an edit changes the lines it names and nothing else.

const blockTags = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "pre", "tr", "table", "ul", "ol"]);
const headingTags = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

export function editProblem(message, status = 409, code = "context_edit_not_placed") {
  const error = new Error(code);
  error.status = status;
  error.userMessage = message;
  return error;
}

const notPlaced = () => editProblem("This edit cannot be made without changing other lines, so nothing was changed. Ask for a smaller edit, or make it on the Context page.");
const inTable = () => editProblem("This edit touches a table, so nothing was changed. Change the table on the Context page.", 409, "context_edit_table");

function place(node) {
  const source = node?.sourceCodeLocation;
  if (!source) throw notPlaced();
  return { from: source.startOffset, to: source.endOffset, inner: source.startTag?.endOffset, close: source.endTag?.startOffset ?? source.endOffset };
}

// The walk of htmlTreeText, with the place of every character. What the walk adds itself (the dash of a list item, a
// line break) has no `at`. `weight` counts the visible characters of each element.
function charactersOf(html) {
  const characters = [];
  const weight = new Map();
  const walk = (node, block, cell) => {
    if (hiddenHtmlTags.has(node.tagName) || node.nodeName === "#comment") return 0;
    if (node.nodeName === "#text") {
      let at = place(node).from;
      for (const text of node.value.split("")) {
        const source = html.startsWith(entities[text] || text, at) ? entities[text] || text : text;
        if (!html.startsWith(source, at)) throw notPlaced();
        characters.push({ text, at, to: at + source.length, node, block, cell });
        at += source.length;
      }
      return node.value.split("").filter((text) => text.trim()).length;
    }
    if (node.tagName === "br") {
      characters.push({ text: "\n", br: node });
      return 0;
    }
    const isBlock = blockTags.has(node.tagName);
    if (node.tagName === "li") characters.push({ text: "-", item: node }, { text: " ", item: node });
    let visible = 0;
    for (const child of node.childNodes || []) visible += walk(child, isBlock ? node : block, cell || ["td", "th"].includes(node.tagName));
    if (isBlock) characters.push({ text: "\n", closes: node });
    weight.set(node, visible);
    return visible;
  };
  walk(parseFragment(html, { sourceCodeLocationInfo: true }), null, false);
  return { characters, weight };
}

// The lines of contextBodyText, each with its characters and the break that ends it.
function linesOf(html) {
  const { characters, weight } = charactersOf(html);
  const all = [{ characters: [] }];
  for (const character of characters) {
    if (character.text !== "\n") all.at(-1).characters.push(character);
    else {
      all.at(-1).end = character;
      all.push({ characters: [] });
    }
  }
  let blanks = 0;
  const lines = all.filter((line) => {
    while (line.characters.length && !line.characters.at(-1).text.trim()) line.characters.pop();
    blanks = line.characters.length ? 0 : blanks + 1;
    return blanks <= 1;
  });
  while (lines.length > 1 && !lines[0].characters.length) lines.shift();
  while (lines.length > 1 && !lines.at(-1).characters.length) lines.pop();
  while (lines[0].characters.length && !lines[0].characters[0].text.trim()) lines[0].characters.shift();
  for (const line of lines) {
    line.text = line.characters.map((character) => character.text).join("");
    line.own = line.characters.filter((character) => character.at !== undefined);
    line.item = line.characters[0]?.item || null;
    line.cell = line.own.some((character) => character.cell);
    const block = line.own[0]?.block;
    const visible = line.own.filter((character) => character.text.trim()).length;
    line.block = block && line.own.every((character) => character.block === block) && weight.get(block) === visible ? block : null;
    line.heading = headingTags.has(block?.tagName);
    line.pre = block?.tagName === "pre";
    if (line.item && weight.get(line.item) !== visible) line.shared = true;
  }
  if (lines.map((line) => line.text).join("\n") !== contextBodyText(html)) throw notPlaced();
  return { lines, weight };
}

function marker(line = "") {
  for (const [kind, pattern] of [["heading", /^#{1,6}\s+(?=\S)/], ["item", /^[-*]\s+(?=\S)/], ["item", /^\d+[.)]\s+(?=\S)/]]) {
    const found = pattern.exec(line);
    if (found) return { kind, text: line.slice(found[0].length) };
  }
  return { kind: "", text: line };
}

const contentOf = (line) => (line.item ? line.text.slice(2) : line.text);
const sameLine = (line, text) => line.text === text || ((line.item || line.heading) && contentOf(line) === marker(text).text);
const listItem = (text) => `<li>${escapeContextHtml(marker(text).text)}</li>`;

class LineEdit {
  constructor(html) {
    this.html = html;
    Object.assign(this, linesOf(html));
    this.edits = [];
    this.removedItems = new Set();
    this.usedBreaks = new Set();
  }

  cut(from, to, text = "") {
    this.edits.push({ from, to, text, order: this.edits.length });
  }

  // Two new lists side by side are one list, or a numbered one would start again at 1.
  result() {
    let out = "", at = 0, freshEnd = -1;
    for (const edit of [...this.edits].sort((left, right) => left.from - right.from || left.order - right.order)) {
      if (edit.from < at) throw notPlaced();
      out += this.html.slice(at, edit.from);
      const joined = ["ul", "ol"].find((tag) => freshEnd === out.length && out.endsWith(`</${tag}>`) && edit.text.startsWith(`<${tag}>`));
      if (joined) out = out.slice(0, -joined.length - 3) + edit.text.slice(joined.length + 2);
      else out += edit.text;
      if (edit.text) freshEnd = out.length;
      at = edit.to;
    }
    return out + this.html.slice(at);
  }

  // Changes only the characters that differ, so bold words around them stay. A heading or list item keeps its kind.
  write(line, text) {
    const mark = marker(text);
    const convert = mark.kind && !line.pre && (line.item ? mark.kind !== "item" : line.heading ? mark.kind !== "heading" : line.block && marker(line.text).kind !== mark.kind);
    if (convert && line.item) {
      const isFirst = line.item === line.item.parentNode.childNodes.find((node) => node.tagName === "li");
      this.outsideList(line.item, contextTextToHtml(text), { before: isFirst });
      this.remove(line);
      return;
    }
    if (convert && line.block) {
      this.cut(place(line.block).from, place(line.block).to, contextTextToHtml(text));
      return;
    }
    const next = line.item ? `- ${mark.text}` : line.heading ? mark.text : text;
    let head = 0, tail = 0;
    while (head < Math.min(line.text.length, next.length) && line.text[head] === next[head]) head += 1;
    while (tail < Math.min(line.text.length, next.length) - head && line.text.at(-1 - tail) === next.at(-1 - tail)) tail += 1;
    const old = line.characters.slice(head, line.text.length - tail);
    const fresh = escapeContextHtml(next.slice(head, next.length - tail));
    if (old.some((character) => character.at === undefined)) throw notPlaced();
    if (old.length) {
      old.forEach((character, index) => this.cut(character.at, character.to, index ? "" : fresh));
      this.removeEmptied(old);
      return;
    }
    const before = line.characters[head - 1], after = line.characters[head];
    if (before?.at !== undefined) this.cut(this.outsideBold(before), this.outsideBold(before), fresh);
    else if (after?.at !== undefined) this.cut(after.at, after.at, fresh);
    else throw notPlaced();
  }

  // New words after the last bold one are not bold.
  outsideBold({ node, to }) {
    let at = to;
    for (let inner = node; at === place(inner).to; inner = inner.parentNode) {
      const parent = inner.parentNode;
      if (!parent.tagName || blockTags.has(parent.tagName) || parent.childNodes.at(-1) !== inner) break;
      at = place(parent).to;
    }
    return at;
  }

  // Bold or italic around words that are gone goes too.
  removeEmptied(old) {
    const counts = new Map();
    for (const { node, text } of old) {
      for (let parent = node.parentNode; parent.tagName && !blockTags.has(parent.tagName); parent = parent.parentNode) counts.set(parent, (counts.get(parent) || 0) + (text.trim() ? 1 : 0));
    }
    for (const [element, count] of counts) {
      const { inner, close, from, to } = place(element);
      if (!inner || count !== this.weight.get(element) || (old[0].at >= from && old[0].at < to)) continue;
      this.cut(from, inner);
      this.cut(close, to);
    }
  }

  // Text that is no list item cannot stand between two items: the list ends before it and goes on after it.
  outsideList(item, html, { before = false } = {}) {
    const list = item.parentNode;
    if (!["ul", "ol"].includes(list?.tagName)) {
      const at = before ? place(item).from : place(item).to;
      this.cut(at, at, html);
      return;
    }
    const items = list.childNodes.filter((node) => node.tagName === "li");
    const edge = before ? place(list).from : place(list).to;
    const at = before ? place(item).from : place(item).to;
    if (item === (before ? items[0] : items.at(-1))) this.cut(edge, edge, html);
    else this.cut(at, at, `</${list.tagName}>${html}<${list.tagName}>`);
  }

  insertAfter(line, texts, { bareItems = false } = {}) {
    if (line.item) {
      const isItem = (text) => marker(text).kind === "item" || (bareItems && !marker(text).kind);
      const other = texts.findIndex((text) => !isItem(text));
      const items = other === -1 ? texts : texts.slice(0, other);
      const { to } = place(line.item);
      if (items.length) this.cut(to, to, items.map(listItem).join(""));
      if (other !== -1) this.outsideList(line.item, contextTextToHtml(texts.slice(other).join("\n")));
      return;
    }
    if (line.block && !line.pre) {
      const { to } = place(line.block);
      this.cut(to, to, contextTextToHtml(texts.join("\n")));
      return;
    }
    const { end } = line;
    const at = end?.br ? place(end.br).from : end?.closes ? place(end.closes).close : end?.at ?? this.html.length;
    this.cut(at, at, texts.map((text) => (line.pre ? "\n" : "<br>") + escapeContextHtml(text)).join(""));
  }

  insertBefore(line, texts, { bareItems = false } = {}) {
    if (line.item) {
      if (texts.every((text) => marker(text).kind === "item" || (bareItems && !marker(text).kind))) {
        const { from } = place(line.item);
        this.cut(from, from, texts.map(listItem).join(""));
      } else this.outsideList(line.item, contextTextToHtml(texts.join("\n")), { before: true });
      return;
    }
    if (line.block && !line.pre) {
      const { from } = place(line.block);
      this.cut(from, from, contextTextToHtml(texts.join("\n")));
      return;
    }
    const at = line.own[0].at;
    this.cut(at, at, texts.map((text) => escapeContextHtml(text) + (line.pre ? "\n" : "<br>")).join(""));
  }

  remove(line) {
    if (line.item) {
      if (line.shared) throw notPlaced();
      this.removedItems.add(line.item);
      return;
    }
    if (line.block) {
      this.cut(place(line.block).from, place(line.block).to);
      return;
    }
    for (const character of line.own) this.cut(character.at, character.to);
    const lineBreak = [line.end, this.lines[this.lines.indexOf(line) - 1]?.end].find((end) => end && !end.closes && !this.usedBreaks.has(end));
    if (!lineBreak) return;
    this.usedBreaks.add(lineBreak);
    if (lineBreak.br) this.cut(place(lineBreak.br).from, place(lineBreak.br).to);
    else this.cut(lineBreak.at, lineBreak.to);
  }

  // A list that lost all its items goes with them.
  removeItems() {
    for (const list of new Set([...this.removedItems].map((item) => item.parentNode))) {
      const items = list.childNodes.filter((node) => node.tagName === "li");
      const gone = items.filter((item) => this.removedItems.has(item));
      const whole = ["ul", "ol"].includes(list.tagName) && gone.length === items.length;
      if (whole && !this.edits.some((edit) => edit.from > place(list).from && edit.from < place(list).to)) this.cut(place(list).from, place(list).to);
      else for (const item of gone) this.cut(place(item).from, place(item).to);
    }
  }
}

const alike = (left, right) => {
  let same = 0;
  while (same < Math.min(left.length, right.length) && left[same] === right[same]) same += 1;
  return same / Math.max(left.length, right.length, 1);
};

// How well a new line takes the place of an old one. Equal lines always find each other, then lines of one kind, so a
// removed heading does not pass its form on to the line below it.
function likeness(line, text) {
  if (sameLine(line, text)) return 100;
  const { kind } = marker(text);
  return 1 + (kind === (line.item ? "item" : line.heading ? "heading" : "") ? 1 : 0) + alike(contentOf(line), marker(text).text);
}

// Pairs old lines with new ones. What is left over in between is removed or added there.
function pairLines(lines, texts) {
  if (lines.length * texts.length > 250_000) throw notPlaced();
  const score = lines.map((line) => texts.map((text) => likeness(line, text)));
  const best = Array.from({ length: lines.length + 1 }, () => new Array(texts.length + 1).fill(0));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    for (let j = texts.length - 1; j >= 0; j -= 1) best[i][j] = Math.max(best[i + 1][j + 1] + score[i][j], best[i + 1][j], best[i][j + 1]);
  }
  const steps = [];
  let i = 0, j = 0, added = null, previous = null;
  while (i < lines.length || j < texts.length) {
    if (i < lines.length && j < texts.length && best[i][j] === best[i + 1][j + 1] + score[i][j]) {
      steps.push({ line: lines[i], text: texts[j] });
      if (added) added.next = lines[i];
      previous = lines[i];
      added = null;
      i += 1;
      j += 1;
    } else if (j === texts.length || (i < lines.length && best[i][j] === best[i + 1][j])) steps.push({ line: lines[i++] });
    else {
      if (!added) steps.push(added = { texts: [], previous, next: null });
      added.texts.push(texts[j++]);
    }
  }
  return steps;
}

// The last word: number the lines again. Every line the edit did not name must read as before, and what is stored must
// be exactly what was put together here.
function checked(edited, before, texts, after) {
  const html = edited.trim();
  if (html.length > CONTEXT_DOCUMENT_MAX_CHARS) throw editProblem("With this edit your document would be longer than it can be, and its end would be cut off. Nothing was changed.", 409, "context_edit_too_long");
  const filled = (lines) => lines.map((line) => line.text ?? line).filter((text) => text.trim());
  const now = filled(contextBodyText(html).split("\n"));
  const head = filled(before), tail = filled(after), named = filled(texts);
  const plain = (text) => marker(text.trim()).text.trim();
  const reads = (text, asked) => [text.trim(), plain(text)].some((entry) => entry === asked.trim() || entry === plain(asked));
  const kept = now.length === head.length + named.length + tail.length
    && head.every((text, index) => now[index] === text)
    && tail.every((text, index) => now[head.length + named.length + index] === text)
    && named.every((text, index) => reads(now[head.length + index], text));
  if (!kept || normalizeContextBodyForStorage(html) !== html) throw notPlaced();
  return html;
}

const textLines = (text) => String(text || "").replace(/\r\n?/g, "\n").split("\n").map((line) => line.trimEnd());

// `start` and `end` are the place of the replaced text in contextBodyText(html).
export function replaceTextInHtml({ html, start, end, text }) {
  const edit = new LineEdit(html);
  const { lines } = edit;
  let first = 0, lineStart = 0;
  while (lineStart + lines[first].text.length < start) lineStart += lines[first++].text.length + 1;
  let last = first, lastStart = lineStart;
  while (lastStart + lines[last].text.length < end) lastStart += lines[last++].text.length + 1;
  const named = lines.slice(first, last + 1);
  named.forEach((line, index) => {
    const from = index ? 0 : start - lineStart;
    const to = index === named.length - 1 ? end - lastStart : line.text.length;
    if (line.characters.slice(from, to).some((character) => character.cell)) throw inTable();
  });
  const whole = lines[first].text.slice(0, start - lineStart) + text + lines[last].text.slice(end - lastStart);
  const texts = textLines(whole).map((line) => (named.some((entry) => entry.pre) ? line : line.trim())).filter(Boolean);
  const old = named.filter((line) => line.text);
  const bareItems = Boolean(named[0].item) && start - lineStart >= 2;
  for (const step of pairLines(old, texts)) {
    if (step.line && step.text === undefined) edit.remove(step.line);
    else if (step.line) edit.write(step.line, step.text);
    else {
      const { previous, next, texts: added } = step;
      const joinsNext = next?.item && !previous?.item && added.every((line) => marker(line).kind === "item");
      if (previous && !joinsNext) edit.insertAfter(previous, added, { bareItems });
      else edit.insertBefore(next, added, { bareItems });
    }
  }
  edit.removeItems();
  return checked(edit.result(), lines.slice(0, first), texts, lines.slice(last + 1));
}

// `headingLine` counts from 0. The section ends before the next heading, or with the document.
export function appendToSectionInHtml({ html, headingLine, text }) {
  const edit = new LineEdit(html);
  const { lines } = edit;
  const texts = textLines(text).map((line) => line.trim()).filter(Boolean);
  let next = headingLine + 1;
  while (next < lines.length && !isHeadingLine(lines[next])) next += 1;
  let previous = next - 1;
  while (!lines[previous].text) previous -= 1;
  if (lines[previous].item && !lines[previous].shared && !lines[previous].cell && marker(texts[0]).kind === "item") edit.insertAfter(lines[previous], texts);
  else if (next < lines.length) edit.insertBefore(lines[next], texts);
  else edit.cut(html.length, html.length, endOfText(lines) + contextTextToHtml(texts.join("\n")));
  return checked(edit.result(), lines.slice(0, next), texts, lines.slice(next));
}

export function appendToHtml({ html, text }) {
  const { lines } = new LineEdit(html);
  return checked(html + endOfText(lines) + contextTextToHtml(textLines(text).join("\n")), lines, textLines(text), []);
}

// Text outside any block runs into the block that follows it.
const endOfText = (lines) => (lines.at(-1).end ? "" : "<br>");

function isHeadingLine(line) {
  return !line.cell && (line.heading || (line.text.startsWith("#") && Boolean(line.text.replace(/^#{1,6}\s+/, "").trim())));
}

export function headingLinesOfHtml(html) {
  return linesOf(html).lines.map(isHeadingLine);
}
