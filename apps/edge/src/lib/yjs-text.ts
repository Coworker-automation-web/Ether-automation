import { YJS } from "@ether/shared";
import * as Y from "yjs";

/** Plain text of the TipTap fragment, one line per block. Used only to build a summary prompt. */
export function fragmentText(doc: Y.Doc): string {
  const out: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlText | Y.XmlHook | Y.XmlFragment, depth: number): void => {
    if (node instanceof Y.XmlText) {
      let line = "";
      for (const op of node.toDelta() as Array<{ insert?: unknown }>) if (typeof op.insert === "string") line += op.insert;
      if (line) out.push(line);
      return;
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      if (depth > 64) return; // pathological nesting
      for (const child of node.toArray()) walk(child, depth + 1);
    }
  };
  walk(doc.getXmlFragment(YJS.TEXT_FRAGMENT), 0);
  return out.join("\n");
}
