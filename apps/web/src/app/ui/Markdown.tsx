import type { ReactNode } from "react";
import type { DocMark, DocNode } from "../lib/contracts";
import { markdownToDoc, sanitizeModelText } from "../lib/markdown";
import { safeHttpUrl } from "../lib/safe-url";

/**
 * Renders model Markdown as React elements through the same allowlist the editor uses (markdownToDoc).
 * No HTML is parsed or injected: every node becomes a known element, links only keep absolute http(s) targets.
 */

function wrap(node: DocNode, key: number): ReactNode {
  let out: ReactNode = node.text ?? "";
  for (const mark of node.marks ?? ([] as DocMark[])) {
    if (mark.type === "bold") out = <strong>{out}</strong>;
    else if (mark.type === "italic") out = <em>{out}</em>;
    else if (mark.type === "code") out = <code>{out}</code>;
    else if (mark.type === "link") {
      const href = safeHttpUrl(typeof mark.attrs?.["href"] === "string" ? (mark.attrs["href"] as string) : null);
      if (href) out = <a href={href} target="_blank" rel="noopener noreferrer nofollow">{out}</a>;
    }
  }
  return <span key={key} style={{ display: "contents" }}>{out}</span>;
}

function inline(nodes: readonly DocNode[] | undefined): ReactNode {
  return (nodes ?? []).map((n, i) => (n.type === "text" ? wrap(n, i) : block(n, i)));
}

function block(node: DocNode, key: number): ReactNode {
  switch (node.type) {
    case "paragraph":
      return <p key={key}>{inline(node.content)}</p>;
    case "heading":
      return node.attrs?.["level"] === 3 ? <h3 key={key}>{inline(node.content)}</h3> : <h2 key={key}>{inline(node.content)}</h2>;
    case "bulletList":
      return <ul key={key}>{(node.content ?? []).map(block)}</ul>;
    case "orderedList":
      return <ol key={key}>{(node.content ?? []).map(block)}</ol>;
    case "listItem":
      return <li key={key}>{(node.content ?? []).map((c, i) => (c.type === "paragraph" ? <span key={i}>{inline(c.content)}</span> : block(c, i)))}</li>;
    case "blockquote":
      return <blockquote key={key}>{(node.content ?? []).map(block)}</blockquote>;
    case "codeBlock":
      return (
        <pre key={key}>
          <code>{(node.content ?? []).map((c) => c.text ?? "").join("")}</code>
        </pre>
      );
    default:
      return <p key={key}>{inline(node.content)}</p>;
  }
}

export function Markdown({ text }: { text: string }) {
  const nodes = markdownToDoc(sanitizeModelText(text));
  return <>{nodes.map(block)}</>;
}
