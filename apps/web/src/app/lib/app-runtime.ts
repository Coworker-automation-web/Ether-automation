import type { QueryClient } from "@tanstack/react-query";
import { createApi, type EtherApi } from "./client";
import { browserConfig, type RuntimeConfig } from "./config";
import { createQueryClient } from "./query";

/**
 * What every React island on the page shares: one config, one API client and one query cache. The
 * account menu (in the top bar) and the routes are separate islands; sharing the cache means one
 * `/api/me` request, and signing out clears everything in one place. Browser only.
 */
export interface AppRuntime {
  readonly config: RuntimeConfig;
  readonly api: EtherApi;
  readonly queryClient: QueryClient;
}

let runtime: AppRuntime | undefined;

export function appRuntime(): AppRuntime {
  if (!runtime) {
    const config = browserConfig();
    runtime = { config, api: createApi(config), queryClient: createQueryClient() };
  }
  return runtime;
}
