import { PlayView } from "@/components/play-view";

export default async function PlayPage({ searchParams }: PageProps<"/play">) {
  const { token } = await searchParams;
  return <PlayView token={typeof token === "string" ? token : null} />;
}
