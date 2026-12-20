import Link from "next/link";

export function Page({ title, back, wide, children }: { title: string; back?: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <main className={`mx-auto flex w-full ${wide ? "max-w-7xl" : "max-w-3xl"} flex-col gap-5 px-4 py-6`}>
      {back && (
        <Link href={back} className="text-sm text-slate-400 hover:text-white">
          ← 戻る
        </Link>
      )}
      <h1 className="text-2xl font-bold">{title}</h1>
      {children}
    </main>
  );
}

export function ErrorText({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-lg border border-rose-500/60 bg-rose-950/60 px-4 py-3 text-rose-100">
      {children}
    </p>
  );
}

export function Reconnecting({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p role="status" className="fixed inset-x-0 top-0 z-10 bg-amber-500 py-1 text-center text-sm font-bold text-slate-950">
      再接続中…
    </p>
  );
}

export function Loading() {
  return <p role="status" className="p-8 text-center text-slate-400">読み込み中…</p>;
}
