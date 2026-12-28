import { connection } from "next/server";
import { notFound } from "next/navigation";
import { Deck } from "@/components/deck";

export default async function SharedDesktop() {
  await connection();
  if (process.env.DECK_WORKSPACE || !process.env.DECK_DESKTOP_ORIGIN) notFound();
  return <Deck shared mac />;
}
