"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, supabase } from "@/lib/supabase/client";
import { HostRooms } from "./host-rooms";
import { ErrorText, Loading } from "./ui";

type Quiz = { id: string; title: string; questions: { count: number }[] };

export function QuizList() {
  const [quizzes, setQuizzes] = useState<Quiz[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void (async () => {
      try {
        await ensureSession();
        const { data, error } = await supabase()
          .from("quizzes").select("id,title,questions(count)").order("created_at", { ascending: false });
        if (error) throw error;
        setQuizzes(data as Quiz[]);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
  }, []);

  async function remove(quiz: Quiz) {
    if (!confirm(`「${quiz.title}」を削除しますか？ 作成済みのルームには影響しません。`)) return;
    const { error } = await supabase().from("quizzes").delete().eq("id", quiz.id);
    if (error) setError(errorMessage(error));
    else setQuizzes((qs) => qs?.filter((q) => q.id !== quiz.id) ?? null);
  }

  return (
    <>
      <ErrorText>{error}</ErrorText>
      <Link className="btn" href="/host/quizzes/new">新しいクイズを作る</Link>
      {!quizzes && !error && <Loading />}
      {quizzes?.length === 0 && <p className="text-slate-400">クイズはまだありません。</p>}
      <ul className="flex flex-col gap-3">
        {quizzes?.map((q) => (
          <li key={q.id} className="card flex flex-col gap-3">
            <p className="font-bold break-all">
              {q.title} <span className="text-sm font-normal text-slate-400">{q.questions[0]?.count ?? 0}問</span>
            </p>
            <div className="flex flex-wrap gap-2">
              <Link className="btn-sub" href={`/host/rooms/new?quiz=${q.id}`}>ルームを作る</Link>
              <Link className="btn-sub" href={`/host/quizzes/${q.id}`}>編集</Link>
              <button className="btn-sub" onClick={() => remove(q)}>削除</button>
            </div>
          </li>
        ))}
      </ul>
      <HostRooms />
      <Link className="btn-sub" href="/host/recover">別の端末のルームを復旧コードで引き継ぐ</Link>
    </>
  );
}
