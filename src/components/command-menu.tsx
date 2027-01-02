"use client";

import { Bot, CircleCheck, CirclePause, Clock, Loader, Plus } from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { AgentMark } from "@/components/deck";
import { DISPLAY, displayState, STATUS, type ClientSession } from "@/lib/client";
import { agentInfo, type SessionStatus } from "@/lib/types";

export function CommandMenu({
  now,
  open,
  onOpenChange,
  sessions,
  onSelect,
  onNew,
  onAgents,
  onFilter,
}: {
  now: number;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sessions: ClientSession[];
  onSelect: (key: string) => void;
  onNew: () => void;
  onAgents: () => void;
  onFilter: (s: SessionStatus) => void;
}) {
  const go = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };
  const icons = { running: Loader, waiting: Clock, stopped: CirclePause, completed: CircleCheck };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Search sessions and commands…" />
      <CommandList>
        <CommandEmpty>No matching sessions or commands.</CommandEmpty>
        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => go(onNew)}>
            <Plus className="size-4" />
            New task
            <CommandShortcut>⌘N</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => go(onAgents)}>
            <Bot className="size-4" />
            Persistent agents
          </CommandItem>
          {(Object.keys(STATUS) as SessionStatus[]).map((s) => {
            const Icon = icons[s];
            return (
              <CommandItem key={s} onSelect={() => go(() => onFilter(s))}>
                <Icon className="size-4" />
                Show {STATUS[s].label.toLowerCase()}
              </CommandItem>
            );
          })}
        </CommandGroup>
        <CommandGroup heading="Sessions">
          {sessions.map((s) => (
            <CommandItem key={s.key} value={`${s.title} ${s.cwd ?? ""} ${agentInfo(s.agent).label} ${s.key}`} onSelect={() => go(() => onSelect(s.key))}>
              <AgentMark agent={s.agent} />
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate font-medium">{s.title}</span>
                <span className="truncate text-xs text-muted-foreground">{agentInfo(s.agent).label}{s.cwd && " · " + s.cwd}</span>
              </span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">{DISPLAY[displayState(s, now)].label}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
