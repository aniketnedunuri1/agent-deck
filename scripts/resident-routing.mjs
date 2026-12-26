// Shared by the composer and the server. Only the server's decision is persisted.
// These hints avoid wasted calls. The provider adapters enforce permissions.
export function routePrompt({ provider, permissions }, prompt, reasoning = "auto") {
  const text = prompt.trim();
  const result = (reason, effort = "") => ({ reason, effort, local: false });
  if (/^\/status$/i.test(text) || (reasoning === "auto" &&
      /^(?:status|task status|what(?:'s| is) (?:the )?(?:task )?status|where did we leave off)\??$/i.test(text))) {
    return { reason: "Saved checkpoint · no model call", effort: "", local: true };
  }
  const action = text.replace(/^(?:(?:can|could|would) you |please )+/i, "");
  const write = provider === "codex" && permissions?.files === "write";
  if (/^(?:git (?:push|commit|reset|clean)|deploy\b|publish\b|push to\b|send (?:an? |the )?(?:email|message))/i.test(action) ||
      (!write && /^(?:delete|modify|edit|overwrite|remove) (?:the )?(?:file|folder|directory|repository|repo|branch|database)\b/i.test(action))) {
    const blocked = write ? "Delivery and external actions require separate approval." : "Read-only agent. Ask for a plan and review any changes separately in Missions.";
    return { ...result(blocked), blocked };
  }
  if (provider === "compatible") {
    if (/^(?:(?:read|inspect|search|review|open|scan|check) (?:the |this |my )?(?:repo(?:sitory)?|workspace|checkout|files?|folder|codebase|README(?:\.md)?)\b|(?:run )?git (?:status|diff|log)\b)/i.test(action)) {
      const blocked = "Chat has no workspace access. Choose a CLI in Profile or paste the relevant text.";
      return { ...result(blocked), blocked };
    }
    return result("Profile · chat only");
  }
  if (provider !== "codex") return result("Profile · read-only CLI");
  if (reasoning === "default") return result("Task override · default effort");
  if (reasoning !== "auto") return result("Task override", reasoning);
  if (/\b(?:root cause|debug|investigate|race condition|security audit|architecture|trade-?offs?)\b/i.test(text)) {
    return result("Investigation or design", "high");
  }
  if (/\b(?:review|compare|analyze|analyse|plan|diagnose)\b/i.test(text) || text.length > 2000) {
    return result("Review or extended request", "medium");
  }
  if (/^(?:summari[sz]e|list|extract|reformat|translate|outline)\b/i.test(action)) {
    return result("Summary or extraction", "low");
  }
  return result("Profile · default effort");
}
