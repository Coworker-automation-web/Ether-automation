import { YJS } from "@ether/shared";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { useEffect, useMemo } from "react";
import type { CollabConnection } from "../../../lib/collab/types";
import type { CurrentUser, DocNode } from "../../../lib/contracts";
import { colorForUser } from "../../../lib/collab/colors";
import { toDocNode, toJsonContent } from "../../../lib/doc";
import { attributionName } from "../../ai/attribution";
import styles from "./editor.module.css";
import { createBaseExtensions } from "./extensions";
import type { EditorHandle, EditorViewState } from "./handle";
import { aiBlockTransaction } from "./insertAiBlock";

export interface CanvasEditorProps {
  readonly connection: CollabConnection;
  readonly user: CurrentUser;
  readonly editable: boolean;
  readonly onReady: (handle: EditorHandle | null) => void;
  readonly onViewState: (state: EditorViewState) => void;
}

function createHandle(editor: Editor): EditorHandle {
  return {
    getSelectionText() {
      const { from, to, empty } = editor.state.selection;
      return empty ? "" : editor.state.doc.textBetween(from, to, "\n");
    },
    getDocumentText() {
      const { doc } = editor.state;
      return doc.textBetween(0, doc.content.size, "\n\n", "\n");
    },
    insertAiBlock(insertion) {
      if (!editor.isEditable) return false;
      const tr = aiBlockTransaction(editor.state, insertion);
      if (tr === null) return false;
      // The one and only write for a generation: a single transaction, so one Yjs update.
      editor.view.dispatch(tr);
      return true;
    },
    focus() {
      editor.commands.focus("end");
    },
  };
}

/** The live editor. Default export so the workspace can load it lazily and keep TipTap out of the shell. */
export default function CanvasEditor({ connection, user, editable, onReady, onViewState }: CanvasEditorProps) {
  const extensions = useMemo(
    () => [
      ...createBaseExtensions(),
      Collaboration.configure({ document: connection.doc, field: YJS.TEXT_FRAGMENT }),
      CollaborationCaret.configure({
        provider: connection.provider,
        user: { name: attributionName(user.name), color: colorForUser(user.id) },
      }),
    ],
    [connection, user.id, user.name],
  );

  const editor = useEditor(
    {
      extensions,
      editable,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": "Document",
          spellcheck: "false",
        },
      },
    },
    [extensions],
  );

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    const handle = createHandle(editor);
    const emit = (): void => onViewState({ empty: editor.isEmpty, focused: editor.isFocused });
    editor.on("update", emit);
    editor.on("focus", emit);
    editor.on("blur", emit);
    emit();
    onReady(handle);

    // Mock transport only: lets the mock API read and replace this document the way the server room would.
    const unbind = connection.mock?.bind({
      getContent: (): DocNode => toDocNode(editor.getJSON()),
      applyContent: (doc: DocNode): void => {
        editor.commands.setContent(toJsonContent(doc), { emitUpdate: true });
      },
    });

    return () => {
      editor.off("update", emit);
      editor.off("focus", emit);
      editor.off("blur", emit);
      unbind?.();
      onReady(null);
    };
  }, [editor, connection, onReady, onViewState]);

  return (
    <div className={styles["editorArea"]}>
      {editor && <EditorContent editor={editor} />}
    </div>
  );
}
