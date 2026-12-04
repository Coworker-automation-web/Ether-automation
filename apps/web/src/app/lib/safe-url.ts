/**
 * The one URL gate for anything model-written (or pasted) that may become a link. Only absolute
 * http(s) URLs pass. The result is the URL parser's own serialisation, never the raw input, so
 * what is stored and rendered is exactly what was validated.
 */

export const MAX_URL_LENGTH = 2048;

// No whitespace, control characters or backslashes anywhere: the URL parser would quietly "repair"
// some of them ("java\tscript:", "https:\\host"), and a repaired URL is not the one the author wrote.
const ABSOLUTE_HTTP = /^https?:\/\/[^\s\\\u0000-\u001f\u007f-\u009f]+$/i;

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const candidate = raw.trim();
  if (candidate === "" || candidate.length > MAX_URL_LENGTH || !ABSOLUTE_HTTP.test(candidate)) return null;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname === "") return null;
  // user:pass@host is the classic way to make a link read as one site and go to another.
  if (url.username !== "" || url.password !== "") return null;
  return url.href;
}
