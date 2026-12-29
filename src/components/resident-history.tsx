import { useState } from "react";
import { Archive, ArchiveRestore, Check, CircleAlert, CircleDashed, Clock3, Ellipsis, Folder, History, Pause, Pencil, Pin, Search } from "lucide-react";
import { toast } from "sonner";
import type { Action, Save, SessionSummary } from "@/lib/residents";
import { cn } from "@/lib/utils";
import { Pulse } from "./resident-console";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type Row = SessionSummary & {projectLabel?:string};
type Change = Extract<Action, { action: "organizeTask" }>["change"];
type Links = { rows: Row[]; selected?: string; open: (row: Row) => void };

export function working(row: Row) {
  return row.status === "running" || row.status === "approval" || row.status === "queued";
}

const labels = {
  running: "Running", approval: "Needs approval", queued: "Queued", completed: "Done",
  stopped: "Stopped", idle: "Idle", failed: "Failed", blocked: "Needs attention", paused: "Paused",
};

function state(row: Row) {
  return row.control === "expired" && !working(row) ? "paused" : row.status;
}

function folder(row: Row) {
  if (row.projectLabel) return row.projectLabel;
  return row.project.endsWith("/" + row.thread) ? "Personal" : row.project.split("/").pop() || "/";
}

function StatusIcon({ row }: { row: Row }) {
  switch (state(row)) {
    case "running": return <Pulse />;
    case "approval": case "blocked": case "failed": return <CircleAlert className="size-3.5 text-amber-500" />;
    case "completed": return <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />;
    case "paused": return <Pause className="size-3 text-muted-foreground" />;
    case "queued": return <Clock3 className="size-3.5" />;
    default: return <CircleDashed className="size-3 text-muted-foreground" />;
  }
}

export function TaskLinks({ rows, selected, open, expanded, history }: Links & {
  expanded: boolean; history: () => void;
}) {
  if (!rows.length) return null;
  const live = rows.filter(working);
  if (!expanded && !live.length) return null;
  const rest = rows.filter(r => !working(r) && !r.archived);
  const recent = rest.find(r => state(r) === "completed" && !r.pinned);
  const visible = expanded ? [...live, ...rest.filter(r => r.pinned || r.taskId === selected || r === recent)] : live;
  return <nav aria-label={rows[0].owner + " tasks"} className="mb-2 ml-5 mt-1 space-y-0.5 border-l pl-2">
    {visible.map(row => <button key={row.taskId} type="button" onClick={() => open(row)}
      aria-current={row.taskId === selected ? "page" : undefined} title={row.project + " · " + row.title}
      className="grid w-full min-w-0 cursor-pointer grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-0.5 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent/60 aria-[current=page]:bg-sidebar-accent">
      <StatusIcon row={row} />
      <span className="truncate text-[13px] font-medium">{row.title}</span>
      {!!row.pinned && <Pin aria-label="Pinned" className="size-3 text-muted-foreground" />}
      <span className="col-span-2 col-start-2 flex gap-1 text-[11px] text-muted-foreground">
        <span className="truncate">{folder(row)}</span>
        <span className={cn("shrink-0", row.status === "running" && "text-sky-700 dark:text-sky-400")}>· {labels[state(row)]}</span>
      </span>
    </button>)}
    {expanded && <Button variant="ghost" size="sm" className="w-full justify-start text-xs text-muted-foreground"
      onClick={history}><History />View history</Button>}
  </nav>;
}

const filters = {
  current: "Unarchived", active: "Active", attention: "Needs attention", done: "Done", pinned: "Pinned", archived: "Archived",
};
function matches(row: Row, filter: string) {
  if (row.archived) return filter === "archived";
  switch (filter) {
    case "active": return working(row);
    case "attention": return ["failed", "paused", "approval", "blocked"].includes(state(row));
    case "done": return state(row) === "completed";
    case "pinned": return !!row.pinned;
    default: return filter === "current";
  }
}

const pageSize = 30;
export function TaskHistory({ rows, selected, open, owner, project, close, save, busy }: Links & {
  owner: string; project?: string; close: () => void; save: Save; busy: boolean;
}) {
  const [query, search] = useState("");
  const [scope, choose] = useState(project ?? "");
  const [filter, setFilter] = useState("current");
  const [limit, show] = useState(pageSize);
  const [editing, edit] = useState<Row>();
  const projects = new Map(rows.map(row => [row.project, folder(row)]));
  const names = [...projects.values()];
  for (const [path, name] of projects) {
    if (names.indexOf(name) !== names.lastIndexOf(name)) projects.set(path, path);
  }
  const term = query.trim().toLowerCase();
  const results = rows.filter(row => (!scope || row.project === scope) && matches(row, filter)
    && (!term || [row.title, projects.get(row.project)].some(text => text?.toLowerCase().includes(term))));
  // A project picker always offers its default conversation first.
  if (scope) results.sort((a, b) => b.general - a.general);
  const groups = new Map<string, Row[]>();
  for (const row of results.slice(0, limit)) {
    if (!groups.has(row.project)) groups.set(row.project, []);
    groups.get(row.project)!.push(row);
  }

  async function change(row: Row, action: Change, title?: string) {
    const ok = await save({ action: "organizeTask", id: row.taskId, thread: row.thread, project: row.project,
      change: action, ...(title !== undefined && { title, expectedTitle: row.title }) });
    if (!ok) return;
    if (action === "rename") {
      edit(undefined);
      if (query) search(title ?? "");
    }
    if (action === "archive") toast.success("Task moved to Archived. Chat and files kept.");
    if (action === "restore") toast.success("Task restored");
  }

  return <Dialog open onOpenChange={value => { if (!value && !busy) close(); }}>
    <DialogContent className="flex max-h-[90dvh] flex-col gap-3 overflow-y-auto sm:max-w-xl">
      <DialogHeader className="pr-7 text-left">
        <DialogTitle className="truncate">{owner} · Task history</DialogTitle>
        <DialogDescription>Use General for project questions. Start a new task for work that needs its own chat and checkpoint.</DialogDescription>
      </DialogHeader>
      <div className="relative">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" className="pl-9" aria-label="Search tasks" placeholder="Search tasks or projects"
          value={query} onChange={e => { search(e.target.value); show(pageSize); }} />
      </div>
      <div className="flex items-center gap-2 text-xs">
        <select aria-label="Filter by project" className="h-8 min-w-0 flex-1 truncate rounded-lg border bg-popover px-2"
          value={scope} onChange={e => { choose(e.target.value); show(pageSize); }}>
          <option value="">All projects</option>
          {[...projects].map(([path, name]) => <option key={path} value={path}>{name}</option>)}
        </select>
        <select aria-label="Filter tasks" className="h-8 min-w-0 max-w-[48%] rounded-lg border bg-popover px-2"
          value={filter} onChange={e => { setFilter(e.target.value); show(pageSize); }}>
          {Object.entries(filters).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </div>
      <div key={JSON.stringify([scope, filter, query])} className="h-[50dvh] min-h-24 overflow-y-auto overscroll-contain border-t">
        {Array.from(groups, ([path, items]) => <section key={path} aria-label={path}>
          <h3 className="sticky top-0 z-10 flex items-center gap-2 bg-popover px-1 py-2 text-xs font-medium text-muted-foreground" title={path}>
            <Folder className="size-3.5 shrink-0" /><span className="truncate">{projects.get(path)}</span>
          </h3>
          {items.map(row => <div key={row.taskId} className={cn("flex items-center rounded-lg px-1 hover:bg-muted/60 focus-within:bg-muted/60",
            row.taskId === selected && "bg-muted")}>
            <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-1 py-2 text-left"
              aria-current={row.taskId === selected ? "page" : undefined} onClick={() => open(row)}>
              <span className="grid size-4 shrink-0 place-items-center"><StatusIcon row={row} /></span>
              <span className="min-w-0">
                <span className="block font-medium wrap-anywhere">{row.title}</span>
                <span className="block text-xs text-muted-foreground">{labels[state(row)]}
                  {!!row.updatedAt && " · " + new Date(row.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                </span>
              </span>
            </button>
            {row.archived ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => change(row, "restore")}>
              <ArchiveRestore />Restore</Button> : <>
              <Button variant="ghost" size="icon" disabled={busy} aria-label={(row.pinned ? "Unpin " : "Pin ") + row.title}
                title={row.pinned ? "Unpin" : "Pin to sidebar"} onClick={() => change(row, row.pinned ? "unpin" : "pin")}>
                {row.pinned ? <Pin className="fill-current" /> : <Pin className="text-muted-foreground" />}
              </Button>
              {row.general ? <span className="w-9" /> : <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" disabled={busy} aria-label={"Manage " + row.title}><Ellipsis /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={working(row) || row.status === "paused"} onSelect={() => edit(row)}><Pencil />Rename</DropdownMenuItem>
                  <DropdownMenuItem disabled={working(row) || row.status === "paused"} onSelect={() => change(row, "archive")}><Archive />Archive</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>}
            </>}
          </div>)}
        </section>)}
        {!results.length && <p className="py-10 text-center text-sm text-muted-foreground">No matching tasks</p>}
        {limit < results.length && <Button variant="outline" className="my-2 w-full" onClick={() => show(limit + pageSize)}>
          Show more · {limit} of {results.length}</Button>}
      </div>
      {editing && <Dialog open onOpenChange={value => { if (!value && !busy) edit(undefined); }}>
        <DialogContent>
          <form className="grid min-w-0 gap-4" onSubmit={e => {
            e.preventDefault();
            void change(editing, "rename", String(new FormData(e.currentTarget).get("title")).trim());
          }}>
            <DialogHeader><DialogTitle>Rename task</DialogTitle><DialogDescription className="wrap-anywhere">{editing.project}</DialogDescription></DialogHeader>
            <Label htmlFor="rename-task">Task name</Label>
            <Input id="rename-task" required name="title" defaultValue={editing.title} maxLength={80} />
            <DialogFooter>
              <Button variant="ghost" type="button" disabled={busy} onClick={() => edit(undefined)}>Cancel</Button>
              <Button disabled={busy}>Save name</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>}
    </DialogContent>
  </Dialog>;
}
