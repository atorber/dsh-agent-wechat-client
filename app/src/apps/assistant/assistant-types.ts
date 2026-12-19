export type AssistantAvailability = "ready" | "dsh_missing" | "error";

export type AssistantSessionStatus = "idle" | "running";

export type ApprovalOutcome = "allowed-once" | "rejected" | "cancelled";

export type ProviderCatalogEntry = {
  id: string;
  displayName: string;
  models: string[];
};

export type AssistantSettings = {
  dshPath?: string;
  provider?: string;
  model?: string;
};

export type AssistantRuntimeStatus = {
  availability: AssistantAvailability;
  reason?: string;
  dshPath?: string;
  dshHome: string;
  workspaceDir: string;
  provider: string;
  model: string;
  providers: ProviderCatalogEntry[];
  runtimeActive: boolean;
  settings: AssistantSettings;
};

export type AssistantSession = {
  id: string;
  dshSessionId: string;
  serverId: string;
  accountId: string;
  threadId: string;
  title: string;
  status: AssistantSessionStatus;
  provider: string;
  model: string;
  cwd: string;
  turnCount: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
};

export type QuotedChatMessage = {
  messageId: string;
  senderName?: string;
  text: string;
};

export type AskUserQuestionOption = {
  label: string;
  description?: string;
};

export type AskUserQuestionItem = {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: AskUserQuestionOption[];
  multiSelect?: boolean;
};

export type AskUserQuestionAnswerItem = {
  id: string;
  selected: string[];
  custom?: string;
};

export type UserMessagePayload = {
  text: string;
  quotedMessage?: QuotedChatMessage | null;
  contextCount?: number;
};

export type AssistantMessagePayload = {
  text: string;
  reasoning?: string;
  model?: string;
};

export type ToolCallPayload = {
  callId: string;
  name: string;
  argumentsPreview?: string;
};

export type ToolResultPayload = {
  callId: string;
  preview?: string;
};

export type ApprovalRequestPayload = {
  requestId: string;
  toolName: string;
  callId?: string | null;
  reason?: string | null;
};

export type ApprovalResolvedPayload = {
  requestId: string;
  outcome: ApprovalOutcome;
};

export type QuestionRequestPayload = {
  requestId: string;
  questions: AskUserQuestionItem[];
};

export type QuestionResolvedPayload = {
  requestId: string;
  cancelled?: boolean;
};

export type StatusPayload = {
  status: AssistantSessionStatus;
  stopped?: boolean;
};

export type TurnErrorPayload = {
  message: string;
  code?: string;
};

export type AssistantTimelineEvent =
  | { sessionId: string; seq: number; kind: "user_message"; payload: UserMessagePayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "assistant_message"; payload: AssistantMessagePayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "tool_call"; payload: ToolCallPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "tool_result"; payload: ToolResultPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "approval_request"; payload: ApprovalRequestPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "approval_resolved"; payload: ApprovalResolvedPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "question_request"; payload: QuestionRequestPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "question_resolved"; payload: QuestionResolvedPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "status"; payload: StatusPayload; createdAt: number }
  | { sessionId: string; seq: number; kind: "turn_error"; payload: TurnErrorPayload; createdAt: number };

export type AssistantThreadState = {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  sessions: AssistantSession[];
  activeSessionId: string | null;
  events: AssistantTimelineEvent[];
  latestSeq: number;
  stagedQuote: QuotedChatMessage | null;
  attachChatContext: boolean;
  sending: boolean;
  stopping: boolean;
  resolvingRequestIds: string[];
};
