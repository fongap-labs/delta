import { useCallback, useEffect, useState } from "react";

export interface AuthorityView<T> {
  rows: T[];
  error: string | null;
  isLoading: boolean;
  refresh: () => Promise<void>;
  act: (action: () => Promise<void>) => Promise<void>;
}

/// Shared load/act/refresh behavior for a settings surface backed by one Rust
/// authority: load once, keep the last good rows on failure, and refresh after
/// every accepted action.
export function useAuthority<T>(load: () => Promise<T[]>): AuthorityView<T> {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await load());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = useCallback(
    async (action: () => Promise<void>) => {
      try {
        await action();
        setError(null);
        await refresh();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    },
    [refresh],
  );

  return { rows, error, isLoading, refresh, act };
}
