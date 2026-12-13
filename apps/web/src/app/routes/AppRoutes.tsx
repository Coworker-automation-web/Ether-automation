import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { appRuntime } from "../lib/app-runtime";
import type { EtherApi } from "../lib/client";
import { ApiProvider } from "../lib/client/context";
import type { RuntimeConfig } from "../lib/config";
import { ConfigProvider } from "../lib/runtime";
import theme from "../lib/theme.module.css";
import { routes } from "./routes";

export interface AppRoutesProps {
  /** Tests and hosts that need to override the environment. PUBLIC_API_MOCK=1 selects the mock otherwise. */
  readonly config?: RuntimeConfig;
  readonly api?: EtherApi;
  readonly queryClient?: QueryClient;
}

/** The single entry the Astro page mounts with `client:only="react"`. */
export default function AppRoutes(props: AppRoutesProps) {
  // The page's shared runtime (config, API client, query cache) unless a test or host supplies its own.
  const [config] = useState<RuntimeConfig>(() => props.config ?? appRuntime().config);
  const [api] = useState<EtherApi>(() => props.api ?? appRuntime().api);
  const [queryClient] = useState<QueryClient>(() => props.queryClient ?? appRuntime().queryClient);
  const [router] = useState(() => createBrowserRouter(routes));

  return (
    <div className={theme["theme"]}>
      <ConfigProvider config={config}>
        <ApiProvider api={api}>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ApiProvider>
      </ConfigProvider>
    </div>
  );
}
