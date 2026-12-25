import { useEffect, type ReactNode } from "react";
import type { AdminApiClient } from "../api/admin.js";
import { useMe } from "../api/adminQueries.js";
import { Spinner } from "./Spinner.js";

export interface AuthGateProps {
  api: AdminApiClient;
  onUnauthenticated: () => void;
  children: ReactNode;
}

export function AuthGate({ api, onUnauthenticated, children }: AuthGateProps) {
  const me = useMe(api);
  useEffect(() => {
    if (me.isError) onUnauthenticated();
  }, [me.isError, onUnauthenticated]);

  if (me.isLoading) return <Spinner />;
  if (me.isError || !me.data) return null;
  return <>{children}</>;
}
