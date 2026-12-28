"use client";

import { Cloud, Laptop } from "lucide-react";
import type { Execution, Routing, Task } from "@/lib/residents";
import { cn } from "@/lib/utils";

export function HostChoice({value, change, available, compact, busy}: {
  value?: Execution; change: (where: Execution) => void; available: boolean; compact?: boolean; busy?: boolean;
}) {
  return <div className="app-no-drag flex shrink-0 items-center gap-2 text-xs">
    {!compact && <span className="text-muted-foreground">Run on</span>}
    <div role="group" aria-label="Execution location" className="flex gap-0.5 rounded-lg bg-muted/60 p-0.5">
      {(["local","cloud"] as const).map(host => {
        const Icon = host === "local" ? Laptop : Cloud;
        const title = host === "local" ? "Local" : "Cloud";
        const unavailable = host === "local" && !available;
        return <button key={host} type="button" disabled={busy || unavailable}
          title={unavailable ? "Pair this project on your Mac first" : title}
          aria-label={title} aria-pressed={host === value} onClick={() => change(host)}
          className={cn("flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground disabled:opacity-50",
            value === host && "bg-background text-foreground shadow-sm")}>
          <Icon className="size-3.5"/><span className={compact ? "hidden sm:inline" : undefined}>{title}</span>
        </button>;
      })}
    </div>
    {!compact && !available && <span className="text-muted-foreground">Pair this project on Mac</span>}
  </div>;
}

export function hostStatus(data: Routing, task: Task, provider?: string) {
  if (task.execution !== "local") return;
  if (task.device !== data.mac?.device) return "Mac access revoked";
  if (!data.mac?.online) return "Waiting for Mac";
  if (!data.mac.capabilities.some(c=>c.projectId===task.projectId && c.provider===provider))
    return "Provider unavailable on Mac";
}
