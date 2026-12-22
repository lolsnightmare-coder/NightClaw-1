import { buildDesktopStatePayload, formatDesktopStateForModel } from "./desktop-state-payload.js";

export function injectDesktopStateIntoPrompt(prompt: string, input: Parameters<typeof buildDesktopStatePayload>[0]): string {
  const payload = buildDesktopStatePayload(input);
  const summary = formatDesktopStateForModel(payload);
  return `${prompt}\n\n[Desktop state] ${summary}\n[Rule] Take a fresh screenshot after important actions and check the result before the next action. Focus the target window before typing or clicking.`;
}