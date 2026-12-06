import type { Context } from "hono";
import { errorResponse } from "./http";
import { MAX_JSON_BYTES } from "./limits";

/** Structural so edge does not need its own zod dependency: any @ether/shared schema fits. */
interface Schema<Out> {
  safeParse(value: unknown): { success: true; data: Out } | { success: false };
}

type Parsed<T> = { ok: true; data: T } | { ok: false; res: Response };

/**
 * Reads and validates a JSON body. Failures are typed errors that never echo the input or Zod internals:
 * 413 for an oversized body, 400 `validation` for anything else.
 */
export async function parseJson<Out>(
  c: Context,
  schema: Schema<Out>,
  maxBytes = MAX_JSON_BYTES,
): Promise<Parsed<Out>> {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > maxBytes) return { ok: false, res: errorResponse(c, "payload_too_large", "Request body too large") };

  let text: string;
  try {
    text = await c.req.text();
  } catch {
    return { ok: false, res: errorResponse(c, "validation", "Invalid request body") };
  }
  if (text.length > maxBytes) return { ok: false, res: errorResponse(c, "payload_too_large", "Request body too large") };

  let raw: unknown;
  try {
    raw = text.length === 0 ? {} : JSON.parse(text);
  } catch {
    return { ok: false, res: errorResponse(c, "validation", "Request body must be valid JSON") };
  }
  const result = schema.safeParse(raw);
  if (!result.success) return { ok: false, res: errorResponse(c, "validation", "Invalid request body") };
  return { ok: true, data: result.data };
}

/** Path parameters are opaque ids; reject anything that cannot be one before it reaches a query. */
export function idParam(c: Context, name: string): string | null {
  const v = c.req.param(name);
  return typeof v === "string" && v.length > 0 && v.length <= 64 ? v : null;
}
