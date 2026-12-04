import { Fragment, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { DocNode } from "../../../lib/contracts";
import { assertAiAllowlist } from "../../../lib/markdown";
import { attributionName } from "../../ai/attribution";
import { docToPlainText } from "../../ai/prompt";
import type { AiInsertion } from "./handle";

/** After the top-level block under the cursor, so AI text is always a new block and never lands inside user text. */
export function aiInsertionPos(state: EditorState): number {
  const { $to } = state.selection;
  // Depth 0: a node or whole-document selection, whose end already sits between top-level blocks.
  return $to.depth >= 1 ? $to.after(1) : $to.pos;
}

/** The text of `blocks` as plain paragraphs: the fallback when structured output is refused. */
function plainParagraphs(blocks: readonly DocNode[]): DocNode[] {
  const text = docToPlainText({ type: "doc", content: blocks });
  return text
    .split(/\n{2,}/)
    .filter((part) => part !== "")
    .map((part) => ({ type: "paragraph", content: [{ type: "text", text: part }] }));
}

function createBlock(schema: Schema, input: AiInsertion, blocks: readonly DocNode[]): PMNode {
  const type = schema.nodes["aiBlock"];
  if (type === undefined) throw new Error("The editor schema has no aiBlock node");
  const content = blocks.length > 0 ? blocks : [{ type: "paragraph" }];
  // nodeFromJSON throws on any node or mark the schema does not declare; createChecked and check()
  // throw on any structure it does not allow. Nothing is dropped or "fixed up" silently.
  const node = type.createChecked(
    { requestedBy: attributionName(input.requestedBy), route: input.route, createdAt: input.createdAt },
    Fragment.fromArray(content.map((block) => schema.nodeFromJSON(block))),
  );
  node.check();
  return node;
}

/**
 * Builds the AI block. Output outside the allowlist or the schema is not inserted as structure: its
 * text goes in as plain paragraphs instead. Null only if even that cannot be built.
 */
export function buildAiBlock(schema: Schema, input: AiInsertion): PMNode | null {
  try {
    assertAiAllowlist(input.blocks);
    return createBlock(schema, input, input.blocks);
  } catch {
    try {
      return createBlock(schema, input, plainParagraphs(input.blocks));
    } catch {
      return null;
    }
  }
}

/**
 * The single transaction that adds an AI generation to the document: one insert, no deletes, no
 * replaces. Null when it cannot be placed (the caller reports it). Dispatching it is one Yjs update.
 */
export function aiBlockTransaction(state: EditorState, input: AiInsertion): Transaction | null {
  const block = buildAiBlock(state.schema, input);
  if (block === null) return null;

  const pos = aiInsertionPos(state);
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.canReplaceWith($pos.index(), $pos.index(), block.type)) return null;

  // At the very end of the document, keep a paragraph below the block so there is somewhere to keep typing.
  const paragraph = state.schema.nodes["paragraph"];
  const atEnd = pos === state.doc.content.size && paragraph !== undefined;
  const content = atEnd && paragraph !== undefined ? Fragment.fromArray([block, paragraph.create()]) : Fragment.from(block);
  return state.tr.insert(pos, content);
}
