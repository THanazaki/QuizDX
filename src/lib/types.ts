export type RoomStatus =
  | "waiting"
  | "question_preview"
  | "answering"
  | "showing_distribution"
  | "result"
  | "period_finished"
  | "game_finished";

export type Choice = { id: string; text: string };

export type QuestionInput = {
  period_number: number;
  body: string;
  choices: Choice[];
  correct_answers: string[];
  time_limit_seconds: number;
};

export type RoomState = {
  room_id: string;
  title: string;
  status: RoomStatus;
  version: number;
  server_now: string;
  participant_count: number;
  me?: { entry_id: string; nickname: string };
  join_token?: string;
};

export type HostState = {
  room_id: string;
  title: string;
  status: RoomStatus;
  version: number;
  server_now: string;
  is_public: boolean;
  participants: { entry_id: string; nickname: string }[];
  questions: (QuestionInput & {
    id: string;
    order_in_period: number;
    is_final_of_period: boolean;
    presented: boolean;
  })[];
};

export type PublicRoom = { id: string; title: string; status: RoomStatus; participant_count: number };
