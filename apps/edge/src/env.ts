export interface Env {
  DB: D1Database;
  WORKSPACE_ROOM: DurableObjectNamespace;
  QUOTA_GUARD: DurableObjectNamespace;
  APP_ORIGIN: string;
  /** Built web app (Workers static assets). Absent in tests. */
  ASSETS?: Fetcher;
  // Secrets
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ENCRYPTION_KEY?: string;
  /** Platform Gemini key, used only when the organisation has no key of its own. */
  GEMINI_API_KEY?: string;
}
