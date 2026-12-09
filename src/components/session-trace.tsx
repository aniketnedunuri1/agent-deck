"use client";

import { useEffect, useState } from "react";
import { PromptSummary } from "./prompt-summary";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { PromptNetwork } from "./prompt-network";
import { GitCommitHorizontal } from "lucide-react";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import type { ClientSession } from "@/lib/client";
import { agentInfo, type ChatItem, type GraphAgent } from "@/lib/types";

function ChildTrace({ session, id }: { session: ClientSession; id: string }) {
  const [items, setItems] = useState<ChatItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const query = new URLSearchParams({ key: session.key, child: id });
        const res = await fetch(`/api/transcript?${query}`, { signal: controller.signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) { setItems(data.items); setFailed(false); }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (session.live && !controller.signal.aborted) timer = setTimeout(load, 2500);
      }
    }
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [session.key, session.live, id]);
  return <>{failed && <p className="px-6 py-3 text-sm text-muted-foreground">Couldn’t load this agent’s trace.</p>}
    {(!failed || items) && <TraceSteps items={items} />}</>;
}

export function AgentTrace({ session, agents, items, selected, onSelect, prompt }: {
  session: ClientSession; agents: GraphAgent[]; items: ChatItem[] | null;
  prompt?: ChatItem; selected: GraphAgent; onSelect: (id: string) => void;
}) {
  const root = session.sessionId ?? session.key;
  return <section className="min-w-0 border-t">
    <header className="flex items-center gap-2 px-6 py-3">
      <GitCommitHorizontal className="size-4 text-muted-foreground" />
      {agents.length ? <Select value={selected.id} onValueChange={onSelect}>
        <SelectTrigger size="sm" aria-label="Agent to inspect"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value={root}>{agentInfo(session.agent).label} · Main agent</SelectItem>
          {agents.map(agent => <SelectItem key={agent.id} value={agent.id}>{agent.name} · {agent.id.slice(0, 8)}</SelectItem>)}</SelectContent>
      </Select> : <span className="text-sm font-medium">{selected.name}</span>}

    </header>
    {selected.id === root ? <TraceSteps prompt={prompt} items={session.hasTranscript ? items : []} /> :
      <ChildTrace key={selected.id} session={session} id={selected.id} />}
  </section>;
}

type Turn = { id: string; prompt?: ChatItem; activity: ChatItem[] };

function promptKey(item: ChatItem) {
  return item.messageId ?? `${item.ts ?? ""}-${item.text}`;
}

function groupTurns(items: ChatItem[]) {
  const turns: Turn[] = [];
  for (const item of items) {
    if (item.kind === "result") continue;
    if (item.kind === "user") {
      turns.push({ id: promptKey(item), prompt: item, activity: [] });
      continue;
    }
    if (!turns.length) turns.push({ id: "earlier", activity: [] });
    turns[turns.length - 1].activity.push(item);
  }
  return turns;
}

function TraceSteps({ items, prompt }: { items: ChatItem[] | null; prompt?: ChatItem }) {
  const turns = groupTurns(items ?? []);
  const [selected, setSelected] = useState(() => prompt && promptKey(prompt));
  const turn = turns.find(t => t.id === selected) ?? turns.at(-1);
  if (!turn) return <p className="px-6 pb-6 text-sm text-muted-foreground">{items ? "No recorded activity is available for this agent." : "Loading trace…"}</p>;
  const results = new Map(items?.filter(item => item.kind === "result" && item.callId).map(item => [item.callId, item]));
  return <>
    <div className="flex items-center gap-2 border-t px-6 py-2">
      <span className="text-xs text-muted-foreground">Prompt</span>
      <Select value={turn.id} onValueChange={setSelected}>
        <SelectTrigger aria-label="Choose chat prompt" size="sm" className="min-w-0 flex-1"><SelectValue /></SelectTrigger>
        <SelectContent className="max-w-[min(80vw,48rem)]">
          {turns.map((t, i) => <SelectItem value={t.id} key={t.id}><span className="line-clamp-1">{i + 1} · {t.prompt?.text ?? "Earlier activity"}</span></SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <Tabs defaultValue="summary" className="gap-0">
      <TabsList aria-label="Trace format" variant="line" className="mx-5">
        <TabsTrigger value="summary">Summary</TabsTrigger>
        <TabsTrigger value="map">Network</TabsTrigger>
      </TabsList>
      <TabsContent value="summary"><PromptSummary key={turn.id} activity={turn.activity} results={results} /></TabsContent>
      <TabsContent value="map"><PromptNetwork key={turn.id} prompt={turn.prompt} activity={turn.activity} results={results} /></TabsContent>
    </Tabs>
  </>;
}
