import StarterKit from "@tiptap/starter-kit";
import { safeHttpUrl } from "../../../lib/safe-url";
import { AiBlock } from "./aiBlock";

/**
 * The editor vocabulary, without the live-collaboration bindings. CanvasEditor adds Collaboration to
 * this list; tests build the same schema from it, so what is tested is what ships.
 *
 * The schema is the second wall behind lib/markdown.ts: even a node the converter would never emit
 * cannot exist unless it is declared here.
 */
export function createBaseExtensions() {
  return [
    StarterKit.configure({
      // Yjs owns undo/redo; the prototype's palette styles h2/h3 only; no underline or strike.
      undoRedo: false,
      heading: { levels: [2, 3] },
      strike: false,
      underline: false,
      horizontalRule: false,
      // Links exist for AI output only: absolute http(s), never created by typing, pasting a URL or
      // autolinking. The same gate runs when a link is parsed from HTML and when one is rendered, so a
      // `javascript:` href in a pasted fragment or in another client's document renders inert.
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: false,
        isAllowedUri: (url) => safeHttpUrl(url) !== null,
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      },
    }),
    AiBlock,
  ];
}
