/**
 * Character-level hygiene for text that came from outside this page (a model, a collaborator's
 * document). Used wherever such text is stored or shown.
 */

// C0/C1 controls (keeping tab and newline), the BOM, and the bidi embedding/override/isolate characters
// that make text read differently from how it is stored (a reversed file extension, a spoofed label).
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f‪-‮⁦-⁩﻿]/g;
// A valid pair first, so only a surrogate with no partner reaches the second branch (no lookbehind: older Safari).
const SURROGATES = /[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g;

/** `input` without unsafe characters; a surrogate with no partner becomes U+FFFD. */
export function stripUnsafeChars(input: string): string {
  return input.replace(UNSAFE_CHARS, "").replace(SURROGATES, (s) => (s.length === 2 ? s : "�"));
}
