import { QuizEditor } from "@/components/quiz-editor";
import { Page } from "@/components/ui";

export default async function QuizPage({ params }: PageProps<"/host/quizzes/[id]">) {
  const { id } = await params;
  return (
    <Page title={id === "new" ? "クイズを作る" : "クイズを編集"} back="/host/quizzes">
      <QuizEditor quizId={id === "new" ? null : id} />
    </Page>
  );
}
