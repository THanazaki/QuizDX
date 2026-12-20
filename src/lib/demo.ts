/** デモ機能は、ローカルのSupabaseに接続しているときだけ使える。 */
export const isLocalDemo = /^http:\/\/(127\.0\.0\.1|localhost):/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");

const FLAG = "quizdx-demo-player";
const PLAYER_PATH = /^\/(player|join|rooms\/[^/]+\/play)$/;

/** このタブを、デモの解答者用にする。 */
export function enableDemoPlayer() {
  sessionStorage.setItem(FLAG, "1");
}

/** デモの解答者用のタブで、解答者の画面を開いているか。 */
export function isDemoPlayer(): boolean {
  return isLocalDemo && typeof window !== "undefined"
    && PLAYER_PATH.test(window.location.pathname) && sessionStorage.getItem(FLAG) !== null;
}
