export type SessionStatus =
  | "waiting"
  | "question_preview"
  | "answering"
  | "answer_closed"
  | "showing_distribution"
  | "result"
  | "period_finished"
  | "game_finished";

/** 画像・映像。path は Storage（quiz-media）内のパス。 */
export type Media = { kind: "image" | "video"; path: string };

/** note は、並べ替え（ボーナス）で、その選択肢の正解の位置を公開したときに出す補足情報（出題中は端末へ送らない）。 */
export type Choice = { id: string; text: string; media?: Media | null; note?: string };

export type QuestionKind = "choice" | "order";

export type QuestionInput = {
  period_number: number;
  /** order は並べ替え。correct_answers は正しい順番になる。 */
  kind: QuestionKind;
  body: string;
  choices: Choice[];
  /** 空なら、司会者が回答締切後に選ぶ（4択のみ）。 */
  correct_answers: string[];
  time_limit_seconds: number;
  media?: Media | null;
  /** true なら、正解は複数あり、すべて選ばないと失格。 */
  multiple?: boolean;
};

/** 4択は choice_id ごと、並べ替えは order（回答された順番）ごとの人数。 */
export type Distribution = { choice_id?: string; order?: string[]; count: number }[];

/** 段階に応じて公開された値だけが入る。 */
export type SessionQuestion = {
  id: string;
  body: string;
  period_number: number;
  number: number;
  media?: Media | null;
  /** 複数正解の問題。出題時から「正解は○つ」と知らせる（個数が決まっている場合）。 */
  multiple?: boolean;
  correct_total?: number | null;
  /** 並べ替え（ボーナス）: チャンピオンの答え、公開済みの正解、ほかの正解者。 */
  champion_answer?: { nickname: string; selected: string[]; answered: boolean } | null;
  order_step?: number;
  order_total?: number;
  champion_correct?: boolean;
  order_winners?: { entry_id: string; nickname: string }[];
  /** 公開した正解の位置の選択肢に付いた補足情報（選択肢のIDごと）。 */
  choice_notes?: Record<string, string>;
  /** 制限時間は、出題（シンキングタイム）から公開する。 */
  time_limit_seconds?: number;
  kind?: QuestionKind;
  choices?: Choice[];
  deadline_at?: string;
  grace_ms?: number;
  my_answer?: { selected: string[]; response_time_ms: number };
  distribution?: Distribution;
  answer_count?: number;
  correct_answers?: string[];
  correct_count?: number;
  is_final_of_period?: boolean;
  my_correct?: boolean;
};

export type Standing = "alive" | "eliminated" | "spectator";

export type EliminationReason = "wrong" | "no_answer" | "slowest";

/** 正解発表の結果。`champion` はピリオドが終了した場合だけ入り、null は「チャンピオンなし」。 */
export type Outcome = {
  period_ended: boolean;
  /** true の間は、最遅（最終問題は最速）の発表前なので、その人と、それにつながるチャンピオンは含まれない。 */
  pending?: boolean;
  eliminated: { entry_id: string; nickname: string; reason: EliminationReason }[];
  champion?: { entry_id: string; nickname: string } | null;
};

/** 正解者の押した順。`entries` は表示順で、`pending` の間は最後の1人（発表待ち）を含まない。 */
export type Ranking = {
  kind: "slowest" | "fastest";
  correct_count: number;
  pending: boolean;
  entries: { rank: number; entry_id: string; nickname: string; response_time_ms: number }[];
};

/** 総合成績。端末には、公開済みの順位だけが入る（11位以下は先に、トップ10は司会者の操作で10位から1人ずつ）。 */
export type FinalResult = {
  ranking: { entry_id: string; nickname: string; correct_count: number; total_ms: number; rank: number; position: number }[];
  /** 順位の対象（正解が1問以上）の人数。 */
  total: number;
  /** トップ10の人数（10人未満なら全員）。 */
  top_count: number;
  /** トップ10のうち公開済みの人数。 */
  revealed: number;
  period_champions: { period_number: number; nickname: string | null }[];
};

export type SessionState = {
  title: string;
  status: SessionStatus;
  version: number;
  server_now: string;
  participant_count: number;
  alive_count: number;
  me?: { entry_id: string; nickname: string; standing: Standing };
  question?: SessionQuestion;
  outcome?: Outcome;
  ranking?: Ranking;
  final?: FinalResult;
  join_token?: string;
};

export type HostState = {
  title: string;
  quiz_id: string | null;
  /** デモモードの架空の参加者の人数。0ならデモではない。 */
  demo_count: number;
  ranking_pending: boolean;
  /** 押した順の表示を始めたか。始めるまでは、正解だけが公開端末に出る。 */
  ranking_started: boolean;
  final_cursor: number;
  /** ボーナス（並べ替え）の正解の公開が終わっていない。 */
  bonus_pending: boolean;
  order_step: number;
  order_winners_shown: boolean;
  /** いま出題できるボーナス問題。 */
  bonus_question_id: string | null;
  bonus?: Pick<SessionQuestion, "champion_answer" | "order_step" | "order_total" | "champion_correct" | "order_winners">;
  ranking?: Ranking;
  status: SessionStatus;
  version: number;
  server_now: string;
  next_period_number: number | null;
  outcome?: Outcome;
  final?: FinalResult;
  current?: {
    question_id: string;
    deadline_at: string | null;
    grace_ms: number;
    alive_count: number;
    distribution: Distribution;
    answers: {
      entry_id: string;
      nickname: string;
      selected: string[];
      response_time_ms: number;
      client_elapsed_ms: number | null;
      server_elapsed_ms: number;
      timing_source: "client" | "server";
      is_correct: boolean | null;
      timing_gap: boolean;
    }[];
  };
  participants: { entry_id: string; nickname: string; standing: Standing }[];
  questions: (QuestionInput & {
    id: string;
    order_in_period: number;
    is_final_of_period: boolean;
    correct_unset: boolean;
    presented: boolean;
  })[];
};

/** /host が操作画面・確保・引き継ぎのどれを出すか決める。 */
export type HostStatus = { host_claimed: boolean; is_host: boolean };
