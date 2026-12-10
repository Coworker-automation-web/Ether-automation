import { WS_CLOSE } from "@ether/shared";
import type { CollabClosedKind } from "./types";

/**
 * Close codes that end the connection for good (shared WS_CLOSE): 4401, 4403, 4410 and 4413 (reconnecting
 * would resend the same oversized data). Everything else, including 4409 and ordinary drops, reconnects.
 */
export function classifyClose(code: number): CollabClosedKind | null {
  switch (code) {
    case WS_CLOSE.unauthenticated:
      return "unauthenticated";
    case WS_CLOSE.forbidden:
      return "forbidden";
    case WS_CLOSE.accessRevoked:
      return "revoked";
    case WS_CLOSE.tooLarge:
      return "tooLarge";
    default:
      return null;
  }
}

export function shouldReconnectOnClose(code: number): boolean {
  return classifyClose(code) === null;
}

/** 4409: reconnect, but only after the host has refetched /api/me (see ConnectCollabOptions.refreshAccess). */
export function isRoleChangeClose(code: number): boolean {
  return code === WS_CLOSE.roleChanged;
}
