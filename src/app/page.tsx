import Link from "next/link";
import { Page } from "@/components/ui";
import { isLocalDemo } from "@/lib/demo";

export default function Home() {
  return (
    <Page title="QuizDX">
      <section className="card flex flex-col gap-3">
        <h2 className="text-lg font-bold">解答者の方</h2>
        <p className="text-slate-300">会場に掲示されたQRコードを、スマートフォンのカメラで読み取って参加してください。</p>
        <div className="flex flex-wrap gap-3">
          <Link className="btn-sub" href="/play">参加中のクイズへ戻る</Link>
          {isLocalDemo && <Link className="btn-sub" href="/player">デモとして「player」で参加</Link>}
        </div>
      </section>
      <section className="card flex flex-col gap-3">
        <h2 className="text-lg font-bold">司会者の方</h2>
        <div className="flex flex-wrap gap-3">
          <Link className="btn-sub" href="/host">司会者操作端末</Link>
          <Link className="btn-sub" href="/host/quizzes">クイズの管理</Link>
        </div>
      </section>
    </Page>
  );
}
