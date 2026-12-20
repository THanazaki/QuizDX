import { PlayView } from "@/components/play-view";

export default async function PlayPage({ params, searchParams }: PageProps<"/rooms/[id]/play">) {
  const { token } = await searchParams;
  return <PlayView roomId={(await params).id} token={typeof token === "string" ? token : null} />;
}
