import * as React from "react";

/**
 * Subscribes to a CSS media query and returns whether it currently matches.
 * Uses useSyncExternalStore so the value stays correct through hydration and
 * updates on viewport changes without an effect-driven render pass.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    [query]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  );
}
