// Shared by the composer and server. These hints cannot grant access.
// Saved text never becomes a command, status lookup or approval.
export const teamRequest = "Propose a read-only team plan. Do not start work or delegate.";

export function memoryRequest(text) {
  return /^(?:\/(?:remember|recall|correct|forget)(?:\s|$)|\/tasks$|(?:please )?remember that [^?\n]+$)/i.test(text.trim());
}

export function isContinuation(prompt) {
  return /^(?:yes[, ]+|ok(?:ay)?[, ]+|please )?(?:do (?:it|that)|go ahead|go for it|proceed|continue|keep going|carry on|implement (?:it|that|the plan)|apply (?:it|that|the patch)|fix it|yes)(?:,? please)?[.!]*$/i.test(prompt.trim());
}

export function routingContext(task, latest) {
  const fields = [task.nextActions, task.decisions, task.objective, task.progress];
  if (latest && latest.id === task.latestTurnId && latest.taskId === task.id &&
      latest.thread === task.thread && latest.status === "completed" && !latest.local) {
    // A long answer often ends with the proposed next step.
    fields.push(latest.prompt.slice(0, 4000), latest.answer.slice(0, 1500));
    if (latest.answer.length > 1500) fields.push(latest.answer.slice(-1500));
  }
  return { fields: fields.filter(Boolean), version: JSON.stringify([task.id, task.revision, task.latestTurnId]) };
}

// A saved prohibition or negative status report is not a delivery request.
// Remove only an explicit list of denied actions. Other clauses still count.
function requestsDelivery(field) {
  const remaining = field
    .replace(/\b(?:do not|don['’]t|never|without)\s+(?:git )?(?:commit|push|merge|deploy|publish)\b(?:\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+)(?:git )?(?:commit|push|merge|deploy|publish)\b)*/gi,"")
    .replace(/\bno (?:commit|push|merge|deploy) (?:was made|was performed|occurred)\b/gi,"");
  return delivery.test(remaining);
}
const delivery = /\b(?:git (?:push|commit|reset|clean)|commit|deploy|publish|push|merge|apply (?:the )?(?:patch|changes) to (?:the )?(?:main |original )?checkout|(?:create|open) (?:an? |the )?(?:pr|pull request)|send (?:an? |the )?(?:email|message))\b/i;
const fileChange = /\b(?:delete|modify|edit|overwrite|remove) (?:the )?(?:file|folder|directory|repository|repo|branch|database)\b/i;
const workspace = /\b(?:(?:read|inspect|search|review|open|scan|check) (?:the |this |my )?(?:repo(?:sitory)?|workspace|checkout|files?|folder|codebase|README(?:\.md)?)\b|(?:run )?git (?:status|diff|log)\b)/i;
const complex = /\b(?:root cause|debug|investigate|race condition|security audit|design|architecture|trade-?offs?|implement(?:ation)?|refactor(?:ing)?|migrate|migrations?|redesign|concurrency|deadlock|multi-step)\b/i;
const review = /\b(?:review|compare|analyze|analyse|plan|diagnose)\b/i;

function greeting(text, name) {
  const match = /^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?:,? ([^.!?]+))?[.!?]*$/i.exec(text);
  const addressee = match?.[1]?.toLowerCase();
  return !!match && (!addressee || addressee === "there" || addressee === name?.toLowerCase());
}

export function routePrompt({ name, provider, permissions }, prompt, reasoning = "auto", context, allowMemory = true) {
  const text = prompt.trim();
  const result = (reason, effort = "") => ({ reason, effort, local: false });
  const block = blocked => ({ ...result(blocked), blocked });
  if (/^\/status$/i.test(text) || (reasoning === "auto" &&
      /^(?:status(?: update)?|task status|what(?:['’]s| is) (?:(?:the|my|our) )?(?:current )?(?:task )?status|where did we leave off)[?.!]*$/i.test(text))) {
    return { reason: "Saved checkpoint · no model call", effort: "", local: true };
  }
  if (allowMemory && memoryRequest(text)) {
    return {reason:"Local memory and tasks · no model call",effort:"",local:true};
  }
  const action = text.replace(/^(?:(?:can|could|would) you |please )+/i, "");
  const follow = isContinuation(text);
  const fields = follow ? context?.fields ?? [] : [];
  const write = provider === "codex" && permissions?.files === "write";
  // Match an explicit command at the start of a request, or a proposed
  // action anywhere in the saved context of an ambiguous continuation.
  const requested = pattern => action.search(pattern) === 0 || fields.some(value => pattern.test(value));
  if ((action.search(delivery) === 0 && !(write && suggestPR(text) !== null)) || fields.some(requestsDelivery) || (!write && requested(fileChange))) {
    return block(write ? "Delivery and external actions require separate approval." : "Read-only agent. Ask for a plan and review any changes separately in Missions.");
  }
  if (follow && !fields.length && !/\b(?:continue|keep going|carry on)\b/i.test(text)) {
    return block("Specify the work or select a task with a saved request first.");
  }
  if (provider === "compatible") {
    if (requested(workspace)) {
      return block("Chat has no workspace access. Choose a CLI in Profile or paste the relevant text.");
    }
    return result("Profile · chat only");
  }
  if (provider !== "codex") return result("Profile · read-only CLI");
  if (reasoning === "default") return result("Task override · default effort");
  if (reasoning !== "auto") return result("Task override", reasoning);
  if (greeting(text, name)) return result("Standalone greeting", "low");
  if (fields.length) {
    return result("Task follow-up · saved context", [text, ...fields].some(value => complex.test(value)) ? "high" : "medium");
  }
  if (complex.test(text)) return result("Investigation, design or implementation", "high");
  if (review.test(text) || text.length > 2000) return result("Review or extended request", "medium");
  if (/^(?:summari[sz]e|list|extract|reformat|translate|outline)\b/i.test(action)) {
    return result("Summary or extraction", "low");
  }
  return result("Profile · default effort");
}

// A hint in a new operator message can open a review, never authorize a push.
// Zero means the operator still needs to supply an existing PR number.
export function suggestPR(prompt) {
  // Common limits on the PR workflow are compatible with updating its head.
  const text=prompt.trim().replace(/\b(?:do not|don['’]t|never|no)\s+(?:merge(?: (?:it )?into main)?|deploy(?:ment)?)(?:\s+or\s+deploy)?(?=[.!,\s]*$)/i,"");
  if (/[?]|\b(?:do not|don['’]t|never|without|avoid|no|explain|verify only|deploy|into main|to main)\b/i.test(text)
    || /(?:^|\s)[$/]ship\s+(?:main|verify)\b/i.test(text)) return null;
  const skill=/^[$/]ship$/i.test(text) || /(?:^|\s)[$/]ship\s+pr\b/i.test(text);
  if (!skill && !/\b(?:update|add|include|push|commit|publish|ship|send|append|merge\s+(?:it\s+)?(?:w\/?|with|into|to))\b[^.!?\n]{0,100}\b(?:pr|pull request)\b/i.test(text)) return null;
  const targets=[...text.matchAll(/\b(?:pr|pull request)\s*#?\s*(\d+)\b/gi)];
  if (!targets.length) return skill || /\bexisting (?:pr|pull request)\b/i.test(text) ? 0 : null;
  const number=Number(targets[0][1]);
  return targets.length===1 && Number.isSafeInteger(number) && number>0 ? number : null;
}

// Only classify a fresh text draft while its direct task is busy.
// The server still validates the destination and every requested capability.
export function conversationIntent(prompt) {
  const text=prompt.trim().replace(/^please\s+/i,"");
  if (!text || text.startsWith("/") || memoryRequest(prompt) || isContinuation(prompt)) return "follow";
  if (/^(stop|cancel|interrupt)( (this|the|current)( current)? (task|run|job))?( please)?[.!]*$/i.test(text)) return "stop";
  if (/^(actually|correction|instead|no|change that|don't|do not)\b/i.test(text) || /\binstead[.!]*$/i.test(text)) return "correction";
  const separate=/^(also|separately|in parallel|meanwhile|another task|new task)\b|(?:\btoo|\bas well|\bin parallel)[.!]*$/i.test(text);
  const reference=/\b(it|that|this|those|these|them|same|above|there)\b/i.test(text);
  if (separate) {
    const action=text.replace(/^(?:also|separately|in parallel|meanwhile|another task|new task)[:,]?\s*/i,"");
    return !reference && !/[?\n]/.test(text) &&
      /^(?:please )?(fix|review|check|test|update|add|build|debug|investigate|write|create|implement|audit|analyze|compare|refactor|research|summarize|draft|run)\s+\S/i.test(action) ? "job" : "ask";
  }
  if (/^(what|when|where|who|why|which|how|is|are|does|did|do|can|could|would)\b/i.test(text) && text.includes("?")) {
    if (reference || !/^[^?\n]+\?$/.test(text) || /^(can|could|would) you\b|\b(fix|edit|update|change|delete|remove|install|run|create|write|add|implement)\b/i.test(text)) return "ask";
    return "question";
  }
  return "follow";
}
