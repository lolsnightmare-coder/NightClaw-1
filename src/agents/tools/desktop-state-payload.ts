export type DesktopWindow = {
  windowRef?: string;
  title?: string;
  app?: string;
  active?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
};

export type DesktopStateInput = {
  screenWidth?: number;
  screenHeight?: number;
  activeWindowRef?: string;
  windows?: DesktopWindow[];
  cursor?: { x: number; y: number };
  screenshotFrameId?: string;
  lastAction?: string;
};

export type DesktopStatePayload = {
  screen: { width: number; height: number };
  activeWindow: DesktopWindow | null;
  windows: DesktopWindow[];
  cursor: { x: number; y: number } | null;
  coordinates: "screen-pixels";
  screenshotFrameId: string | null;
  lastAction: string | null;
  requiresFreshScreenshot: boolean;
};

export function buildDesktopStatePayload(input: DesktopStateInput): DesktopStatePayload {
  const windows = input.windows ?? [];
  const active =
    windows.find((w) => w.windowRef === input.activeWindowRef || w.active) ?? null;
  return {
    screen: { width: input.screenWidth ?? 0, height: input.screenHeight ?? 0 },
    activeWindow: active,
    windows,
    cursor: input.cursor ?? null,
    coordinates: "screen-pixels",
    screenshotFrameId: input.screenshotFrameId ?? null,
    lastAction: input.lastAction ?? null,
    requiresFreshScreenshot: true,
  };
}

export function formatDesktopStateForModel(payload: DesktopStatePayload): string {
  const lines: string[] = [];
  lines.push(`screen=${payload.screen.width}x${payload.screen.height}`);
  lines.push(`activeWindow=${payload.activeWindow?.title ?? "none"}`);
  lines.push(`windows=${payload.windows.length}`);
  if (payload.cursor) lines.push(`cursor=${payload.cursor.x},${payload.cursor.y}`);
  lines.push(`frameId=${payload.screenshotFrameId ?? "none"}`);
  lines.push("coordinates=screen-pixels; take fresh screenshot after important actions");
  return lines.join("; ");
}