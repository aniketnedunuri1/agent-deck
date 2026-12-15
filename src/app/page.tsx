import { connection } from "next/server";
import { Deck } from "@/components/deck";
import { CloudDeck } from "@/components/cloud-deck";

export default async function Page() {
  await connection();
  return process.env.DECK_WORKSPACE ? <CloudDeck remote={!!process.env.DECK_LOGIN} /> : <Deck />;
}
