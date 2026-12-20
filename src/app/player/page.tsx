import { notFound } from "next/navigation";
import { DemoPlayer } from "@/components/demo-player";
import { Page } from "@/components/ui";
import { isLocalDemo } from "@/lib/demo";

export default async function PlayerPage({ searchParams }: PageProps<"/player">) {
  if (!isLocalDemo) notFound();
  const { room } = await searchParams;
  return <Page title="デモの解答者として参加" back="/"><DemoPlayer room={typeof room === "string" ? room : null} /></Page>;
}
