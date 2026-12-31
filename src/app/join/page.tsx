import Link from "next/link";
import { JoinForm } from "@/components/join-form";
import { ErrorText, Page } from "@/components/ui";
import { parseNext } from "@/lib/next-path";

export default async function JoinPage({ searchParams }: PageProps<"/join">) {
  const { next } = await searchParams;
  const target = parseNext(typeof next === "string" ? next : null);
  return (
    <Page title="クイズに参加">
      {target ? (
        <JoinForm path={target.path} token={target.token} />
      ) : (
        <>
          <ErrorText>参加先が正しくありません。QRコードを読み取り直してください。</ErrorText>
          <Link className="btn-sub" href="/">トップへ</Link>
        </>
      )}
    </Page>
  );
}
