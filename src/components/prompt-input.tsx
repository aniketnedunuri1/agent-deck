"use client";

import * as React from "react";
import { Textarea } from "./ui/textarea";
import type { AgentId } from "@/lib/types";
import { cn } from "@/lib/utils";

export function PromptText({ text }: { text: string }) {
  return text.split(/(?<!\S)(\$[a-zA-Z_][\w.:-]*|\/[\w-][\w.:-]*)(?=[\s,!?)]|$)/g).map((part, i) =>
    i % 2 ? <span key={i} className="rounded bg-accent text-accent-foreground">{part}</span> : part
  );
}

type Props = Omit<React.ComponentProps<"textarea">, "value"> & { value: string; shared?: boolean; agent?: AgentId; sessionKey?: string };

export function PromptInput({ shared, agent, sessionKey, value, className, onKeyDown, ...props }: Props) {
  const mirror = React.useRef<HTMLDivElement>(null);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const [names, setNames] = React.useState<string[]>([]);
  const [cursor, setCursor] = React.useState(-1);
  const [index, setIndex] = React.useState(-1);
  const id = React.useId();
  const token = cursor >= 0 && !props.readOnly && !/\S/.test(value.charAt(cursor))
    ? value.slice(0, cursor).match(/(?:^|\s)([/$])([\w.:-]*)$/) : null;
  const enabled = !!token && (agent === "codex" || agent === "claude");
  React.useEffect(() => {
    if (!enabled || shared) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ agent, key: sessionKey ?? "" });
    fetch("/api/commands?" + params, { signal: controller.signal })
      .then(r => r.ok ? r.json() : []).then(setNames).catch(() => {});
    return () => controller.abort();
  }, [enabled, agent, sessionKey, shared]);

  const builtin = shared ? ["status"] : agent === "codex" ? ["compact", "diff", "model", "plan", "review", "status"] : ["clear", "compact", "help", "model", "plan", "status"];
  const options = enabled ? Array.from(new Set([
    ...(token[1] === "/" ? builtin.map(name => "/" + name) : []),
    ...(shared ? [] : names).map(name => (agent === "codex" ? "$" : "/") + name),
  ])).filter(name => name.slice(1).toLowerCase().startsWith(token[2].toLowerCase())).slice(0, 6) : [];

  function choose(option: string) {
    const el = input.current;
    if (!el || !token) return;
    el.focus();
    el.setRangeText(option + " ", cursor - token[2].length - 1, cursor, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    setCursor(-1);
  }

  function track(el: HTMLTextAreaElement) {
    setCursor(el.selectionStart === el.selectionEnd ? el.selectionStart : -1);
    setIndex(-1);
  }

  React.useLayoutEffect(() => {
    if (mirror.current && input.current) mirror.current.scrollTop = input.current.scrollTop;
  }, [value]);

  const highlight = /(?:^|\s)[/$][\w-]/.test(value);
  return (
    <div className="relative">
      <Textarea {...props} ref={input} value={value}
        className={cn(className, "transition-none", highlight && "text-transparent caret-foreground selection:bg-primary/20")}
        onScroll={e => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }}
        onSelect={e => {
          const el = e.currentTarget;
          if (el.selectionStart !== cursor || el.selectionEnd !== cursor) track(el);
        }}
        onChange={e => { track(e.currentTarget); props.onChange?.(e); }}
        onBlur={() => setCursor(-1)}
        aria-controls={options.length ? id : undefined}
        aria-activedescendant={options[index] ? id + index : undefined}
        onKeyDown={e => {
          if (options.length && !e.nativeEvent.isComposing && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setCursor(-1);
              return;
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              const start = index < 0 && step < 0 ? 0 : index;
              setIndex((start + step + options.length) % options.length);
              return;
            }
            if (e.key === "Tab" || (e.key === "Enter" && options[index])) {
              e.preventDefault();
              choose(options[index] ?? options[0]);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {highlight && <div aria-hidden ref={mirror} className={cn("prompt-mirror pointer-events-none absolute inset-0 overflow-hidden border border-transparent px-2.5 py-2 text-base whitespace-pre-wrap [overflow-wrap:break-word] md:text-sm", className, "resize-none bg-transparent dark:bg-transparent")}>
        <PromptText text={value} />{"\u200b"}
      </div>}
      {!!options.length && <div role="listbox" aria-label="Commands and skills" id={id}
        className={cn("absolute inset-x-0 z-20 max-h-[28dvh] overflow-auto rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg", sessionKey ? "bottom-full mb-1" : "top-full mt-1")}>
        {options.map((option, i) => <button type="button" role="option" aria-selected={i === index} id={id + i} key={option} tabIndex={-1}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(option)}
          className="flex w-full items-center min-h-9 justify-between rounded-md px-2 py-1.5 hover:bg-accent aria-selected:bg-accent">
          <span className="truncate text-accent-foreground">{option}</span>
          {i === Math.max(index, 0) && <kbd className="text-xs text-muted-foreground">Tab</kbd>}
        </button>)}
      </div>}
    </div>
  );
}
