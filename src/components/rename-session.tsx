"use client";

import { act, type ClientSession } from "@/lib/client";
import { useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Input } from "./ui/input";

export function RenameChat({ session, refresh }: { session: ClientSession; refresh: () => void }) {
  return (
    <RenameSession
      title={session.title}
      custom={session.customName}
      save={async (name) => {
        await act({ action: "rename", key: session.key, name });
        await refresh();
      }}
    />
  );
}

type Props = { title: string; custom?: boolean; save: (name: string) => Promise<void> };

export function RenameSession({ title, custom, save }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(name: string) {
    setBusy(true);
    try {
      await save(name);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t rename this session.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setValue(title.slice(0, 120));
          setError("");
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          title="Rename session"
          aria-label={`Rename session: ${title}`}
        >
          <Pencil className="size-4" />
        </Button>
      </DialogTrigger>
      {open && (
        <DialogContent
          className="sm:max-w-md"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.select();
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename session</DialogTitle>
            <DialogDescription>This name appears only in Agent Deck.</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (value.trim() && !busy) void submit(value.trim());
            }}
          >
            <Input
              ref={input}
              aria-label="Session name"
              maxLength={120}
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
            />
            {error && (
              <p className="text-destructive" role="alert">
                {error}
              </p>
            )}
            <DialogFooter>
              {custom && (
                <Button
                  type="button"
                  className="mr-auto"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => submit("")}
                >
                  Reset name
                </Button>
              )}
              <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button disabled={busy || !value.trim() || value.trim() === title}>Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
