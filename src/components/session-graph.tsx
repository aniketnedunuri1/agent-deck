"use client";

import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Bot, GitFork, Network, Terminal } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { AgentTrace } from "./session-trace";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { Button } from "./ui/button";
import { STATUS, type ClientSession } from "@/lib/client";
import { agentInfo, type ChatItem, type GraphAgent } from "@/lib/types";
import { cn } from "@/lib/utils";

const width = 176, height = 64, gutter = 44, row = 84;

function layout(root: GraphAgent, agents: GraphAgent[]) {
  const groups = new Map<string | null, GraphAgent[]>();
  for (const agent of agents) {
    const siblings = groups.get(agent.parent) ?? [];
    siblings.push(agent);
    groups.set(agent.parent, siblings);
  }
  const nodes: { agent: GraphAgent; x: number; y: number }[] = [];
  const edges: { id: string; path: string; active: boolean }[] = [];
  const seen = new Set<string>();
  let nextRow = 0;
  function visit(agent: GraphAgent, depth: number): number {
    seen.add(agent.id);
    const x = 24 + depth * (width + gutter);
    const children = [];
    for (const child of groups.get(agent.id) ?? []) {
      if (!seen.has(child.id)) children.push({ child, y: visit(child, depth + 1) });
    }
    const y = children.length ? children[0].y : 24 + nextRow++ * row;
    nodes.push({ agent, x, y });
    for (const { child, y: childY } of children) {
      const start = x + width, mid = start + gutter / 2;
      edges.push({ id: child.id, active: child.status === "running",
        path: `M ${start} ${y + height / 2} C ${mid} ${y + height / 2}, ${mid} ${childY + height / 2}, ${start + gutter} ${childY + height / 2}` });
    }
    return y;
  }
  visit(root, 0);
  for (const agent of agents) if (!seen.has(agent.id)) visit(agent, 0);
  return { nodes, edges, w: Math.max(...nodes.map(n => n.x)) + width + 24, h: 28 + nextRow * row };
}

type GraphProps = { compact?: boolean; shared?: boolean; session: ClientSession; items: ChatItem[] | null; prompt?: ChatItem };

export function SessionGraph({ session, items, prompt, shared, compact }: GraphProps) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size={prompt ? "xs" : "sm"} variant={prompt ? "ghost" : "outline"} title={compact ? "Agent graph" : undefined}><Network />{prompt ? "View summary" : <span className={compact ? "@max-[610px]/detail:sr-only" : undefined}>Agent graph</span>}</Button></DialogTrigger>
    {open && <GraphContent shared={shared} session={session} items={items} prompt={prompt} />}
  </Dialog>;
}

function GraphContent({ session, items, prompt, shared }: GraphProps) {
  const [claude, setClaude] = useState<GraphAgent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [view, setView] = useState("trace");
  const reduced = useReducedMotion();
  const loadClaude = !shared && session.agent === "claude" && session.hasTranscript;
  useEffect(() => {
    if (!loadClaude) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const res = await fetch(`/api/transcript?view=graph&key=${encodeURIComponent(session.key)}`, { signal: controller.signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) { setClaude(data.nodes); setFailed(false); }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (session.live && !controller.signal.aborted) timer = setTimeout(load, 2000);
      }
    }
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [loadClaude, session.key, session.live]);

  const root: GraphAgent = { id: session.sessionId ?? session.key, parent: null, name: agentInfo(session.agent).label,
    role: "Main agent", detail: session.title, status: session.status };
  const agents = loadClaude ? claude ?? [] : session.subagents ?? [];
  const { nodes, edges, w, h } = layout(root, agents);
  const focus = agents.find(agent => agent.id === selected) ?? root;
  const loading = loadClaude && !claude && !failed;
  const running = nodes.filter(n => n.agent.status === "running").length;
  return <DialogContent onEscapeKeyDown={event => event.stopPropagation()} className="max-h-[94dvh] gap-0 overflow-auto rounded-lg p-0 sm:max-w-5xl">
    <div className="border-b px-6 py-4 pr-12">
      <DialogTitle className="flex items-center gap-2"><Network className="size-4 text-muted-foreground" />Agent graph</DialogTitle>
      <DialogDescription className="mt-1 truncate">{session.title}</DialogDescription>
    </div>
    <Tabs value={view} onValueChange={setView} className="min-w-0 gap-0">
    <div className="flex flex-wrap items-center gap-3 px-6 py-3 font-mono text-xs text-muted-foreground">
      <TabsList aria-label="Graph view" className="mr-auto font-sans"><TabsTrigger value="trace">Prompt activity</TabsTrigger><TabsTrigger value="agents">Agent tree</TabsTrigger></TabsList>
      <span>{nodes.length} {nodes.length === 1 ? "agent" : "agents"}</span>
      <span className="flex items-center gap-1.5"><i className={cn("size-1.5 rounded-full", running ? "bg-chart-1" : "bg-border")} />{running} running</span>
    </div>
    <TabsContent value="trace" className="min-w-0"><AgentTrace prompt={prompt} session={session} agents={agents} items={items} selected={focus} onSelect={setSelected} /></TabsContent>
    <TabsContent value="agents">
    <div className="graph-paper max-h-[52dvh] overflow-auto border-y">
      <div className="relative mx-auto" style={{ width: w, height: Math.max(156, h) }}>
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0" width={w} height={h} fill="none">
          {edges.map(edge => <g key={edge.id}>
            <path d={edge.path} className="stroke-muted-foreground/45" strokeWidth="1.5" />
            {edge.active && !reduced && <motion.path d={edge.path} className="stroke-chart-1" strokeDasharray="3 12" animate={{ strokeDashoffset: [15, 0] }} transition={{ duration: 1, ease: "linear", repeat: Infinity }} />}
          </g>)}
        </svg>
        {nodes.map(({ agent, x, y }) => {
          const main = agent.id === root.id;
          const Icon = main ? Terminal : Bot;
          const status = agent.status === "unknown" ? { label: "Unknown", dot: "bg-muted-foreground" } : STATUS[agent.status];
          return <motion.div key={agent.id} className="absolute" style={{ left: x, top: y, width, height }}
            initial={reduced ? false : { opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.22 }}>
            <Button variant="outline" aria-pressed={focus.id === agent.id} onClick={() => setSelected(agent.id)}
              className={cn("flex h-full w-full flex-col items-start justify-center gap-1 rounded-lg bg-background px-3 shadow-none dark:bg-background", focus.id === agent.id && "border-foreground/50")}>
              <span className="flex w-full items-center gap-2"><Icon className="size-4 text-muted-foreground" /><span className="truncate">{agent.name}</span></span>
              <span className="flex items-center gap-1.5 pl-6 font-mono text-xs font-normal text-muted-foreground">
                <motion.i className={cn("size-1.5 rounded-full", status.dot)} animate={{ opacity: !reduced && agent.status === "running" ? [1, 0.35, 1] : 1 }} transition={{ duration: 1.6, repeat: !reduced && agent.status === "running" ? Infinity : 0 }} />{status.label}
              </span>
            </Button>
          </motion.div>;
        })}
      </div>
    </div>
    <div className="space-y-1 px-6 py-4" aria-live="polite">
      <p className="flex items-center gap-2 text-sm font-medium"><GitFork className="size-4 text-muted-foreground" />{focus.role ?? "Subagent"} · {focus.name}</p>
      {focus.detail && <p className="max-h-20 overflow-auto text-sm text-muted-foreground">{focus.detail}</p>}
      <p className="break-all font-mono text-xs text-muted-foreground">{focus.id}</p>
      {(failed || loading || !agents.length) && <p className="pt-2 text-xs text-muted-foreground">{failed ? "Couldn’t refresh subagent records." : loading ? "Loading subagents…" : !session.hasTranscript ? "Only process activity is available for this session." : "No subagents recorded in this session."}</p>}
    </div>
    </TabsContent></Tabs>
  </DialogContent>;
}
