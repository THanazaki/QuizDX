import Link from "next/link";
import { JoinForm } from "@/components/join-form";
import { ErrorText, Page } from "@/components/ui";
import { parseNext } from "@/lib/next-path";

export default async function JoinPage({ searchParams }: PageProps<"/join">) {
  const { next } = await searchParams;
  const target = parseNext(typeof next === "string" ? next : null);
  return (
    <Page title="ルームに参加">
      {target.roomId ? (
        <JoinForm path={target.path} roomId={target.roomId} token={target.token} />
      ) : (
        <>
          <ErrorText>参加先が正しくありません。QRコードを読み取り直してください。</ErrorText>
          <Link className="btn-sub" href="/">公開ルームの一覧へ</Link>
        </>
      )}
    </Page>
  );
}
