// Chunk 13a — single place to carry the reason a session ended (session expiry
// vs. a permission edit that invalidated active sessions) from the API client
// to the login screen. Kept out of api/client so component tests that mock the
// client do not lose this tiny state module.
let pendingNotice: string | null = null;

export function setSessionNotice(message: string | null): void {
  pendingNotice = message;
}

export function clearSessionNotice(): void {
  pendingNotice = null;
}

/** Read and clear the pending session-expired message. */
export function consumeSessionNotice(): string | null {
  const notice = pendingNotice;
  pendingNotice = null;
  return notice;
}

export function peekSessionNotice(): string | null {
  return pendingNotice;
}

export const SESSION_ENDED_MESSAGE = 'Session ended — please login again.';
export const PERMISSIONS_CHANGED_MESSAGE = 'Your permissions changed. Please login again.';
