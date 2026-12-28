"use client";

import { Residents } from "./residents";
import { useSessionRoster } from "./resident-sessions";

export function SharedDeck() {
  const roster = useSessionRoster();
  return <main className="h-dvh overflow-hidden">
    <Residents cloud shared roster={roster.rows} refreshRoster={roster.refresh} onClose={() => {}} />
  </main>;
}
