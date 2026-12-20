import { ScreenView } from "@/components/screen-view";

export default async function ScreenPage({ params, searchParams }: PageProps<"/rooms/[id]/screen">) {
  const { token } = await searchParams;
  return <ScreenView roomId={(await params).id} token={typeof token === "string" ? token : null} />;
}
