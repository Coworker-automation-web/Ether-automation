import { ROLES, type Role } from "@ether/shared";
import type { RuntimeConfig } from "../config";
import type { ConnectCollab } from "../collab/types";
import { createHttpApi } from "./http";
import type { EtherApi } from "./types";

export type { EtherApi } from "./types";
export { createHttpApi } from "./http";

let sharedMockFetch: Promise<typeof fetch> | undefined;

/** Mock mode only: `?mockRole=viewer` (or editor, member, admin) signs the demo user in with that role. */
function mockRoleFromUrl(): Role | undefined {
  if (typeof window === "undefined") return undefined;
  const wanted = new URLSearchParams(window.location.search).get("mockRole");
  return ROLES.find((role) => role === wanted);
}

/** One in-memory "server" per page. It loads on first use, so it never weighs on the app shell. */
const lazyMockFetch: typeof fetch = async (input, init) => {
  sharedMockFetch ??= import("../mock").then((m) => m.createMockFetch({ role: mockRoleFromUrl() }));
  return (await sharedMockFetch)(input, init);
};

export function createApi(config: RuntimeConfig): EtherApi {
  return config.mock ? createHttpApi({ baseUrl: "", fetchImpl: lazyMockFetch }) : createHttpApi({ baseUrl: config.apiBase });
}

export function pickCollab(config: RuntimeConfig): ConnectCollab {
  return config.mock
    ? async (o) => (await import("../fake/collab")).connectMockCollab(o)
    : async (o) => (await import("../collab/ws")).connectWebsocketCollab(o);
}
