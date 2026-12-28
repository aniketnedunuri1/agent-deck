import { deckFetch } from "@/lib/client";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "./ui/button";

type Props = {
  draft: string;
  changeDraft: (value: string) => void;
  thread: string;
  project: string;
  taskId: string;
  focus: () => void;
};

export function SkillPicker({ thread, project, taskId, ...props }: Props) {
  const token = props.draft.match(/(?:^|\s)([$/][\w.:-]*)$/)?.[1];
  if (!token || token.toLowerCase() === "/status") return null;
  const params = new URLSearchParams({ view: "skills", thread, project, taskId });
  return <Suggestions key={params.toString()} url={"/api/residents?" + params} token={token} {...props} />;
}

function Suggestions({ url, token, draft, changeDraft, focus }: Pick<Props, "draft" | "changeDraft" | "focus"> & {
  url: string; token: string;
}) {
  const [skills, setSkills] = useState<string[]>([]);
  const [dismissed, dismiss] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    deckFetch(url, { signal: controller.signal, cache: "no-store", headers: { "x-agent-deck": "1" } })
      .then(response => response.ok ? response.json() : [])
      .then(names => {
        if (!controller.signal.aborted && Array.isArray(names)) {
          setSkills(names.filter(name => typeof name === "string" && /^[\w.:-]+$/.test(name)));
        }
      })
      .catch(() => { /* Suggestions are optional. Keep the draft available. */ });
    return () => controller.abort();
  }, [url]);

  const prefix = draft.slice(0, -token.length);
  const query = token.slice(1).toLowerCase();
  const matches = skills.filter(name => name.toLowerCase().startsWith(query) && prefix.length + name.length + 2 <= 16000);
  const visible = !dismissed && matches.length > 0;
  useEffect(() => {
    const form = panel.current?.closest("form");
    if (!visible || !form) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) {
        event.stopPropagation();
        dismiss(true);
        focus();
      }
    }
    form.addEventListener("keydown", escape);
    return () => form.removeEventListener("keydown", escape);
  }, [visible, focus]);

  if (!visible) return null;
  return <div ref={panel} role="group" aria-label="Personal skills" className="flex items-start gap-1 border-b p-1.5">
    <div key={query} className="flex max-h-24 min-w-0 flex-1 flex-wrap gap-1 overflow-y-auto">
      {matches.map(name => <Button key={name} type="button" size="sm" variant="secondary"
        title={"$" + name} className="max-w-full font-mono text-xs"
        onClick={() => { changeDraft(prefix + "$" + name + " "); focus(); }}>
        <span className="truncate">${name}</span>
      </Button>)}
    </div>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="Dismiss skill suggestions"
      onClick={() => { dismiss(true); focus(); }}><X /></Button>
  </div>;
}
