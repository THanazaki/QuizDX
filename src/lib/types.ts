export type RoomStatus =
  | "waiting"
  | "question_preview"
  | "answering"
  | "showing_distribution"
  | "result"
  | "period_finished"
  | "game_finished";

export type Choice = { id: string; text: string };

export type QuestionKind = "choice" | "order";

export type QuestionInput = {
  period_number: number;
  /** order は並べ替え。correct_answers は正しい順番になる。 */
  kind: QuestionKind;
  body: string;
  choices: Choice[];
  correct_answers: string[];
  time_limit_seconds: number;
};

/** 4択は choice_id ごと、並べ替えは order（回答された順番）ごとの人数。 */
export type Distribution = { choice_id?: string; order?: string[]; count: number }[];

/** 段階に応じて公開された値だけが入る。 */
export type RoomQuestion = {
  id: string;
  body: string;
  period_number: number;
  number: number;
  kind?: QuestionKind;
  choices?: Choice[];
  time_limit_seconds?: number;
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
  eliminated: { entry_id: string; nickname: string; reason: EliminationReason }[];
  champion?: { entry_id: string; nickname: string } | null;
};

export type FinalResult = {
  ranking: { entry_id: string; nickname: string; correct_count: number; total_ms: number; rank: number }[];
  period_champions: { period_number: number; nickname: string | null }[];
};

export type RoomState = {
  room_id: string;
  title: string;
  status: RoomStatus;
  version: number;
  server_now: string;
  participant_count: number;
  alive_count: number;
  me?: { entry_id: string; nickname: string; standing: Standing };
  question?: RoomQuestion;
  outcome?: Outcome;
  final?: FinalResult;
  join_token?: string;
};

export type HostState = {
  room_id: string;
  title: string;
  status: RoomStatus;
  version: number;
  server_now: string;
  is_public: boolean;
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
    presented: boolean;
  })[];
};

export type HostRoom = {
  id: string;
  title: string;
  status: RoomStatus;
  archived: boolean;
  participant_count: number;
  created_at: string;
};

export type PublicRoom = { id: string; title: string; status: RoomStatus; participant_count: number };
