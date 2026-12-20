"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { ensureSession, rpc, supabase } from "@/lib/supabase/client";
import { HostRooms } from "./host-rooms";
import { RecoveryCode } from "./recovery-code";
import { ErrorText, Loading } from "./ui";

export function NewRoom({ initialQuiz }: { initialQuiz: string }) {
  const router = useRouter();
  const [quizzes, setQuizzes] = useState<{ id: string; title: string }[] | null>(null);
  const [quiz, setQuiz] = useState(initialQuiz);
  const [title, setTitle] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{ room_id: string; recovery_code: string } | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        await ensureSession();
        const { data, error } = await supabase()
          .from("quizzes").select("id,title").order("created_at", { ascending: false });
        if (error) throw error;
        setQuizzes(data);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      setCreated(await rpc("create_room", { p_quiz_id: quiz, p_title: title, p_is_public: isPublic }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (created) {
    return <RecoveryCode roomId={created.room_id} code={created.recovery_code}
      onDone={() => router.replace(`/rooms/${created.room_id}/host`)} />;
  }
  if (!quizzes) return error ? <ErrorText>{error}</ErrorText> : <Loading />;
  return (
    <>
      <form onSubmit={submit} className="card flex flex-col gap-4">
        <label className="flex flex-col gap-2">
          ルーム名
          <input className="input" required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="flex flex-col gap-2">
          使用するクイズ
          <select className="input" required value={quiz} onChange={(e) => setQuiz(e.target.value)}>
            <option value="">選んでください</option>
            {quizzes.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-3">
          <input type="checkbox" className="size-5" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
          公開ルーム一覧に表示する（外すとQRコードからだけ参加できます）
        </label>
        <ErrorText>{error}</ErrorText>
        <button className="btn" disabled={busy}>{busy ? "作成しています…" : "ルームを作成"}</button>
      </form>
      <HostRooms />
    </>
  );
}
