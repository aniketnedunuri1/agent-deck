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

export type TagColor = keyof typeof colors;

export function Tag({ color = "gray", className, ...props }:
  React.HTMLAttributes<HTMLSpanElement> & { color?: TagColor }) {
  return (
    <span
      className={cn("inline-flex h-5 items-center whitespace-nowrap rounded-sm px-1.5 text-xs font-normal", colors[color], className)}
      {...props}
    />
  );
}
