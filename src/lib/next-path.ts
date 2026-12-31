export type JoinTarget = { path: string; token: string | null } | null;

/** 参加後の復帰先を検証する。`/play` と、その `token` だけを許可し、それ以外は null を返す。 */
export function parseNext(next: string | null | undefined): JoinTarget {
  if (!next) return null;
  const [path, query, ...rest] = next.split("?");
  if (rest.length > 0 || path !== "/play") return null;
  const params = new URLSearchParams(query ?? "");
  const token = params.get("token");
  if ([...params.keys()].some((k) => k !== "token") || (token && !/^[0-9a-f]{32}$/.test(token))) {
    return null;
  }
  return { path: token ? `${path}?token=${token}` : path, token: token || null };
}

/** 未参加の解答者を、ニックネーム入力画面へ送る。入力後は `/play` に戻る。 */
export function joinPath(token?: string | null): string {
  return `/join?next=${encodeURIComponent(`/play${token ? `?token=${token}` : ""}`)}`;
}
