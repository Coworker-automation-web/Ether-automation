import { describe, expect, it } from "vitest";
import type { DocNode } from "../contracts";
import { HOSTILE_MARKDOWN } from "../fake/api";
import { assertAiAllowlist, markdownToDoc, MAX_AI_OUTPUT_CHARS, parseInline, sanitizeModelText } from "../markdown";

const ch = (code: number): string => String.fromCharCode(code);

/** Every node and mark type in a converted document. */
function vocabulary(nodes: readonly DocNode[]): { nodes: Set<string>; marks: Set<string>; hrefs: string[] } {
  const found = { nodes: new Set<string>(), marks: new Set<string>(), hrefs: [] as string[] };
  const walk = (node: DocNode): void => {
    found.nodes.add(node.type);
    for (const mark of node.marks ?? []) {
      found.marks.add(mark.type);
      if (mark.type === "link") found.hrefs.push(String(mark.attrs?.["href"]));
    }
    node.content?.forEach(walk);
  };
  nodes.forEach(walk);
  return found;
}

/** All the plain text of a converted document, to check that refused markup is still visible. */
function textOf(nodes: readonly DocNode[]): string {
  const walk = (node: DocNode): string => node.text ?? (node.content ?? []).map(walk).join("");
  return nodes.map(walk).join("\n");
}

describe("parseInline", () => {
  it("parses bold, italic and code", () => {
    expect(parseInline("a **b** *c* `d`")).toEqual([
      { type: "text", text: "a " },
      { type: "text", text: "b", marks: [{ type: "bold" }] },
      { type: "text", text: " " },
      { type: "text", text: "c", marks: [{ type: "italic" }] },
      { type: "text", text: " " },
      { type: "text", text: "d", marks: [{ type: "code" }] },
    ]);
  });

  it("leaves unmatched markers as text", () => {
    expect(parseInline("2 * 3 = 6")).toEqual([{ type: "text", text: "2 * 3 = 6" }]);
  });

  it("turns [label](https://...) into a link mark carrying the normalised URL", () => {
    expect(parseInline("see [the docs](https://example.com/docs) now")).toEqual([
      { type: "text", text: "see " },
      { type: "text", text: "the docs", marks: [{ type: "link", attrs: { href: "https://example.com/docs" } }] },
      { type: "text", text: " now" },
    ]);
    expect(parseInline("[x](HTTP://Example.com)")).toEqual([
      { type: "text", text: "x", marks: [{ type: "link", attrs: { href: "http://example.com/" } }] },
    ]);
  });

  it("combines emphasis with a link, and ignores an optional title", () => {
    expect(parseInline('**[b](https://example.com "T")**')).toEqual([
      { type: "text", text: "b", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com/" } }] },
    ]);
  });

  it("keeps code inert: no other mark applies to it", () => {
    expect(parseInline("[`x`](https://example.com)")).toEqual([{ type: "text", text: "x", marks: [{ type: "code" }] }]);
  });
});

describe("markdownToDoc: structure", () => {
  it("builds headings (h1/h2 -> h2, h3 -> h3), paragraphs and lists", () => {
    const doc = markdownToDoc("# Title\n\n## Sub\n\n### Third\n\nHello\nworld\n\n- a\n- b\n\n1. x\n2. y");
    expect(doc.map((n) => n.type)).toEqual(["heading", "heading", "heading", "paragraph", "bulletList", "orderedList"]);
    expect(doc.slice(0, 3).map((n) => n.attrs)).toEqual([{ level: 2 }, { level: 2 }, { level: 3 }]);
    expect(doc[3]?.content?.[0]?.text).toBe("Hello world");
    expect(doc[4]?.content).toHaveLength(2);
  });

  it("is not a heading beyond level 3: it becomes a bold paragraph of the same text", () => {
    const [block] = markdownToDoc("#### Deep *dive*");
    expect(block?.type).toBe("paragraph");
    expect(textOf([block!])).toBe("Deep dive");
    expect(vocabulary([block!]).marks.has("bold")).toBe(true);
  });

  it("handles quotes and fenced code verbatim", () => {
    const doc = markdownToDoc("> quoted\n\n```\nconst a = 1;\n\nb\n```");
    expect(doc[0]?.type).toBe("blockquote");
    expect(doc[1]).toEqual({ type: "codeBlock", content: [{ type: "text", text: "const a = 1;\n\nb" }] });
  });

  it("keeps markup inside a code fence as text, with no marks", () => {
    const [block] = markdownToDoc("```\n**x** [a](https://example.com) <b>y</b>\n```");
    expect(block).toEqual({ type: "codeBlock", content: [{ type: "text", text: "**x** [a](https://example.com) <b>y</b>" }] });
  });

  it("returns nothing for empty input, tolerates CRLF, and closes an unterminated fence", () => {
    expect(markdownToDoc("")).toEqual([]);
    expect(markdownToDoc("a\r\n\r\nb")).toHaveLength(2);
    expect(markdownToDoc("```\nabc")[0]).toEqual({ type: "codeBlock", content: [{ type: "text", text: "abc" }] });
  });

  it("strips closing hashes from a heading", () => {
    expect(textOf(markdownToDoc("## Title ##"))).toBe("Title");
    expect(textOf(markdownToDoc("## C#"))).toBe("C#");
  });
});

describe("markdownToDoc: raw HTML stays inert text", () => {
  it("never produces a node or mark outside the allowlist", () => {
    const doc = markdownToDoc('<img src=x onerror="alert(1)"> <script>alert(1)</script>');
    expect(doc).toHaveLength(1);
    expect(doc[0]?.type).toBe("paragraph");
    expect(textOf(doc)).toBe('<img src=x onerror="alert(1)"> <script>alert(1)</script>');
    expect(vocabulary(doc)).toEqual({ nodes: new Set(["paragraph", "text"]), marks: new Set(), hrefs: [] });
  });

  it("keeps a script block, an iframe, a style tag and entities exactly as typed", () => {
    for (const source of [
      "<script>fetch('/api/me')</script>",
      "<iframe src=\"https://evil.example\"></iframe>",
      "<style>body{display:none}</style>",
      "<a href=\"javascript:alert(1)\">x</a>",
      "&lt;script&gt;alert(1)&lt;/script&gt; &#x3C;b&#x3E;",
      "<!-- comment --> <svg onload=alert(1)>",
    ]) {
      const doc = markdownToDoc(source);
      expect(textOf(doc), source).toBe(source);
      expect(vocabulary(doc).nodes, source).toEqual(new Set(["paragraph", "text"]));
    }
  });

  it("keeps HTML inside list items, quotes and headings as text too", () => {
    const doc = markdownToDoc("- <b>x</b>\n\n> <i>y</i>\n\n## <u>z</u>");
    expect(textOf(doc)).toBe("<b>x</b>\n<i>y</i>\n<u>z</u>");
    expect([...vocabulary(doc).marks]).toEqual([]);
  });
});

describe("markdownToDoc: links", () => {
  it("allows http and https only; everything else keeps its source as visible text", () => {
    for (const [source, expectedText] of [
      ["[click](javascript:alert(1))", "[click](javascript:alert(1))"],
      ["[click](JAVASCRIPT:alert(1))", "[click](JAVASCRIPT:alert(1))"],
      ["[click](data:text/html;base64,PHNjcmlwdD4=)", "[click](data:text/html;base64,PHNjcmlwdD4=)"],
      ["[click](vbscript:x)", "[click](vbscript:x)"],
      ["[click](file:///etc/passwd)", "[click](file:///etc/passwd)"],
      ["[click](//evil.example)", "[click](//evil.example)"],
      ["[click](/relative)", "[click](/relative)"],
      ["[click](mailto:a@b.c)", "[click](mailto:a@b.c)"],
      ["[click](https://user:pw@evil.example/)", "[click](https://user:pw@evil.example/)"],
    ] as const) {
      const doc = markdownToDoc(source);
      expect(vocabulary(doc).marks.has("link"), source).toBe(false);
      expect(textOf(doc), source).toBe(expectedText);
    }
  });

  it("a script URL cannot be smuggled past the check with whitespace, control characters or case", () => {
    for (const source of [
      "[x](java\tscript:alert(1))",
      `[x](java${ch(10)}script:alert(1))`,
      `[x](${ch(1)}javascript:alert(1))`,
      "[x]( javascript:alert(1) )",
      "[x](&#106;avascript:alert(1))",
      "[x](%6Aavascript:alert(1))",
      "[x](jav&#x09;ascript:alert(1))",
    ]) {
      expect(vocabulary(markdownToDoc(source)).marks.has("link"), source).toBe(false);
    }
  });

  it("keeps an image as text, never as an image or a link", () => {
    const doc = markdownToDoc("![pixel](https://evil.example/p.png)");
    expect(textOf(doc)).toBe("![pixel](https://evil.example/p.png)");
    expect(vocabulary(doc).marks.has("link")).toBe(false);
    expect(vocabulary(doc).nodes.has("image")).toBe(false);
  });

  it("does not auto-link bare URLs or <angle> autolinks", () => {
    const doc = markdownToDoc("https://example.com and <https://example.com>");
    expect(vocabulary(doc).marks.has("link")).toBe(false);
  });

  it("every link it does create is an absolute http(s) URL equal to its own normalisation", () => {
    const { hrefs } = vocabulary(markdownToDoc("[a](https://example.com) [b](http://example.org/x?y=1#z) [c](HTTPS://EXAMPLE.NET)"));
    expect(hrefs).toEqual(["https://example.com/", "http://example.org/x?y=1#z", "https://example.net/"]);
  });
});

describe("markdownToDoc: the hostile sample the mock streams", () => {
  const doc = markdownToDoc(HOSTILE_MARKDOWN);
  const found = vocabulary(doc);

  it("produces only allowlisted nodes and marks", () => {
    expect([...found.nodes].sort()).toEqual(["bulletList", "heading", "listItem", "paragraph", "text"]);
    expect([...found.marks].sort()).toEqual(["bold", "code", "italic", "link"]);
    expect(() => assertAiAllowlist(doc)).not.toThrow();
  });

  it("links only to the one safe URL", () => {
    expect(found.hrefs).toEqual(["https://example.com/docs?a=1&b=2"]);
  });

  it("keeps every refused construct visible as text", () => {
    const text = textOf(doc);
    expect(text).toContain("<script>window.__pwned = 1</script>");
    expect(text).toContain('<img src=x onerror="window.__pwned = 2">');
    expect(text).toContain("[click me](javascript:window.__pwned=3)");
    expect(text).toContain("![tracking pixel](https://evil.example/pixel.png)");
    expect(text).toContain("[user info](https://user:pass@evil.example/login)");
    expect(text).toContain("<b>tags</b>");
  });
});

describe("sanitizeModelText", () => {
  it("removes controls, bidi overrides and the BOM, and keeps tab, newline and ordinary text", () => {
    const dirty = `a${ch(0)}b${ch(7)}c${ch(0x1b)}d${ch(0x202e)}e${ch(0x2066)}f${ch(0xfeff)}g${ch(0x85)}h\ti\nj`;
    expect(sanitizeModelText(dirty)).toBe("abcdefgh\ti\nj");
  });

  it("keeps emoji sequences, joiners and right-to-left text", () => {
    const text = "👨‍👩‍👧 café 日本語 שלום مرحبا";
    expect(sanitizeModelText(text)).toBe(text);
  });

  it("replaces an unpaired surrogate and leaves a valid pair alone", () => {
    expect(sanitizeModelText(`a${ch(0xd800)}b`)).toBe("a\ufffdb");
    expect(sanitizeModelText(`a${ch(0xdc00)}b`)).toBe("a\ufffdb");
    expect(sanitizeModelText("a😀b")).toBe("a😀b");
  });

  it("turns line and paragraph separators into newlines", () => {
    expect(sanitizeModelText(`a${ch(0x2028)}b${ch(0x2029)}c`)).toBe("a\nb\nc");
  });

  it("caps the length, even if the cut lands inside a surrogate pair", () => {
    const out = sanitizeModelText("a".repeat(MAX_AI_OUTPUT_CHARS - 1) + "😀tail");
    expect(out.length).toBeLessThanOrEqual(MAX_AI_OUTPUT_CHARS);
    expect(out.endsWith("\ufffd")).toBe(true);
  });

  it("is applied before conversion, so a bidi override cannot reach a text node", () => {
    expect(textOf(markdownToDoc(`safe${ch(0x202e)}txt.exe`))).toBe("safetxt.exe");
  });
});

describe("assertAiAllowlist", () => {
  const text = (value: string): DocNode => ({ type: "text", text: value });
  const para = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });

  it("accepts what the converter emits", () => {
    expect(() => assertAiAllowlist(markdownToDoc("# a\n\n- b\n\n1. c\n\n> d\n\n```\ne\n```\n\n[f](https://example.com)"))).not.toThrow();
  });

  it.each<[string, DocNode]>([
    ["an unknown node", { type: "image", attrs: { src: "https://evil.example/x.png" } }],
    ["an aiBlock (attribution cannot be forged by output)", { type: "aiBlock", content: [para(text("x"))] }],
    ["a hard break", para({ type: "hardBreak" })],
    ["a table", { type: "table", content: [] }],
    ["heading level 1", { type: "heading", attrs: { level: 1 }, content: [text("x")] }],
    ["heading level 4", { type: "heading", attrs: { level: 4 }, content: [text("x")] }],
    ["a heading with extra attributes", { type: "heading", attrs: { level: 2, id: "x" }, content: [text("x")] }],
    ["a paragraph with attributes", { type: "paragraph", attrs: { style: "x" }, content: [text("x")] }],
    ["an unknown mark", para({ type: "text", text: "x", marks: [{ type: "underline" }] })],
    ["a script link", para({ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] })],
    ["a link with no href", para({ type: "text", text: "x", marks: [{ type: "link" }] })],
    ["a link with extra attributes", para({ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "https://example.com/", onclick: "x" } }] })],
    ["a non-normalised link", para({ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "HTTPS://Example.com" } }] })],
    ["a mark with attributes", para({ type: "text", text: "x", marks: [{ type: "bold", attrs: { style: "x" } }] })],
    ["code combined with another mark", para({ type: "text", text: "x", marks: [{ type: "code" }, { type: "bold" }] })],
    ["marks inside a code block", { type: "codeBlock", content: [{ type: "text", text: "x", marks: [{ type: "bold" }] }] }],
    ["an empty text node", para({ type: "text", text: "" })],
    ["a list without items", { type: "bulletList", content: [] }],
    ["a list item holding a heading", { type: "bulletList", content: [{ type: "listItem", content: [{ type: "heading", attrs: { level: 2 } }] }] }],
    ["a paragraph inside a paragraph", para({ type: "paragraph" })],
    ["a top-level text node", text("x")],
  ])("rejects %s", (_name, node) => {
    expect(() => assertAiAllowlist([node])).toThrow(/AI output/);
  });
});

describe("markdownToDoc: hostile input stays linear", () => {
  // These shapes make a naive heading/link/emphasis pattern rescan quadratically. At this size the linear
  // converter needs well under 200 ms for each; the unbounded link target it replaced needed about a second.
  const N = 60_000;
  const cases: [string, string][] = [
    ["a long run of spaces inside a heading", `# a${" ".repeat(N)}b`],
    ["a long run of trailing hashes", `# a ${"#".repeat(N)} b`],
    ["thousands of unclosed link labels", "[".repeat(N)],
    ["unclosed link targets", "[a](".repeat(N / 4)],
    ["a link target followed by a long run of spaces", `[a](https://example.com${" ".repeat(N)}`],
    ["unclosed bold and italic openers", "**a ".repeat(N / 4) + "*b ".repeat(N / 4)],
    ["alternating stars", "*a".repeat(N / 2)],
    ["unclosed code spans", "`a".repeat(N / 2)],
    ["a very long single line", "word ".repeat(N / 5)],
    ["many short lines", "- x\n".repeat(N / 4)],
    ["deeply nested-looking quotes", "> ".repeat(N / 2) + "x"],
  ];

  it.each(cases)("%s", (_name, source) => {
    const start = performance.now();
    const doc = markdownToDoc(source);
    expect(performance.now() - start).toBeLessThan(500);
    expect(() => assertAiAllowlist(doc)).not.toThrow();
  });
});
