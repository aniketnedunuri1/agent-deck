import type { Link, Root, Text } from "mdast";
import { visit, SKIP } from "unist-util-visit";

const pathTokens = /(?<![^\s(])(?:(?:~?\/|\.{1,2}\/|[\w.-]+\/)[^\s<>()"'`]+|[\w.-]+\.(?:md|txt|json|tsx?|jsx?|html|css|py|pdf|png|jpe?g|svg|csv|xlsx?|docx?|pptx?)(?=\b))/g;

export function transcriptPaths() {
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.type === "link" || node.type === "linkReference") return SKIP;
      if (!parent || index === undefined) return;
      if (node.type === "inlineCode" && /^(?:(?:~?\/|\.{1,2}\/|[\w.-]+\/)[^\n]+|[\w.-]+\.[a-z0-9]{1,6})$/i.test(node.value)) {
        parent.children[index] = { type: "link", url: node.value, children: [node] };
        return index + 1;
      }
      if (node.type !== "text") return;
      const parts: (Text | Link)[] = [];
      let end = 0;
      for (const match of node.value.matchAll(pathTokens)) {
        const url = match[0].replace(/[.,!?:;]+$/, "");
        if (match.index > end) parts.push({ type: "text", value: node.value.slice(end, match.index) });
        parts.push({ type: "link", url, children: [{ type: "text", value: url }] });
        end = match.index + url.length;
      }
      if (!parts.length) return;
      if (end < node.value.length) parts.push({ type: "text", value: node.value.slice(end) });
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    });
  };
}
