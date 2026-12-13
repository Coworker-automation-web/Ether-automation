import { useEffect } from "react";

/** Sets the tab title while a page is showing ("Acme settings – Ether"), and puts the previous one back. */
export function usePageTitle(title: string | null): void {
  useEffect(() => {
    if (title === null) return;
    const previous = document.title;
    document.title = `${title} – Ether`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
