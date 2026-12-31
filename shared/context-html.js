import { htmlFragment, hiddenHtmlTags, escapeHtmlText } from "./html-tree.js";
import { CONTEXT_DOCUMENT_MAX_CHARS } from "./context-budget.js";

const allowedContextTags = new Set([
  "b",
  "blockquote",
  "br",
  "code",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "i",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
]);

const voidContextTags = new Set(["br"]);

export { escapeHtmlText as escapeContextHtml } from "./html-tree.js";

export function looksLikeContextHtml(value = "") {
  return htmlFragment(value).childNodes.some((node) => Boolean(node.tagName));
}

export function sanitizeContextHtml(value = "") {
  const render = (node) => {
    if (hiddenHtmlTags.has(node.tagName) || node.nodeName === "#comment") return "";
    if (node.nodeName === "#text") return escapeHtmlText(node.value);
    const children = (node.childNodes || []).map(render).join("");
    if (!allowedContextTags.has(node.tagName)) return children;
    return voidContextTags.has(node.tagName) ? `<${node.tagName}>` : `<${node.tagName}>${children}</${node.tagName}>`;
  };
  return render(htmlFragment(value)).trim() || "<p><br></p>";
}

export function normalizeContextBodyForStorage(value = "") {
  const text = String(value || "").slice(0, CONTEXT_DOCUMENT_MAX_CHARS);
  return looksLikeContextHtml(text) ? sanitizeContextHtml(text) : text;
}

export function contextTextToHtml(value) {
  const lines = String(value || "").replace(/\r\n/g, "\n").split("\n");
  let html = "";
  let listType = "";

  function closeList() {
    if (!listType) return;
    html += `</${listType}>`;
    listType = "";
  }

  function openList(nextType) {
    if (listType === nextType) return;
    closeList();
    listType = nextType;
    html += `<${listType}>`;
  }

  lines.forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      return;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      closeList();
      const level = Math.min(heading[1].length, 3);
      html += `<h${level}>${escapeHtmlText(heading[2])}</h${level}>`;
      return;
    }

    const unordered = /^[-*]\s+(.+)$/.exec(trimmed);
    if (unordered) {
      openList("ul");
      html += `<li>${escapeHtmlText(unordered[1])}</li>`;
      return;
    }

    const ordered = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (ordered) {
      openList("ol");
      html += `<li>${escapeHtmlText(ordered[1])}</li>`;
      return;
    }

    closeList();
    html += `<p>${escapeHtmlText(trimmed)}</p>`;
  });

  closeList();
  return html || "<p><br></p>";
}
