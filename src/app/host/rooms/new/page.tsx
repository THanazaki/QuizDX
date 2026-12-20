import { NewRoom } from "@/components/new-room";
import { Page } from "@/components/ui";

export default async function NewRoomPage({ searchParams }: PageProps<"/host/rooms/new">) {
  const { quiz } = await searchParams;
  return <Page title="ルームを作る" back="/host/quizzes"><NewRoom initialQuiz={typeof quiz === "string" ? quiz : ""} /></Page>;
}
