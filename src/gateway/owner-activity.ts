let lastOwnerMessageAt = 0;
let lastAssistantReplyAt = 0;

export function recordOwnerMessage(now: number = Date.now()): void {
  lastOwnerMessageAt = now;
}

export function recordAssistantReply(now: number = Date.now()): void {
  lastAssistantReplyAt = now;
}

export function isOwnerActiveWithin(windowMs: number, now: number = Date.now()): boolean {
  if (lastOwnerMessageAt === 0) {
    return false;
  }
  if (lastOwnerMessageAt > lastAssistantReplyAt && now - lastOwnerMessageAt < windowMs) {
    return true;
  }
  return false;
}

export function resetOwnerActivityForTests(): void {
  lastOwnerMessageAt = 0;
  lastAssistantReplyAt = 0;
}