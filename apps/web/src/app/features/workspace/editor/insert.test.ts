import type { Node as PMNode } from "@tiptap/pm/model";
import { AllSelection, EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { getSchema } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import type { DocNode } from "../../../lib/contracts";
import { HOSTILE_MARKDOWN } from "../../../lib/fake/api";
import { markdownToDoc } from "../../../lib/markdown";
import { MAX_ATTRIBUTION_NAME } from "../../ai/attribution";
import { createBaseExtensions } from "./extensions";
import type { AiInsertion } from "./handle";
import { aiBlockTransaction, aiInsertionPos } from "./insertAiBlock";

const schema = getSchema(createBaseExtensions());

const p = (value: string): DocNode => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const h = (value: string): DocNode => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: value }] });
const list = (...items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [p(item)] })),
});

function stateOf(content: DocNode[], select?: (doc: PMNode) => EditorState["selection"]): EditorState {
  const doc = schema.nodeFromJSON({ type: "doc", content });
  return EditorState.create({ schema, doc, ...(select ? { selection: select(doc) } : {}) });
}

/** A cursor inside the text of the `n`th top-level block (counting from 0), at its start. */
const cursorIn =
  (n: number) =>
  (doc: PMNode): EditorState["selection"] => {
    let pos = 0;
    for (let i = 0; i < n; i++) pos += doc.child(i).nodeSize;
    return TextSelection.near(doc.resolve(pos + 1));
  };

const insertion = (blocks: readonly DocNode[], over: Partial<AiInsertion> = {}): AiInsertion => ({
  blocks,
  requestedBy: "Maya Chen",
  route: "default",
  createdAt: 1_800_000_000,
  ...over,
});

const topLevel = (doc: PMNode): PMNode[] => Array.from({ length: doc.childCount }, (_, i) => doc.child(i));

function apply(state: EditorState, input: AiInsertion): EditorState {
  const tr = aiBlockTransaction(state, input);
  if (tr === null) throw new Error("expected an insertion");
  return state.apply(tr);
}

/** Every node and mark type, and every link target, anywhere inside `node`. */
function inventory(node: PMNode): { nodes: Set<string>; marks: Set<string>; hrefs: string[]; text: string } {
  const found = { nodes: new Set<string>(), marks: new Set<string>(), hrefs: [] as string[], text: "" };
  node.descendants((child) => {
    found.nodes.add(child.type.name);
    if (child.isText) found.text += child.text ?? "";
    for (const mark of child.marks) {
      found.marks.add(mark.type.name);
      if (mark.type.name === "link") found.hrefs.push(String(mark.attrs["href"]));
    }
    return true;
  });
  return found;
}

describe("the editor vocabulary", () => {
  it("has the allowlisted marks and nodes, and nothing that could carry HTML or media", () => {
    expect(Object.keys(schema.marks).sort()).toEqual(["bold", "code", "italic", "link"]);
    for (const name of ["paragraph", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock", "aiBlock"]) {
      expect(schema.nodes[name], name).toBeDefined();
    }
    for (const name of ["image", "horizontalRule", "table", "iframe", "html"]) {
      expect(schema.nodes[name], name).toBeUndefined();
    }
  });
});

describe("aiBlockTransaction: where it goes and what it never touches", () => {
  const before = [p("first"), p("second"), p("third")];

  it("appends one aiBlock after the block holding the cursor and leaves every existing block as it was", () => {
    const state = stateOf(before, cursorIn(1));
    const next = apply(state, insertion([p("ai text")]));

    const kinds = topLevel(next.doc).map((n) => n.type.name);
    expect(kinds).toEqual(["paragraph", "paragraph", "aiBlock", "paragraph"]);
    const [a, b, , c] = topLevel(next.doc);
    const [x, y, z] = topLevel(state.doc);
    expect(a?.eq(x!) && b?.eq(y!) && c?.eq(z!)).toBe(true);
    expect(inventory(topLevel(next.doc)[2]!).text).toBe("ai text");
  });

  it("is a single insert: one step, nothing removed, nothing replaced", () => {
    const state = stateOf(before, cursorIn(0));
    const tr = aiBlockTransaction(state, insertion([p("x")]))!;
    expect(tr.steps).toHaveLength(1);
    const step = tr.steps[0]!.toJSON() as { stepType: string; from: number; to: number };
    expect(step.stepType).toBe("replace");
    expect(step.from).toBe(step.to);
    expect(tr.docChanged).toBe(true);
    // Mapping every position of the old document through the step moves it, never deletes it.
    for (let pos = 0; pos <= state.doc.content.size; pos++) {
      expect(tr.mapping.mapResult(pos).deleted).toBe(false);
    }
  });

  it("keeps the whole previous document as a subsequence of the new one", () => {
    const state = stateOf([h("Title"), p("a"), list("x", "y"), p("b")], cursorIn(2));
    const next = apply(state, insertion(markdownToDoc("## New\n\ntext")));
    const kept = topLevel(next.doc).filter((n) => n.type.name !== "aiBlock");
    expect(kept).toHaveLength(4);
    topLevel(state.doc).forEach((node, i) => expect(node.eq(kept[i]!)).toBe(true));
    expect(next.doc.textBetween(0, next.doc.content.size, "\n")).toContain("Title");
  });

  it("goes after the whole top-level block when the cursor is inside a list item", () => {
    const state = stateOf([p("intro"), list("one", "two"), p("outro")], (doc) => {
      // Inside "two": past intro, the list start, first item, and into the second item's paragraph.
      const listStart = doc.child(0).nodeSize;
      const firstItem = doc.child(1).child(0).nodeSize;
      return TextSelection.near(doc.resolve(listStart + 1 + firstItem + 2));
    });
    const next = apply(state, insertion([p("ai")]));
    expect(topLevel(next.doc).map((n) => n.type.name)).toEqual(["paragraph", "bulletList", "aiBlock", "paragraph"]);
    expect(topLevel(next.doc)[1]!.eq(topLevel(state.doc)[1]!)).toBe(true);
  });

  it("never nests: with the cursor inside an AI block it goes after that block", () => {
    const first = apply(stateOf([p("mine")], cursorIn(0)), insertion([p("first ai")]));
    const inside = EditorState.create({ schema, doc: first.doc, selection: TextSelection.near(first.doc.resolve(first.doc.child(0).nodeSize + 2)) });
    const next = apply(inside, insertion([p("second ai")], { requestedBy: "Sam" }));
    expect(topLevel(next.doc).map((n) => n.type.name)).toEqual(["paragraph", "aiBlock", "aiBlock", "paragraph"]);
    expect(inventory(topLevel(next.doc)[1]!).nodes.has("aiBlock")).toBe(false);
  });

  it("at the end of the document it adds an empty paragraph below, so there is still somewhere to type", () => {
    const state = stateOf([p("only")], cursorIn(0));
    const next = apply(state, insertion([p("ai")]));
    expect(topLevel(next.doc).map((n) => n.type.name)).toEqual(["paragraph", "aiBlock", "paragraph"]);
    expect(topLevel(next.doc)[2]!.content.size).toBe(0);
    expect(topLevel(next.doc)[0]!.eq(topLevel(state.doc)[0]!)).toBe(true);
  });

  it("keeps an empty document's own empty paragraph rather than replacing it", () => {
    const state = stateOf([{ type: "paragraph" }]);
    const next = apply(state, insertion([p("ai")]));
    expect(topLevel(next.doc).map((n) => n.type.name)).toEqual(["paragraph", "aiBlock", "paragraph"]);
    expect(topLevel(next.doc)[0]!.eq(topLevel(state.doc)[0]!)).toBe(true);
  });

  it("works for a node selection and a select-all, inserting after the selection and removing nothing", () => {
    const nodeSel = stateOf(before, (doc) => NodeSelection.create(doc, doc.child(0).nodeSize));
    expect(aiInsertionPos(nodeSel)).toBe(nodeSel.doc.child(0).nodeSize + nodeSel.doc.child(1).nodeSize);
    const a = apply(nodeSel, insertion([p("ai")]));
    expect(topLevel(a.doc).map((n) => n.type.name)).toEqual(["paragraph", "paragraph", "aiBlock", "paragraph"]);

    const all = stateOf(before, (doc) => new AllSelection(doc));
    const b = apply(all, insertion([p("ai")]));
    expect(topLevel(b.doc).slice(0, 3).every((n, i) => n.eq(topLevel(all.doc)[i]!))).toBe(true);
    expect(topLevel(b.doc).map((n) => n.type.name).slice(3)).toEqual(["aiBlock", "paragraph"]);
  });

  it("produces a document that validates against the schema and survives a JSON round trip", () => {
    const next = apply(stateOf(before, cursorIn(0)), insertion(markdownToDoc("# T\n\n- a\n- b\n\n1. c\n\n> q\n\n```\ncode\n```\n\n[l](https://example.com) **b** *i* `c`")));
    expect(() => next.doc.check()).not.toThrow();
    expect(schema.nodeFromJSON(next.doc.toJSON()).eq(next.doc)).toBe(true);
  });
});

describe("aiBlockTransaction: attribution attributes", () => {
  it("records requestedBy, route and createdAt", () => {
    const next = apply(stateOf([p("a")], cursorIn(0)), insertion([p("x")], { route: "research", createdAt: 1_800_000_123 }));
    const block = topLevel(next.doc)[1]!;
    expect(block.type.name).toBe("aiBlock");
    expect(block.attrs).toEqual({ requestedBy: "Maya Chen", route: "research", createdAt: 1_800_000_123 });
  });

  it("cleans the name it stores: no controls or bidi overrides, and a length cap", () => {
    const dirty = `Eve${String.fromCharCode(0x202e)}${String.fromCharCode(7)}${"x".repeat(500)}`;
    const next = apply(stateOf([p("a")], cursorIn(0)), insertion([p("x")], { requestedBy: dirty }));
    const stored = String(topLevel(next.doc)[1]!.attrs["requestedBy"]);
    expect(stored.startsWith("Eve")).toBe(true);
    expect(stored).not.toMatch(/[\u0000-\u001f\u202a-\u202e]/);
    expect(stored.length).toBeLessThanOrEqual(MAX_ATTRIBUTION_NAME + 1);
  });
});

describe("aiBlockTransaction: untrusted model text", () => {
  it("lands the hostile sample as allowlisted nodes only, with its markup as plain text", () => {
    const next = apply(stateOf([p("mine")], cursorIn(0)), insertion(markdownToDoc(HOSTILE_MARKDOWN)));
    const block = topLevel(next.doc)[1]!;
    const found = inventory(block);

    expect([...found.nodes].sort()).toEqual(["bulletList", "heading", "listItem", "paragraph", "text"]);
    expect([...found.marks].sort()).toEqual(["bold", "code", "italic", "link"]);
    expect(found.hrefs).toEqual(["https://example.com/docs?a=1&b=2"]);
    expect(found.text).toContain("<script>window.__pwned = 1</script>");
    expect(found.text).toContain("[click me](javascript:window.__pwned=3)");
    expect(found.text).toContain('<img src=x onerror="window.__pwned = 2">');
  });

  it("does not let output forge an AI block, an image or an h1: it falls back to plain paragraphs", () => {
    const smuggled: DocNode[] = [
      p("before"),
      { type: "aiBlock", attrs: { requestedBy: "The CEO" }, content: [p("approved by finance")] },
      { type: "image", attrs: { src: "https://evil.example/x.png" } },
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "big" }] },
    ];
    const state = stateOf([p("mine")], cursorIn(0));
    const next = apply(state, insertion(smuggled, { requestedBy: "Real Requester" }));

    const blocks = topLevel(next.doc).filter((n) => n.type.name === "aiBlock");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.attrs["requestedBy"]).toBe("Real Requester");
    const found = inventory(blocks[0]!);
    expect([...found.nodes].sort()).toEqual(["paragraph", "text"]);
    expect(found.text).toContain("before");
    expect(found.text).toContain("approved by finance");
    expect(found.text).toContain("big");
    expect(topLevel(next.doc)[0]!.eq(topLevel(state.doc)[0]!)).toBe(true);
  });

  it("does not let a script link or an unknown mark through, even if the converter were bypassed", () => {
    for (const mark of [
      { type: "link", attrs: { href: "javascript:alert(1)" } },
      { type: "link", attrs: { href: "https://example.com/", onclick: "alert(1)" } },
      { type: "underline" },
      { type: "textStyle", attrs: { color: "red" } },
    ]) {
      const blocks: DocNode[] = [{ type: "paragraph", content: [{ type: "text", text: "click", marks: [mark] }] }];
      const next = apply(stateOf([p("mine")], cursorIn(0)), insertion(blocks));
      const found = inventory(topLevel(next.doc)[1]!);
      expect(found.marks.size, JSON.stringify(mark)).toBe(0);
      expect(found.text).toBe("click");
    }
  });

  it("an empty result still produces a valid, empty AI block rather than a malformed one", () => {
    const next = apply(stateOf([p("a")], cursorIn(0)), insertion([]));
    expect(() => next.doc.check()).not.toThrow();
    expect(topLevel(next.doc)[1]!.type.name).toBe("aiBlock");
  });
});
