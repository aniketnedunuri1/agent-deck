import { connection } from "next/server";
import { Deck } from "@/components/deck";
import { CloudDeck } from "@/components/cloud-deck";

export default async function Page() {
  await connection();
  if (process.env.DECK_WORKSPACE && process.env.DECK_PROJECTS_DIR && process.env.DECK_OUTBOUND_WORKER === "1") return <Deck shared />;
  return process.env.DECK_WORKSPACE ? <CloudDeck remote={!!process.env.DECK_LOGIN} /> : <Deck />;
}
