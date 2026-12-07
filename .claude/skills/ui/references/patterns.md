# Layout patterns

Copy these shapes rather than inventing new ones. All assume shadcn primitives at `@/components/ui/*` and `lucide-react` icons.

## Contents
1. App shell (sidebar + header)
2. Page header (Notion-style title)
3. Toolbar + data table
4. Properties list (Notion "page properties")
5. Tags / status badges (Notion tag palette)
6. Settings form
7. Empty state
8. Command menu (⌘K)
9. Stat row
10. Dialogs, menus, toasts

---

## 1. App shell

Use the shadcn `sidebar` block (`npx shadcn@latest add sidebar`). Keep it `collapsible="icon"`, width default.

```tsx
// app/(app)/layout.tsx
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { Separator } from "@/components/ui/separator";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-11 items-center gap-2 border-b bg-background/80 px-3 backdrop-blur">
          <SidebarTrigger className="size-7 text-muted-foreground" />
          <Separator orientation="vertical" className="h-4" />
          {/* Breadcrumb here, actions pushed right with ml-auto */}
        </header>
        <main className="flex-1">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}
```

Sidebar contents, top to bottom:
- Workspace switcher row: 20px rounded-sm logo square + name (`text-sm font-medium`) + `ChevronsUpDown` icon.
- Search row ("Search" + `<kbd>⌘K</kbd>` right-aligned) — opens the command menu.
- Nav groups: `SidebarGroupLabel` (small, muted), `SidebarMenuButton size="sm"` with a `size-4` icon + label. Active item uses `isActive` (bg `sidebar-accent`, text `foreground`), no colored indicator bar.
- Footer: user avatar (`size-6`) + name, dropdown for settings/theme/sign out.

## 2. Page header

```tsx
<div className="mx-auto w-full max-w-5xl px-6 pt-12 pb-6 md:px-12">
  <div className="mb-2 text-4xl leading-none">📦</div>      {/* optional user-chosen emoji/icon */}
  <h1 className="text-3xl font-semibold tracking-tight">Orders</h1>
  <p className="mt-1 text-sm text-muted-foreground">Everything placed in the last 90 days.</p>
</div>
```

Actions sit in the top header bar (section 1), not next to the title. One `Button` (primary) max; the rest `variant="ghost" size="sm"`.

## 3. Toolbar + data table

```tsx
<div className="px-6 md:px-12">
  <div className="flex items-center gap-1 border-b pb-2">
    <Tabs defaultValue="all">
      <TabsList className="h-8 bg-transparent p-0">
        <TabsTrigger value="all" className="h-7 rounded-md px-2 text-sm data-[state=active]:bg-accent data-[state=active]:shadow-none">All</TabsTrigger>
        <TabsTrigger value="open" className="h-7 rounded-md px-2 text-sm data-[state=active]:bg-accent data-[state=active]:shadow-none">Open</TabsTrigger>
      </TabsList>
    </Tabs>
    <div className="ml-auto flex items-center gap-1">
      <Button variant="ghost" size="sm" className="text-muted-foreground"><ListFilter className="size-4" />Filter</Button>
      <Button variant="ghost" size="sm" className="text-muted-foreground"><ArrowUpDown className="size-4" />Sort</Button>
      <div className="relative">
        <Search className="absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input placeholder="Search" className="h-8 w-48 pl-8" />
      </div>
      <Button size="sm">New</Button>
    </div>
  </div>

  <Table>
    <TableHeader>
      <TableRow className="hover:bg-transparent">
        <TableHead className="h-9 text-xs font-normal text-muted-foreground">Name</TableHead>
        <TableHead className="h-9 text-xs font-normal text-muted-foreground">Status</TableHead>
        <TableHead className="h-9 text-right text-xs font-normal text-muted-foreground">Amount</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow className="h-10 cursor-pointer">
        <TableCell className="py-1.5 font-medium">Acme hoodies</TableCell>
        <TableCell className="py-1.5"><Tag color="green">Paid</Tag></TableCell>
        <TableCell className="py-1.5 text-right font-mono text-xs tabular-nums">$1,240.00</TableCell>
      </TableRow>
    </TableBody>
  </Table>
</div>
```

Table rules: header is muted `text-xs font-normal` with a lucide icon optional; no zebra striping; row hover `bg-accent/50`; IDs and numbers mono; actions in a trailing `MoreHorizontal` ghost icon button shown on row hover (`opacity-0 group-hover:opacity-100`). For sorting/filtering/pagination use `@tanstack/react-table` with the shadcn data-table recipe.

## 4. Properties list

Notion's key/value block under a title — use for detail pages instead of cards.

```tsx
<dl className="grid grid-cols-[160px_1fr] gap-y-1 text-sm">
  <dt className="flex h-8 items-center gap-2 text-muted-foreground"><CircleDot className="size-4" />Status</dt>
  <dd className="flex h-8 items-center rounded-md px-2 hover:bg-accent"><Tag color="blue">In progress</Tag></dd>
  <dt className="flex h-8 items-center gap-2 text-muted-foreground"><Calendar className="size-4" />Due</dt>
  <dd className="flex h-8 items-center rounded-md px-2 hover:bg-accent">Dec 12, 2026</dd>
  <dt className="flex h-8 items-center gap-2 text-muted-foreground"><Hash className="size-4" />ID</dt>
  <dd className="flex h-8 items-center rounded-md px-2 font-mono text-xs text-muted-foreground">ord_8f2k19</dd>
</dl>
```

## 5. Tags / status (Notion tag palette)

Put this in `components/tag.tsx`. It's the one place hardcoded colors are allowed.

```tsx
import { cn } from "@/lib/utils";

const colors = {
  gray:   "bg-[#e3e2e0] text-[#32302c] dark:bg-[#373737] dark:text-[#d4d4d4]",
  brown:  "bg-[#eee0da] text-[#442a1e] dark:bg-[#4a3228] dark:text-[#e0c8bd]",
  orange: "bg-[#fadec9] text-[#49290e] dark:bg-[#5c3b23] dark:text-[#f5c8a2]",
  yellow: "bg-[#fdecc8] text-[#402c1b] dark:bg-[#564328] dark:text-[#f0d9a8]",
  green:  "bg-[#dbeddb] text-[#1c3829] dark:bg-[#243d30] dark:text-[#b4dbc0]",
  blue:   "bg-[#d3e5ef] text-[#183347] dark:bg-[#143a4e] dark:text-[#b0d4ec]",
  purple: "bg-[#e8deee] text-[#412454] dark:bg-[#3c2d49] dark:text-[#d6c2e6]",
  pink:   "bg-[#f5e0e9] text-[#4c2337] dark:bg-[#4e2c3c] dark:text-[#ecc2d6]",
  red:    "bg-[#ffe2dd] text-[#5d1715] dark:bg-[#522e2a] dark:text-[#f4c4bd]",
} as const;

export function Tag({ color = "gray", className, ...props }:
  React.HTMLAttributes<HTMLSpanElement> & { color?: keyof typeof colors }) {
  return (
    <span
      className={cn("inline-flex h-5 items-center whitespace-nowrap rounded-sm px-1.5 text-xs font-normal", colors[color], className)}
      {...props}
    />
  );
}
```

For a status with a dot instead of a pill: `<span className="inline-flex items-center gap-1.5 text-sm"><span className="size-2 rounded-full bg-chart-2" />Live</span>`.

## 6. Settings form

```tsx
<div className="mx-auto max-w-2xl px-6 py-12">
  <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
  <Separator className="my-6" />
  <section className="grid gap-6 md:grid-cols-[200px_1fr]">
    <div>
      <h2 className="text-sm font-medium">Profile</h2>
      <p className="mt-1 text-xs text-muted-foreground">How you appear to your team.</p>
    </div>
    <div className="space-y-4">
      <div className="grid gap-1.5">
        <Label htmlFor="name" className="text-xs text-muted-foreground">Name</Label>
        <Input id="name" />
      </div>
      <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
        <div>
          <p className="text-sm">Email notifications</p>
          <p className="text-xs text-muted-foreground">Get a digest every morning.</p>
        </div>
        <Switch />
      </div>
      <div className="flex justify-end"><Button size="sm">Save</Button></div>
    </div>
  </section>
</div>
```

Use `react-hook-form` + `zod` with the shadcn `Form` primitive for real forms. Errors in `text-xs text-destructive` under the field.

## 7. Empty state

```tsx
<div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
  <Inbox className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
  <p className="text-sm text-muted-foreground">No orders yet</p>
  <Button variant="outline" size="sm"><Plus className="size-4" />New order</Button>
</div>
```

## 8. Command menu (⌘K)

```tsx
"use client";
export function CommandMenu() {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setOpen((o) => !o); }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, []);
  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder="Search or jump to…" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Pages">
          <CommandItem><Home className="size-4" />Home</CommandItem>
        </CommandGroup>
        <CommandGroup heading="Actions">
          <CommandItem><Plus className="size-4" />New order<CommandShortcut>⌘N</CommandShortcut></CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
```

Mount once in the app layout.

## 9. Stat row

No big colored KPI cards. Use a bordered strip:

```tsx
<div className="grid grid-cols-2 divide-x rounded-lg border md:grid-cols-4">
  {stats.map((s) => (
    <div key={s.label} className="px-4 py-3">
      <p className="text-xs text-muted-foreground">{s.label}</p>
      <p className="mt-1 font-mono text-xl font-medium tabular-nums">{s.value}</p>
      <p className="text-xs text-muted-foreground"><span className="text-chart-2">+12%</span> vs last month</p>
    </div>
  ))}
</div>
```

Charts: shadcn `chart` (Recharts) with `--chart-1..5`; no gridlines except faint horizontal ones, no chart borders, `text-xs` muted axes.

## 10. Dialogs, menus, toasts

- `Dialog`: `sm:max-w-md` for confirmations, `sm:max-w-lg` for forms. Title `text-base font-medium`. Footer buttons right-aligned: ghost "Cancel" + one primary (or `destructive` for deletes).
- Large create/edit flows: `Sheet` from the right (`sm:max-w-xl`), Notion side-peek style.
- `DropdownMenu`: items `text-sm` with `size-4` muted icons; destructive item last, after a separator, `text-destructive`.
- `Tooltip`: `text-xs`, include the shortcut — `Archive <kbd>E</kbd>`. Delay 300ms.
- Toasts: `<Toaster position="bottom-right" />` from sonner; `toast("Saved")`, `toast.error(...)` only for failures.
