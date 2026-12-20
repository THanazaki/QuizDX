import { QuizList } from "@/components/quiz-list";
import { Page } from "@/components/ui";

export default function QuizzesPage() {
  return <Page title="クイズとルーム" back="/"><QuizList /></Page>;
}
