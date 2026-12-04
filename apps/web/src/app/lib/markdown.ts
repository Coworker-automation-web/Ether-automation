import type { DocMark, DocNode } from "./contracts";
import { stripUnsafeChars } from "./safe-text";
import { safeHttpUrl } from "./safe-url";

/**
 * Converts model-written Markdown into editor document nodes. This is the only door model text
 * has into the document, so it is an allowlist, not a filter:
 *
 *   blocks: paragraph, heading (h2/h3), bulletList, orderedList (+ listItem), blockquote, codeBlock
 *   marks:  bold, italic, code, link (absolute http/https only)
 *
 * Anything else (HTML, images, tables, h4+, rules, `javascript:` links...) is kept as plain text,
 * so it is visible and inert. Nodes are built as plain objects: no HTML is produced or parsed on
 * this path. Every pattern below is linear-time on hostile input (see markdown.test.ts).
 */

/** Longest model output the client will convert or insert. A runaway stream stops here. */
export const MAX_AI_OUTPUT_CHARS = 100_000;

const FENCE = /^\s{0,3}(```|~~~)/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d{1,9}[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
// The label class excludes `[` and `]`, so a run of openers cannot make the matcher rescan. The target and
// title are length-bounded: an unbounded target class would also match `[` and `(`, and a run of "[a](" would
// then rescan to the end of the input from every opener (quadratic).
const LINK_BODY = String.raw`\[[^\[\]\n]+\]\(\s*[^\s)]{1,2048}(?:\s+"[^"\n]{0,300}")?\s*\)`;
const LINK = new RegExp(String.raw`^\[([^\[\]\n]+)\]\(\s*([^\s)]{1,2048})(?:\s+"[^"\n]{0,300}")?\s*\)$`);
const INLINE = new RegExp(
  [
    "(`[^`\\n]+`)", // code
    `(!?${LINK_BODY})`, // link, or an image (kept as text)
    "(\\*\\*[^\\s*](?:[^*]*[^\\s*])?\\*\\*)", // bold
    "(\\*[^\\s*](?:[^*]*[^\\s*])?\\*)", // italic
  ].join("|"),
  "g",
);

/** Model text with controls, bidi overrides and broken surrogate pairs removed, and a hard length cap. */
export function sanitizeModelText(input: string): string {
  return stripUnsafeChars(input.slice(0, MAX_AI_OUTPUT_CHARS).replace(/[\u2028\u2029]/g, "\n"));
}

function textNode(text: string, marks: readonly DocMark[]): DocNode[] {
  if (text === "") return [];
  return marks.length === 0 ? [{ type: "text", text }] : [{ type: "text", text, marks }];
}

function linkNodes(source: string, marks: readonly DocMark[]): DocNode[] {
  // `![alt](src)` is an image: images are not in the vocabulary, so it stays as the text it was.
  if (source.startsWith("!")) return textNode(source, marks);
  const parts = LINK.exec(source);
  const href = safeHttpUrl(parts?.[2]);
  // A refused target keeps the whole `[label](target)` source as inert text, so nothing is hidden.
  if (parts === null || href === null) return textNode(source, marks);
  return parseInline(parts[1] ?? "", [...marks, { type: "link", attrs: { href } }]);
}

export function parseInline(text: string, marks: readonly DocMark[] = []): DocNode[] {
  const out: DocNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    out.push(...textNode(text.slice(last, start), marks));
    const [whole, code, link, bold, italic] = match;
    if (code) {
      // The code mark excludes every other mark in the schema.
      out.push(...textNode(code.slice(1, -1), [{ type: "code" }]));
    } else if (link) {
      out.push(...linkNodes(link, marks));
    } else if (bold) {
      out.push(...parseInline(bold.slice(2, -2), [...marks, { type: "bold" }]));
    } else if (italic) {
      out.push(...parseInline(italic.slice(1, -1), [...marks, { type: "italic" }]));
    }
    last = start + whole.length;
  }
  out.push(...textNode(text.slice(last), marks));
  return out;
}

function paragraph(text: string, marks: readonly DocMark[] = []): DocNode {
  const content = parseInline(text, marks);
  return content.length === 0 ? { type: "paragraph" } : { type: "paragraph", content };
}

function list(type: "bulletList" | "orderedList", items: readonly string[]): DocNode {
  return {
    type,
    content: items.map((item) => ({ type: "listItem", content: [paragraph(item)] })),
  };
}

/** `# text` .. `###### text`, parsed without a backtracking pattern. */
function parseHeading(line: string): { level: number; text: string } | null {
  let level = 0;
  while (level < line.length && line[level] === "#") level++;
  if (level === 0 || level > 6) return null;
  const after = line[level];
  if (after !== " " && after !== "\t") return null;
  let text = line.slice(level).trim();
  // An optional closing run of #s ("## Title ##").
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  if (end < text.length && (end === 0 || text[end - 1] === " " || text[end - 1] === "\t")) text = text.slice(0, end).trimEnd();
  return { level, text };
}

function heading(level: number, text: string): DocNode {
  // The prototype styles h2/h3 only, so # and ## both land on h2 and ### on h3. Deeper levels are
  // not headings in this vocabulary: they become a bold paragraph (the text, with its emphasis).
  if (level > 3) return paragraph(text, [{ type: "bold" }]);
  const content = parseInline(text);
  const attrs = { level: level <= 2 ? 2 : 3 };
  return content.length === 0 ? { type: "heading", attrs } : { type: "heading", attrs, content };
}

export function markdownToDoc(markdown: string): DocNode[] {
  const lines = sanitizeModelText(markdown).replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocNode[] = [];
  let buffer: string[] = [];

  const flushParagraph = (): void => {
    if (buffer.length > 0) blocks.push(paragraph(buffer.join(" ").trim()));
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (FENCE.test(line)) {
      flushParagraph();
      const code: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i] ?? "")) {
        code.push(lines[i] ?? "");
        i++;
      }
      const text = code.join("\n");
      blocks.push(text === "" ? { type: "codeBlock" } : { type: "codeBlock", content: [{ type: "text", text }] });
      continue;
    }

    if (line.trim() === "") {
      flushParagraph();
      continue;
    }

    const parsed = parseHeading(line);
    if (parsed) {
      flushParagraph();
      blocks.push(heading(parsed.level, parsed.text));
      continue;
    }

    const kind = BULLET.test(line) ? "bulletList" : ORDERED.test(line) ? "orderedList" : null;
    if (kind) {
      flushParagraph();
      const pattern = kind === "bulletList" ? BULLET : ORDERED;
      const items: string[] = [];
      while (i < lines.length) {
        const m = pattern.exec(lines[i] ?? "");
        if (!m) break;
        items.push((m[1] ?? "").trim());
        i++;
      }
      i--;
      blocks.push(list(kind, items));
      continue;
    }

    if (QUOTE.test(line)) {
      flushParagraph();
      const quoted: string[] = [];
      while (i < lines.length) {
        const m = QUOTE.exec(lines[i] ?? "");
        if (!m) break;
        quoted.push((m[1] ?? "").trim());
        i++;
      }
      i--;
      blocks.push({ type: "blockquote", content: [paragraph(quoted.join(" ").trim())] });
      continue;
    }

    buffer.push(line.trim());
  }

  flushParagraph();
  return blocks;
}

// ---------------------------------------------------------------------------------------------
// The allowlist, stated once more as a checker. The converter above only builds these shapes; the
// editor boundary calls this before anything reaches a ProseMirror transaction, so a bug here or a
// future caller cannot widen what model output may contain.
// ---------------------------------------------------------------------------------------------

const TOP_LEVEL: ReadonlySet<string> = new Set(["paragraph", "heading", "bulletList", "orderedList", "blockquote", "codeBlock"]);
const CHILDREN: Readonly<Record<string, readonly string[]>> = {
  paragraph: ["text"],
  heading: ["text"],
  codeBlock: ["text"],
  bulletList: ["listItem"],
  orderedList: ["listItem"],
  listItem: ["paragraph"],
  blockquote: ["paragraph"],
};
const MARKS: ReadonlySet<string> = new Set(["bold", "italic", "code", "link"]);
const HEADING_LEVELS: ReadonlySet<unknown> = new Set([2, 3]);

function assertNode(node: DocNode, parent: string | null): void {
  const type = node.type;
  const allowedHere = parent === null ? TOP_LEVEL.has(type) : (CHILDREN[parent]?.includes(type) ?? false);
  if (!allowedHere) throw new Error(`AI output: "${type}" is not allowed${parent === null ? " here" : ` inside "${parent}"`}`);

  if (type === "text") {
    if (typeof node.text !== "string" || node.text === "" || node.content !== undefined || node.attrs !== undefined) {
      throw new Error("AI output: malformed text node");
    }
    const marks = node.marks ?? [];
    if (parent === "codeBlock" && marks.length > 0) throw new Error("AI output: marks inside a code block");
    const seen = new Set<string>();
    for (const mark of marks) {
      if (!MARKS.has(mark.type) || seen.has(mark.type)) throw new Error(`AI output: mark "${mark.type}" is not allowed`);
      seen.add(mark.type);
      if (mark.type === "link") {
        const href = mark.attrs?.["href"];
        if (typeof href !== "string" || safeHttpUrl(href) !== href || Object.keys(mark.attrs ?? {}).length !== 1) {
          throw new Error("AI output: link target is not an http(s) URL");
        }
      } else if (mark.attrs !== undefined) {
        throw new Error(`AI output: mark "${mark.type}" takes no attributes`);
      }
      if (mark.type === "code" && marks.length > 1) throw new Error("AI output: code excludes other marks");
    }
    return;
  }

  if (node.marks !== undefined || node.text !== undefined) throw new Error("AI output: malformed node");
  if (type === "heading") {
    if (!HEADING_LEVELS.has(node.attrs?.["level"]) || Object.keys(node.attrs ?? {}).length !== 1) {
      throw new Error("AI output: bad heading level");
    }
  } else if (node.attrs !== undefined) {
    throw new Error(`AI output: "${type}" takes no attributes`);
  }
  if ((type === "bulletList" || type === "orderedList" || type === "listItem") && (node.content?.length ?? 0) === 0) {
    throw new Error(`AI output: empty "${type}"`);
  }
  for (const child of node.content ?? []) assertNode(child, type);
}

/** Throws if `nodes` contains anything outside the AI-output allowlist. */
export function assertAiAllowlist(nodes: readonly DocNode[]): void {
  for (const node of nodes) assertNode(node, null);
}
