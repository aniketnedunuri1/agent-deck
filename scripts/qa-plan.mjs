// Shared by the launcher and detached worker so Auto always shows the plan it will run.
export function resolveMode(mode, prompt) {
  if (mode !== "auto") return mode;
  if (/\b(auth\w*|log[ -]?in|sign[ -]?(in|up)|payment\w*|stripe|checkout|permissions?|security|migration\w*|database|full[ -]?stack|end[ -]?to[ -]?end)\b/i.test(prompt)) return "full";
  if (/\b(ui|ux|css|layout|styles?|styling|colou?rs?|buttons?|pages?|screens?|mobile|desktop|responsive|frontend|front-end|dashboard|modal|dialog|form|navigation|menu|browser|component|navbar|sidebar)\b/i.test(prompt)) return "browser";
  if (/\b(docs?|documentation|readme|typos?|comments?|spelling|copywriting|explain|review|research)\b/i.test(prompt)) return "code";
  return "testing";
}

// Mission UI changes go straight to the reviewer. Team tasks keep browser QA.
export function resolveMissionMode(mode, prompt) {
  const chosen=resolveMode(mode,prompt);
  return chosen==="browser"?"code":chosen;
}

export function previewUrl(value) {
  try {
    const u = new URL(value);
    if (["http:", "https:"].includes(u.protocol) && ["127.0.0.1","localhost","[::1]"].includes(u.hostname)
        && !u.username && !u.password) return u.href;
  } catch { /* Invalid URL */ }
  return "";
}
