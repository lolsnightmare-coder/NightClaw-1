import type { RealtimeTalkEvent } from "./shared.ts";

type TalkRealtimeRelayEventPayload =
  | { type: "ready"; relaySessionId?: string }
  | { type: "responseStarted"; turnId?: string; relaySessionId?: string }
  | { type: "inputAudio"; byteLength?: number; relaySessionId?: string }
  | {
      type: "audio";
      audioBase64?: string;
      itemId?: string;
      responseId?: string;
      relaySessionId?: string;
    }
  | { type: "audioDone"; itemId?: string; responseId?: string; relaySessionId?: string }
  | { type: "clear"; reason?: string; relaySessionId?: string }
  | { type: "mark"; markName?: string; relaySessionId?: string }
  | {
      type: "transcript";
      role?: "user" | "assistant";
      text?: string;
      final?: boolean;
      textMode?: "snapshot";
      transcriptId?: string;
      relaySessionId?: string;
    }
  | {
      type: "toolCall";
      itemId?: string;
      callId?: string;
      name?: string;
      args?: unknown;
      forced?: boolean;
      relaySessionId?: string;
    }
  | { type: "toolCallCancelled"; callId?: string; relaySessionId?: string }
  | { type: "toolResult"; callId?: string; relaySessionId?: string }
  | { type: "toolProgress"; result?: unknown; relaySessionId?: string }
  | {
      type: "error";
      message?: string;
      code?: string;
      provider?: string;
      model?: string;
      transport?: "gateway-relay";
      phase?: string;
      relaySessionId?: string;
    }
  | { type: "close"; reason?: "completed" | "error"; relaySessionId?: string };

export type GatewayRelayEvent = {
  talkEvent?: RealtimeTalkEvent;
} & (
  | Partial<Exclude<TalkRealtimeRelayEventPayload, { type: "close" }>>
  | { relaySessionId?: string; type?: "close"; reason?: string }
);

export type DelayedToolResult = {
  callId: string;
  result: unknown;
  timer?: number;
};
