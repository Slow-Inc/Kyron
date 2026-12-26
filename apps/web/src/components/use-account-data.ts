import { useCallback, useEffect, useState } from "react";
import type { PageProps } from "./use-workspace";

/**
 * Loads one path as the signed-in account, apart from the project's own data, and loads it again
 * with each refresh. Data of one sign-in or path is never returned for another one.
 */
export function useAccountData<T>({ workspace }: PageProps, path: string) {
  const { token, request, views } = workspace;
  const [loaded, setLoaded] = useState<{ token: string; path: string; data?: T } | null>(null);
  const [round, setRound] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: views and round say when to load again.
  useEffect(() => {
    if (!token) return;
    let isOpen = true;
    const show = (data?: T) => {
      if (isOpen) setLoaded({ token, path, data });
    };
    request(path)
      .then(async (res) => show(res.ok ? ((await res.json()) as T) : undefined))
      .catch(() => show());
    return () => {
      isOpen = false;
    };
  }, [token, request, path, views, round]);

  const current = loaded?.token === token && loaded.path === path ? loaded : null;
  return {
    data: current?.data,
    failed: current !== null && current.data === undefined,
    reload: useCallback(() => setRound((count) => count + 1), []),
  };
}
