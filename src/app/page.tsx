import Link from "next/link";
import { PublicRooms } from "@/components/public-rooms";
import { ResumeRooms } from "@/components/resume-rooms";
import { Page } from "@/components/ui";
import { isLocalDemo } from "@/lib/demo";

export default function Home() {
  return (
    <Page title="QuizDX">
      <ResumeRooms />
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-bold">参加できるルーム</h2>
        <PublicRooms />
        {isLocalDemo && <Link className="btn-sub self-start" href="/player">デモルームに「player」として参加</Link>}
      </section>
      <section className="card flex flex-col gap-3">
        <h2 className="text-lg font-bold">司会者メニュー</h2>
        <div className="flex flex-wrap gap-3">
          <Link className="btn-sub" href="/host/quizzes">クイズとルーム</Link>
          <Link className="btn-sub" href="/host/recover">復旧コードで引き継ぐ</Link>
        </div>
      </section>
    </Page>
  );
}
