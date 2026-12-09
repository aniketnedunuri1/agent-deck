"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { forceSimulation, forceLink, forceManyBody, forceCollide, forceX, forceY, type SimulationLinkDatum } from "d3-force";
import { motion, useReducedMotion } from "motion/react";
import { ChevronLeft, ChevronRight, Play, Pause, Maximize, Minus, Plus, MousePointer2, Settings2 } from "lucide-react";
import { Button } from "./ui/button";
import type { ChatItem } from "@/lib/types";

type Node = {
  id: string; label: string; x: number; y: number; r: number;
  parent?: string; item?: ChatItem; step?: number; count?: number;
};
const short = (s: string, length: number) => s.length > length ? s.slice(0, length - 1) + "…" : s;
const tau = 2 * Math.PI;

export function stepTitle(item: ChatItem) {
  if (item.kind !== "tool") return item.finalReply ? "Replied to you" : "Sent a message";
  const tool = item.name?.split("__").at(-1) ?? "tool";
  const command = item.text.match(/\bcmd\s*:\s*"([^"\n]+)/)?.[1] ??
    (["Bash", "exec_command", "shell"].includes(tool) ? item.text.trim() : "");
  if (command) return "Ran " + short(command.split("\n")[0], 80);
  if (tool === "exec") {
    const nested = item.text.match(/\btools\.(\w+)\s*\(/)?.[1];
    if (nested) return "Called " + nested;
  }
  return "Called " + tool;
}

function network(prompt: ChatItem | undefined, activity: ChatItem[], results: Map<string | undefined, ChatItem>) {
  const root: Node = { id: "root", label: prompt ? "Your prompt" : "Earlier activity", x: 0, y: 0, r: 14, item: prompt };
  const groups = new Map<string, { item: ChatItem; step: number }[]>();
  activity.forEach((item, index) => {
    const label = item.kind === "tool" ? item.name?.split("__").at(-1) || "Tool" : item.finalReply ? "Reply" : "Agent messages";
    const group = groups.get(label) ?? [];
    group.push({ item, step: index + 1 });
    groups.set(label, group);
  });
  const nodes: Node[] = [root];
  for (const [name, members] of groups) {
    const direction = tau * nodes.length * 0.381966;
    const x = Math.cos(direction) * 120, y = Math.sin(direction) * 95;
    const hub = { id: "group-" + name, label: name, x, y, r: 7 + Math.min(7, Math.sqrt(members.length)), parent: root.id, count: members.length };
    nodes.push(hub);
    members.forEach(({ item, step }, index) => {
      const a = direction + index * 2.39996;
      const length = 32 + 17 * Math.sqrt(index);
      const nx = x + Math.cos(a) * length, ny = y + Math.sin(a) * length;
      const id = "step-" + step;
      const preview = item.text.trim().replace(/\s+/g, " ");
      const label = item.kind === "tool" && item.name === "exec" ? preview.match(/\bcmd:\s*"([^"]+)/)?.[1] ?? name : preview || name;
      nodes.push({ id, label, x: nx, y: ny, r: 5, parent: hub.id, item, step });
      const result = item.callId && results.get(item.callId);
      if (result) nodes.push({ id: "result-" + step, label: "Result", parent: id, x: nx + Math.cos(a + 0.4) * 20,
        y: ny + Math.sin(a + 0.4) * 20, r: 3.2, item: result, step });
    });
  }
  return nodes;
}

function settleLayout(topology: string, spacing: number) {
  const structure: [string, string | null, number, number][] = JSON.parse(topology);
  const nodes = structure.map(([id, parent, x, y]) => ({ id, parent, x, y, r: 4 }));
  type LayoutNode = (typeof nodes)[number];
  type LayoutLink = SimulationLinkDatum<LayoutNode> & { length: number };
  const degrees = new Map<string, number>();
  const links = nodes.flatMap(n => {
    if (!n.parent) return [];
    degrees.set(n.parent, (degrees.get(n.parent) ?? 0) + 1);
    degrees.set(n.id, (degrees.get(n.id) ?? 0) + 1);
    const length = n.id.startsWith("result-") ? 24 : n.parent === "root" ? 95 : 45;
    return [{ source: n.parent, target: n.id, length }];
  });
  for (const n of nodes) n.r = Math.min(16, 2.5 + 2 * Math.sqrt(degrees.get(n.id) ?? 0)) + (n.id === "root" ? 4 : 0);
  const simulation = forceSimulation(nodes).stop()
    .force("links", forceLink<LayoutNode, LayoutLink>(links)
      .id(n => n.id).distance(link => link.length).strength(0.7))
    .force("repel", forceManyBody().strength(-65 * spacing))
    .force("collide", forceCollide<(typeof nodes)[number]>(n => n.r + 5))
    .force("x", forceX(0).strength(0.018))
    .force("y", forceY(0).strength(0.035));
  simulation.tick(100);
  // Align the longest spread with the wide desktop canvas.
  const meanX = nodes.reduce((sum, n) => sum + n.x, 0) / nodes.length;
  const meanY = nodes.reduce((sum, n) => sum + n.y, 0) / nodes.length;
  let covariance = 0, varianceDifference = 0;
  for (const n of nodes) {
    const dx = n.x - meanX, dy = n.y - meanY;
    covariance += 2 * dx * dy;
    varianceDifference += dx * dx - dy * dy;
  }
  const rotation = -Math.atan2(covariance, varianceDifference) / 2;
  for (const n of nodes) {
    const x = n.x, y = n.y;
    n.x = 1.35 * (x * Math.cos(rotation) - y * Math.sin(rotation));
    n.y = x * Math.sin(rotation) + y * Math.cos(rotation);
  }
  const byId = new Map(nodes.map(n => [n.id, n]));
  const left = Math.min(-120, ...nodes.map(n => n.x)) - 65, right = Math.max(120, ...nodes.map(n => n.x)) + 65;
  const top = Math.min(-68, ...nodes.map(n => n.y)) - 35, bottom = Math.max(68, ...nodes.map(n => n.y)) + 35;
  return { nodes, byId, left, top, width: right - left, height: bottom - top };
}

function useForceLayout(topology: string, spacing: number) {
  return useMemo(() => settleLayout(topology, spacing), [topology, spacing]);
}

export function PromptNetwork({ prompt, activity, results }: {
  prompt?: ChatItem; activity: ChatItem[]; results: Map<string | undefined, ChatItem>;
}) {
  const [spacing, setSpacing] = useState(1);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const content = network(prompt, activity, results);
  // Transcript polling can replace message objects without changing the graph.
  const topology = JSON.stringify(content.map(n => [n.id, n.parent ?? null, n.x, n.y]));
  const layout = useForceLayout(topology, spacing);
  const nodes = content.map(n => {
    const position = layout.byId.get(n.id)!;
    return { ...n, x: position.x, y: position.y, r: position.r };
  });
  const graph = { ...layout, nodes, byId: new Map(nodes.map(n => [n.id, n])) };
  const [selected, setSelected] = useState("root");
  const [playing, setPlaying] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const [hover, setHover] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; startX: number; startY: number; scale: number } | null>(null);
  const reduced = useReducedMotion();
  const focus = graph.byId.get(selected) ?? graph.nodes[0];
  const highlight = playing ? focus : graph.byId.get(hover ?? selected) ?? focus;
  const related = new Set([highlight.id, highlight.parent]);
  for (const n of graph.nodes) if (n.parent === highlight.id) related.add(n.id);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 900, height: 400 });
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const cw = graph.width / zoom, ch = graph.height / zoom;
  const scale = Math.min(size.width / cw, size.height / ch) || 1;
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    function wheel(e: WheelEvent) {
      const matrix = svg?.getScreenCTM();
      if (!matrix) return;
      e.preventDefault();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.height : 1);
      const next = Math.min(5, Math.max(0.5, zoom * Math.exp(-delta * 0.002)));
      const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
      const cx = graph.left + graph.width / 2, cy = graph.top + graph.height / 2;
      setPan({ x: pan.x + (point.x - cx - pan.x) * (1 - zoom / next), y: pan.y + (point.y - cy - pan.y) * (1 - zoom / next) });
      setZoom(next);
    }
    svg.addEventListener("wheel", wheel, { passive: false });
    return () => svg.removeEventListener("wheel", wheel);
  }, [zoom, pan, graph.left, graph.top, graph.width, graph.height, size.height]);
  const labels: { x: number; y: number; w: number }[] = [];
  const visibleLabels = new Map<string, string>();
  // Reserve room for hubs first. More individual labels appear as the user zooms in.
  for (const n of [highlight, ...graph.nodes.filter(n => n.id === "root" || n.count), ...graph.nodes.filter(n => n.step && n.item?.kind !== "result")]) {
    if (visibleLabels.has(n.id)) continue;
    if (n.step && zoom < 1.15 && !related.has(n.id) && graph.nodes.length > 14) continue;
    const label = short(n.label, n.count || n.id === "root" ? 22 : 15);
    const w = label.length * 6.2 / scale, y = n.y + n.r + 12 / scale;
    if (labels.some(l => Math.abs(l.y - y) < 14 / scale && Math.abs(l.x - n.x) < (l.w + w) / 2 + 3)) continue;
    labels.push({ x: n.x, y, w }); visibleLabels.set(n.id, label);
  }
  const currentStep = focus.step ?? 0;
  function inspect(id: string) {
    setPlaying(false);
    setSelected(id);
  }
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      const next = currentStep + 1;
      if (next <= activity.length) setSelected("step-" + next);
      if (next >= activity.length) setPlaying(false);
    }, 1800);
    return () => clearTimeout(timer);
  }, [playing, currentStep, activity.length]);
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[currentStep - 1] as HTMLElement | undefined;
    if (!list || !row) return;
    const offset = row.offsetTop;
    if (offset < list.scrollTop || offset + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTo({ top: offset - list.clientHeight / 2 + row.offsetHeight / 2, behavior: reduced ? "instant" : "smooth" });
  }, [currentStep, reduced]);

  return <section className="border-t">
    <div className="grid sm:grid-cols-[minmax(180px,31%)_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col border-b bg-sidebar sm:border-r sm:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <h3 className="text-sm font-medium">Execution steps</h3>
          <Button size="xs" variant={playing ? "secondary" : "outline"} disabled={!activity.length}
            onClick={() => {
              if (!playing && currentStep >= activity.length) setSelected("root");
              setHover(undefined);
              setPlaying(!playing);
            }}>{playing ? <Pause /> : <Play />}{playing ? "Pause" : currentStep >= activity.length && activity.length ? "Replay" : "Play"}</Button>
        </div>
        <ol ref={listRef} aria-label="Execution steps" className="relative max-h-32 min-h-0 flex-1 overflow-auto p-1 sm:max-h-[calc(clamp(230px,44dvh,490px)-42px)]">
          {activity.map((item, i) => <li key={item.callId ?? i}>
            <Button variant="ghost" aria-current={currentStep === i + 1 ? "step" : undefined}
              onClick={() => inspect("step-" + (i + 1))}
              className="h-auto w-full justify-start gap-2 rounded-md px-2 py-2 text-left aria-[current=step]:bg-accent">
              <span className="w-5 shrink-0 text-right font-mono text-xs text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 truncate text-xs">{stepTitle(item)}</span>
            </Button>
          </li>)}
        </ol>
        {!activity.length && <p className="p-3 text-xs text-muted-foreground">No steps recorded yet.</p>}
      </aside>
    <div className="relative overflow-hidden bg-background">
      <div className="absolute top-2 right-2 z-20">
        <Button variant="outline" size="icon-sm" aria-label="Graph settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(o => !o)}><Settings2 /></Button>
        {settingsOpen && <div className="absolute top-9 right-0 w-48 rounded-md border bg-popover p-3 shadow-sm">
          <label className="grid gap-2 text-xs">Node repulsion
            <input type="range" min="0.4" max="2.4" step="0.2" value={spacing} onChange={e => setSpacing(Number(e.target.value))} />
          </label>
          <Button className="mt-2" variant="ghost" size="xs" onClick={() => setSpacing(1)}>Reset spacing</Button>
        </div>}
      </div>
      <svg tabIndex={0} onKeyDown={e => {
        const shift = (e.shiftKey ? 100 : 30) / scale;
        switch (e.key) {
          case "+": case "=": setZoom(z => Math.min(5, z * 1.4)); break;
          case "-": setZoom(z => Math.max(0.5, z / 1.4)); break;
          case "ArrowLeft": setPan(p => ({ ...p, x: p.x - shift })); break;
          case "ArrowRight": setPan(p => ({ ...p, x: p.x + shift })); break;
          case "ArrowUp": setPan(p => ({ ...p, y: p.y - shift })); break;
          case "ArrowDown": setPan(p => ({ ...p, y: p.y + shift })); break;
          default: return;
        }
        e.preventDefault();
      }} ref={svgRef} aria-label="Prompt activity network" className="block h-[clamp(230px,44dvh,490px)] w-full touch-none select-none cursor-grab active:cursor-grabbing"
        viewBox={`${graph.left + (graph.width - cw) / 2 + pan.x} ${graph.top + (graph.height - ch) / 2 + pan.y} ${cw} ${ch}`}
        onPointerDown={e => {
          if ((e.target as Element).closest("[role=button]")) return;
          const scale = e.currentTarget.getScreenCTM()?.a ?? 1;
          drag.current = { x: e.clientX, y: e.clientY, startX: pan.x, startY: pan.y, scale };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => { const d = drag.current; if (d) setPan({ x: d.startX - (e.clientX - d.x) / d.scale, y: d.startY - (e.clientY - d.y) / d.scale }); }}
        onLostPointerCapture={() => { drag.current = null; }}>
        {graph.nodes.map(n => {
          const p = n.parent && graph.byId.get(n.parent);
          if (!p) return null;
          const active = related.has(n.id) && related.has(p.id);
          return <motion.line key={n.id} x1={p.x} y1={p.y} x2={n.x} y2={n.y} stroke={active ? "var(--foreground)" : "var(--muted-foreground)"} strokeOpacity={active ? 0.9 : hover ? 0.13 : 0.4}
            strokeWidth={active ? 1.65 : 1} vectorEffect="non-scaling-stroke" initial={reduced ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45 }} />;
        })}
        {graph.nodes.map(n => {
          const label = visibleLabels.get(n.id);
          return <g key={n.id} transform={`translate(${n.x} ${n.y})`} role="button" tabIndex={0} opacity={hover && !playing && !related.has(n.id) ? 0.23 : currentStep && n.step && n.step > currentStep ? 0.35 : 1}
            aria-label={`${n.step ? "Step " + n.step + " · " : ""}${short(n.label, 100)}`} aria-pressed={n.id === selected}
            className="group cursor-pointer outline-none" onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(undefined)}
            onFocus={() => setHover(n.id)} onBlur={() => setHover(undefined)} onClick={() => inspect(n.id)}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inspect(n.id); } }}>
            <title>{short(n.label, 180)}</title>
            <circle r={Math.max(n.r + 4, 9)} fill="transparent" />
            <circle r={n.r + 3} fill="none" stroke="var(--foreground)" strokeOpacity={n.id === highlight.id ? 0.7 : 0} className="group-focus-visible:stroke-foreground group-focus-visible:opacity-100" />
            <circle r={n.r} fill={n.id === highlight.id || n.count ? "var(--foreground)" : "var(--muted-foreground)"} stroke="var(--background)" strokeWidth="1.3" />
            {label && <text y={n.r + 12 / scale} fontSize={(n.count || n.id === "root" ? 13 : 10) / scale} textAnchor="middle" fill={n.count || n.id === highlight.id ? "var(--foreground)" : "var(--muted-foreground)"}
              stroke="var(--background)" strokeWidth={3 / scale} paintOrder="stroke" strokeLinejoin="round">{label}</text>}
          </g>;
        })}
      </svg>
      <div className="absolute right-3 bottom-3 flex rounded-md border bg-background">
        <Button variant="ghost" size="icon-sm" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(z => Math.max(0.5, z / 1.4))}><Minus /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Fit graph" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}><Maximize /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Zoom in" disabled={zoom >= 5} onClick={() => setZoom(z => Math.min(5, z * 1.4))}><Plus /></Button>
      </div>
    </div>
    </div>
    <div className="border-t px-5 py-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="min-w-0 truncate">{focus.step && focus.item ? focus.item.kind === "result" ? "Tool result" : stepTitle(focus.item) : focus.label}</span>
        {focus.count && <span className="font-mono text-xs text-muted-foreground">{focus.count}</span>}
        <div className="ml-auto flex items-center gap-1 font-mono text-xs font-normal text-muted-foreground">
          {currentStep ? `Step ${currentStep} of ${activity.length}` : `${activity.length} steps`}
          <Button variant="ghost" size="icon-xs" aria-label="Previous step" disabled={!currentStep} onClick={() => inspect(currentStep > 1 ? "step-" + (currentStep - 1) : "root")}><ChevronLeft /></Button>
          <Button variant="ghost" size="icon-xs" aria-label="Next step" disabled={currentStep >= activity.length} onClick={() => inspect("step-" + (currentStep + 1))}><ChevronRight /></Button>
        </div>
      </div>
      <div className="mt-1 max-h-[15dvh] overflow-auto">
        {focus.item ? <p className={`whitespace-pre-wrap break-words text-xs text-muted-foreground ${focus.item.kind === "tool" || focus.item.kind === "result" ? "font-mono" : ""}`}>{focus.item.text || "Empty result"}</p> :
          focus.count ? <div className="flex flex-wrap gap-1">{graph.nodes.filter(n => n.parent === focus.id).map(n =>
            <Button key={n.id} variant="outline" size="xs" onClick={() => inspect(n.id)}>Step {n.step}</Button>)}</div> :
          <p className="text-xs text-muted-foreground">The prompt is outside the available transcript.</p>}
        {focus.item?.kind === "tool" && <Button variant="ghost" size="xs" disabled={!graph.byId.has("result-" + focus.step)}
          onClick={() => inspect("result-" + focus.step)}><MousePointer2 />{graph.byId.has("result-" + focus.step) ? "Inspect result" : "No recorded result"}</Button>}
      </div>
    </div>
  </section>;
}
