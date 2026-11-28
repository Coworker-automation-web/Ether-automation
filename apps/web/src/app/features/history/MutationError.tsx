import { DailyLimitState } from "../../components/DailyLimitState";
import { describeError } from "../../lib/errors";
import { formatResetTime } from "../../lib/format";
import ui from "../../lib/ui.module.css";

/** A failed history request: the distinct "daily limit reached" message for that code, else the error text. */
export function MutationError({ error }: { readonly error: unknown }) {
  if (error === null || error === undefined) return null;
  const described = describeError(error);
  if (described.kind === "daily-limit") {
    return (
      <DailyLimitState
        headingLevel={4}
        text="Ether has reached its free daily capacity, so this can't be done right now."
        {...(described.resetAt === undefined ? {} : { resetTime: `at ${formatResetTime(described.resetAt)}` })}
      />
    );
  }
  return (
    <p className={ui["fieldError"]} role="alert">
      {described.message}
    </p>
  );
}
