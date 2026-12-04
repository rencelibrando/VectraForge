"use client";

import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from "react";

type Theme = "system" | "dark" | "light";
type ResolvedTheme = "dark" | "light";

interface ThemeContextType {
  theme: string;
  setTheme: (theme: string) => void;
  resolvedTheme: ResolvedTheme;
  systemTheme: ResolvedTheme;
  themes: string[];
}

const ThemeContext = createContext<ThemeContextType>({
  theme: "light",
  setTheme: () => {},
  resolvedTheme: "light",
  systemTheme: "light",
  themes: ["light", "dark", "system"],
});

export function useTheme() {
  return useContext(ThemeContext);
}

interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
  attribute?: string;
  enableSystem?: boolean;
  disableTransitionOnChange?: boolean;
}

const disableTransitions = () => {
  if (typeof document === "undefined") return () => {};
  const css = document.createElement("style");
  css.setAttribute("type", "text/css");
  css.appendChild(
    document.createTextNode(
      `*,*::before,*::after{-webkit-transition:none!important;-moz-transition:none!important;-o-transition:none!important;-ms-transition:none!important;transition:none!important}`
    )
  );
  document.head.appendChild(css);

  return () => {
    // Force DOM reflow so color changes snap immediately without transition delay
    (() => window.getComputedStyle(document.body))();

    // Re-enable transitions after the repaint completes
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          if (document.head.contains(css)) {
            document.head.removeChild(css);
          }
        } catch {}
      });
    });
  };
};

export function ThemeProvider({
  children,
  defaultTheme = "light",
  storageKey = "theme",
  enableSystem = false,
  disableTransitionOnChange = true,
}: ThemeProviderProps) {
  const [theme, setThemeState] = useState<string>(() => {
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem(storageKey);
        if (stored === "dark" || stored === "light") return stored;
      } catch {}
    }
    return defaultTheme;
  });

  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>("light");


  // Apply theme class and style to documentElement with instant snap
  const applyThemeToDOM = useCallback(
    (targetTheme: ResolvedTheme) => {
      if (typeof document === "undefined") return;
      const root = document.documentElement;
      const isCurrentlyDark = root.classList.contains("dark");
      const isCurrentlyLight = root.classList.contains("light");

      if (
        (targetTheme === "dark" && isCurrentlyDark && !isCurrentlyLight) ||
        (targetTheme === "light" && isCurrentlyLight && !isCurrentlyDark)
      ) {
        return;
      }

      let enableTransitions: (() => void) | null = null;
      if (disableTransitionOnChange) {
        enableTransitions = disableTransitions();
      }

      if (targetTheme === "dark") {
        root.classList.remove("light");
        root.classList.add("dark");
        root.style.colorScheme = "dark";
        root.setAttribute("data-theme", "dark");
      } else {
        root.classList.remove("dark");
        root.classList.add("light");
        root.style.colorScheme = "light";
        root.setAttribute("data-theme", "light");
      }

      if (enableTransitions) {
        enableTransitions();
      }
    },
    [disableTransitionOnChange]
  );

  // Fetch actual OS system theme from host API
  const detectHostSystemTheme = useCallback(async (): Promise<ResolvedTheme> => {
    try {
      const res = await fetch("/api/system-theme").catch(() => null);
      if (res && res.ok) {
        const data = await res.json();
        if (data.systemTheme === "dark" || data.systemTheme === "light") {
          return data.systemTheme as ResolvedTheme;
        }
      }
    } catch {}

    // Fallback to matchMedia
    if (typeof window !== "undefined") {
      const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      return isDark ? "dark" : "light";
    }
    return "dark";
  }, []);

  // Set theme handler
  const setTheme = useCallback(
    (newTheme: string) => {
      setThemeState(newTheme);
      try {
        localStorage.setItem(storageKey, newTheme);
      } catch {}

      if (newTheme === "system") {
        // When user explicitly selects system, immediately sync and apply the actual host theme
        void detectHostSystemTheme().then((activeSysTheme) => {
          setSystemTheme(activeSysTheme);
          applyThemeToDOM(activeSysTheme);
        });
      } else if (newTheme === "dark" || newTheme === "light") {
        applyThemeToDOM(newTheme as ResolvedTheme);
      }
    },
    [storageKey, detectHostSystemTheme, applyThemeToDOM]
  );

  const resolvedTheme: ResolvedTheme = useMemo(() => {
    if (theme === "dark") return "dark";
    if (theme === "light") return "light";
    if (enableSystem) return systemTheme;
    return "light";
  }, [theme, systemTheme, enableSystem]);

  // Initial sync & change listeners
  useEffect(() => {
    const currentStored = (localStorage.getItem(storageKey) as Theme) || theme;
    if (currentStored === "dark") {
      applyThemeToDOM("dark");
    } else if (currentStored === "light") {
      applyThemeToDOM("light");
    } else if (enableSystem) {
      void detectHostSystemTheme().then((activeSysTheme) => {
        setSystemTheme(activeSysTheme);
        applyThemeToDOM(activeSysTheme);
      });
    } else {
      applyThemeToDOM("light");
    }

    if (enableSystem) {
      // Listen to browser prefers-color-scheme changes
      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      const handleMediaChange = (e: MediaQueryListEvent) => {
        const sys = e.matches ? "dark" : "light";
        setSystemTheme(sys);
        const current = localStorage.getItem(storageKey) || "light";
        if (current === "system") {
          applyThemeToDOM(sys);
        }
      };

      if (mediaQuery.addEventListener) {
        mediaQuery.addEventListener("change", handleMediaChange);
      } else {
        mediaQuery.addListener(handleMediaChange);
      }

      // Sync when window regains focus in case OS theme switched while in another window
      const handleFocus = () => {
        void detectHostSystemTheme().then((activeSysTheme) => {
          setSystemTheme(activeSysTheme);
          const current = localStorage.getItem(storageKey) || "light";
          if (current === "system") {
            applyThemeToDOM(activeSysTheme);
          }
        });
      };
      window.addEventListener("focus", handleFocus);

      return () => {
        if (mediaQuery.removeEventListener) {
          mediaQuery.removeEventListener("change", handleMediaChange);
        } else {
          mediaQuery.removeListener(handleMediaChange);
        }
        window.removeEventListener("focus", handleFocus);
      };
    }
  }, [storageKey, theme, enableSystem, applyThemeToDOM, detectHostSystemTheme]);

  // Keep DOM in sync whenever resolvedTheme changes
  useEffect(() => {
    applyThemeToDOM(resolvedTheme);
  }, [resolvedTheme, applyThemeToDOM]);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      resolvedTheme,
      systemTheme,
      themes: ["system", "dark", "light"],
    }),
    [theme, setTheme, resolvedTheme, systemTheme]
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}
