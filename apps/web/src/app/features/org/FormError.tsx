import { describeError, errorText } from "../../lib/errors";
import ui from "../../lib/ui.module.css";

/** A failed request, in words, announced to assistive tech. A 429 says when to try again. */
export function FormError({ error }: { readonly error: unknown }) {
  if (error === null || error === undefined) return null;
  return (
    <p className={ui["fieldError"]} role="alert">
      {errorText(describeError(error))}
    </p>
  );
}
