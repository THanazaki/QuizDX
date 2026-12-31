import { ScreenView } from "@/components/screen-view";

export default async function ScreenPage({ searchParams }: PageProps<"/screen">) {
  const { token } = await searchParams;
  return <ScreenView token={typeof token === "string" ? token : null} />;
}
