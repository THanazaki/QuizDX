const PLAY = /^\/rooms\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/play$/;

export type JoinTarget = { path: string; roomId: string | null; token: string | null };

/** 参加後の復帰先を検証する。`/rooms/<uuid>/play` と `token` だけを許可する。 */
export function parseNext(next: string | null | undefined): JoinTarget {
  const home = { path: "/", roomId: null, token: null };
  if (!next) return home;
  const [path, query, ...rest] = next.split("?");
  if (rest.length > 0 || !PLAY.test(path)) return home;
  const params = new URLSearchParams(query ?? "");
  const token = params.get("token");
  if ([...params.keys()].some((k) => k !== "token") || (token && !/^[0-9a-f]{32}$/.test(token))) {
    return home;
  }
  return { path: token ? `${path}?token=${token}` : path, roomId: path.split("/")[2], token: token || null };
}

export function joinPath(roomId: string, token?: string | null): string {
  const next = `/rooms/${roomId}/play${token ? `?token=${token}` : ""}`;
  return `/join?next=${encodeURIComponent(next)}`;
}
