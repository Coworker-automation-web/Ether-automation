import { apiErrorSchema, ERROR_STATUS, type ApiError as ApiErrorBody, type ErrorCode } from "@ether/shared";
import { formatResetTime } from "./format";

export class ApiError extends Error {
  readonly code: ErrorCode;
  /** HTTP status; 0 means the request never reached the server. */
  readonly status: number;
  /** Unix seconds when a limit resets (ai_limit_reached, rate_limited, daily_limit). */
  readonly resetAt: number | undefined;

  constructor(code: ErrorCode, message: string, opts: { status?: number; resetAt?: number; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "ApiError";
    this.code = code;
    this.status = opts.status ?? ERROR_STATUS[code];
    this.resetAt = opts.resetAt;
  }

  get isNetwork(): boolean {
    return this.status === 0;
  }
}

export function networkError(cause?: unknown, message = "Network error. Check your connection and try again."): ApiError {
  return new ApiError("internal", message, { status: 0, cause });
}

export function fromApiError(body: ApiErrorBody, status: number): ApiError {
  const { code, message, resetAt } = body.error;
  return new ApiError(code, message, { status, ...(resetAt === undefined ? {} : { resetAt }) });
}

/** Parses a non-2xx response body; unknown shapes become a generic internal error. */
export async function errorFromResponse(res: Response): Promise<ApiError> {
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const parsed = apiErrorSchema.safeParse(json);
  if (parsed.success) return fromApiError(parsed.data, res.status);
  return new ApiError("internal", `Request failed (${res.status})`, { status: res.status });
}

export function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "AbortError";
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const message = err instanceof Error ? err.message : "Something went wrong";
  return new ApiError("internal", message, { cause: err });
}

export type ErrorKind =
  | "auth"
  | "forbidden"
  | "rate-limit"
  | "daily-limit"
  | "ai-limit"
  | "ai-disabled"
  | "ai-key"
  | "validation"
  | "role-key"
  | "membership"
  | "not-found"
  | "conflict"
  | "too-large"
  | "network"
  | "generic";

export interface ErrorDescription {
  readonly kind: ErrorKind;
  readonly message: string;
  readonly resetAt?: number;
  /** ai_limit_reached: offer the user the option to add an organisation key (arch §9). */
  readonly suggestAddKey: boolean;
}

/** One place that turns any failure into copy and a state kind the UI can design for. */
export function describeError(err: unknown): ErrorDescription {
  const e = toApiError(err);
  const withReset = e.resetAt === undefined ? {} : { resetAt: e.resetAt };
  if (e.isNetwork) return { kind: "network", message: e.message, suggestAddKey: false };

  switch (e.code) {
    case "unauthenticated":
      return { kind: "auth", message: "Your session has ended. Sign in again to continue.", suggestAddKey: false };
    case "forbidden":
    case "bad_origin":
      return { kind: "forbidden", message: "You don't have permission to do that here.", suggestAddKey: false };
    case "ai_disabled":
      return { kind: "ai-disabled", message: "AI is turned off for this workspace.", suggestAddKey: false };
    case "ai_region_blocked":
      return { kind: "ai-disabled", message: "AI isn't available in your region.", suggestAddKey: false };
    case "ai_limit_reached":
      return { kind: "ai-limit", message: "You've reached today's AI limit.", suggestAddKey: true, ...withReset };
    case "daily_limit":
      return {
        kind: "daily-limit",
        message: "Ether has reached its free daily capacity.",
        suggestAddKey: false,
        ...withReset,
      };
    case "rate_limited":
      return { kind: "rate-limit", message: "Too many requests. Wait a moment and try again.", suggestAddKey: false, ...withReset };
    case "ai_key_invalid":
      return { kind: "ai-key", message: "That API key was rejected.", suggestAddKey: false };
    case "validation":
      return { kind: "validation", message: e.message, suggestAddKey: false };
    // Role keys. The copy is ours: the server's wording is never shown, and a revoked key looks like an unknown one.
    case "key_invalid":
      return { kind: "role-key", message: "That key isn't valid. Check it and try again.", suggestAddKey: false };
    case "key_expired":
      return { kind: "role-key", message: "That key has expired. Ask your admin for a new one.", suggestAddKey: false };
    case "key_exhausted":
      return { kind: "role-key", message: "That key has already been used as many times as it allows. Ask your admin for a new one.", suggestAddKey: false };
    case "already_member":
      return { kind: "membership", message: "You're already a member of this organisation.", suggestAddKey: false };
    case "last_admin":
      return { kind: "membership", message: "An organisation always needs an Admin. Hand the Admin role to an Executive first.", suggestAddKey: false };
    case "invalid_transfer_target":
      return { kind: "membership", message: "The Admin role can only be handed to an Executive.", suggestAddKey: false };
    // 404 is how the server says "no access" (it never confirms that something exists).
    case "not_found":
      return { kind: "not-found", message: "We couldn't find that, or you don't have access to it.", suggestAddKey: false };
    case "conflict":
      return { kind: "conflict", message: "That can't be done right now: another change is in progress, or a limit was reached. Try again in a moment.", suggestAddKey: false };
    // Used by uploads, named versions and restore alike: in every case nothing was stored or changed.
    case "payload_too_large":
      return { kind: "too-large", message: "That's too large to save, so nothing was changed.", suggestAddKey: false };
    default:
      return { kind: "generic", message: e.message || "Something went wrong.", suggestAddKey: false };
  }
}

/**
 * The line to show for a failure. A 429 carries `resetAt` (Unix seconds); say when to try again. Other
 * kinds keep their own surfaces for limits (the AI notice, the daily-limit state), so they are unchanged.
 */
export function errorText(described: ErrorDescription): string {
  if (described.kind === "rate-limit" && described.resetAt !== undefined) {
    return `${described.message} Try again at ${formatResetTime(described.resetAt)}.`;
  }
  return described.message;
}
