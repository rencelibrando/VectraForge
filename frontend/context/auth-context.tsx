"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
  ReactNode,
} from "react";
import { User, Session } from "@supabase/supabase-js";
import { setActiveAccessToken } from "@/lib/api-client";
import { supabase, getValidSession, signOutUser } from "@/lib/supabase";
import {
  recordSessionLogin,
  isSessionExpired,
  clearAllAuthStorage,
  updateSessionActivity,
  resetThrottleState,
  recordFailedLoginAttempt,
  getRemainingLockoutSeconds,
  consumeLogoutReason,
  saveCachedProfile,
} from "@/lib/auth-storage";
import {
  mapSupabaseSignInError,
  mapAuthException,
  probeServiceHealth,
  refineOutageMessage,
  isOutageKind,
  type AuthErrorKind,
} from "@/lib/auth-errors";
import { apiUrl } from "@/lib/config";

interface AuthResult {
  success: boolean;
  error?: string;
  kind?: AuthErrorKind;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  logoutReason: string | null;
  signIn: (email: string, password: string, rememberMe?: boolean) => Promise<AuthResult>;
  signUp: (payload: {
    email: string;
    password: string;
    fullName: string;
    companyName?: string;
  }) => Promise<{ success: boolean; error?: string; kind?: AuthErrorKind; sessionCreated: boolean }>;
  signOut: (reason?: string) => Promise<void>;
  refreshSession: () => Promise<Session | null>;
  verifyOtp: (email: string, token: string) => Promise<AuthResult>;
  resendVerificationOtp: (email: string) => Promise<AuthResult>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [logoutReason, setLogoutReason] = useState<string | null>(null);
  const periodicCheckRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const heartbeatDelayRef = useRef<number>(30_000);

  const syncSessionState = useCallback((nextSession: Session | null, nextUser: User | null) => {
    const nextToken = nextSession?.access_token ?? null;
    accessTokenRef.current = nextToken;
    setActiveAccessToken(nextToken, nextUser?.id ?? null);
    setSession(nextSession);
    setUser(nextUser);
  }, []);

  // Send lightweight presence heartbeat to backend using ref token (stable identity)
  const sendHeartbeat = useCallback(async (token?: string, statusText = "Active"): Promise<boolean> => {
    const activeToken = token || accessTokenRef.current;
    if (!activeToken) return false;
    try {
      const resp = await fetch(apiUrl("/api/system/heartbeat"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${activeToken}`,
        },
        body: JSON.stringify({ status: statusText }),
      });
      return resp.ok;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    const initAuth = async () => {
      try {
        const reason = consumeLogoutReason();
        if (reason && mounted) setLogoutReason(reason);

        if (isSessionExpired()) {
          await signOutUser("Your 15-day session lifetime has expired. Please sign in again.");
          if (mounted) {
            syncSessionState(null, null);
            setIsLoading(false);
          }
          return;
        }

        const activeSession = await getValidSession();
        if (!mounted) return;
        if (activeSession) {
          if (!activeSession.user.email_confirmed_at) {
            await signOutUser("Please verify your email address to continue.");
            if (mounted) {
              syncSessionState(null, null);
              setIsLoading(false);
            }
            return;
          }
          syncSessionState(activeSession, activeSession.user);
          void sendHeartbeat(activeSession.access_token, "Active");
        } else {
          syncSessionState(null, null);
        }
      } catch (err) {
        console.error("[AuthProvider] Auth initialization error:", err);
        if (mounted) syncSessionState(null, null);
      } finally {
        if (mounted) setIsLoading(false);
      }
    };

    void initAuth();

    // Listen to Supabase auth state changes (sign-in, token refresh, cross-tab sign-out)
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, newSession) => {
      if (!mounted) return;
      if (event === "SIGNED_OUT" || !newSession) {
        syncSessionState(null, null);
        clearAllAuthStorage();
      } else if (
        event === "SIGNED_IN" ||
        event === "TOKEN_REFRESHED" ||
        event === "USER_UPDATED"
      ) {
        if (!newSession.user.email_confirmed_at) {
          await signOutUser("Please verify your email address to continue.");
          syncSessionState(null, null);
          setIsLoading(false);
          return;
        }
        if (isSessionExpired()) {
          await signOutUser("Your 15-day session has expired.");
          syncSessionState(null, null);
          return;
        }
        syncSessionState(newSession, newSession.user);
        updateSessionActivity();
        if (document.visibilityState === "visible") {
          void sendHeartbeat(newSession.access_token, "Active");
        }
      }
      setIsLoading(false);
    });

    // Periodic check (every 5 minutes) to verify 15-day expiration window and active state
    periodicCheckRef.current = setInterval(() => {
      if (isSessionExpired()) {
        void signOutUser("Your 15-day session has expired.");
        syncSessionState(null, null);
      } else {
        updateSessionActivity();
      }
    }, 5 * 60 * 1000);

    // Visibility-aware heartbeat with error backoff (pauses while tab is hidden)
    const scheduleNextHeartbeat = (delayMs: number) => {
      if (!mounted) return;
      if (heartbeatTimerRef.current) clearTimeout(heartbeatTimerRef.current);
      heartbeatTimerRef.current = setTimeout(async () => {
        if (!mounted) return;
        if (document.visibilityState !== "visible" || !accessTokenRef.current) {
          scheduleNextHeartbeat(30_000);
          return;
        }
        const ok = await sendHeartbeat(accessTokenRef.current, "Active");
        heartbeatDelayRef.current = ok
          ? 30_000
          : Math.min(120_000, heartbeatDelayRef.current * 2);
        scheduleNextHeartbeat(heartbeatDelayRef.current);
      }, delayMs);
    };

    scheduleNextHeartbeat(30_000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && accessTokenRef.current) {
        heartbeatDelayRef.current = 30_000;
        void sendHeartbeat(accessTokenRef.current, "Active");
        scheduleNextHeartbeat(30_000);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      mounted = false;
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (periodicCheckRef.current) clearInterval(periodicCheckRef.current);
      if (heartbeatTimerRef.current) clearTimeout(heartbeatTimerRef.current);
    };
  }, [sendHeartbeat, syncSessionState]);

  const signIn = useCallback(async (email: string, password: string, rememberMe = true): Promise<AuthResult> => {
    // Check brute-force lockout
    const lockoutSecs = getRemainingLockoutSeconds();
    if (lockoutSecs > 0) {
      return {
        success: false,
        kind: "rate-limited",
        error: `Too many failed login attempts. For security, please wait ${lockoutSecs} seconds before trying again.`,
      };
    }

    try {
      // Purge any lingering tokens, sessions, or profile caches from previous users
      clearAllAuthStorage();

      const cleanEmail = email.trim().toLowerCase();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (error) {
        const mapped = mapSupabaseSignInError(error);

        // Outages must not count toward brute-force lockout. Refine the
        // message with live health probes (Supabase vs backend-node).
        if (isOutageKind(mapped.kind)) {
          try {
            const health = await probeServiceHealth();
            const refined = refineOutageMessage(health);
            return { success: false, error: refined.message, kind: refined.kind };
          } catch {
            return { success: false, error: mapped.message, kind: mapped.kind };
          }
        }

        const throttle = recordFailedLoginAttempt();
        if (throttle.isLocked) {
          return {
            success: false,
            kind: "rate-limited",
            error: `Too many failed login attempts. For security, your account login is temporarily locked for ${throttle.lockoutSeconds} seconds.`,
          };
        }
        return {
          success: false,
          error: mapped.message,
          kind: mapped.kind,
        };
      }

      // Successful login -> reset lockout counter and record session timestamp
      resetThrottleState();
      recordSessionLogin(cleanEmail, rememberMe);

      syncSessionState(data.session, data.user);
      setLogoutReason(null);

      // Pre-seed clean profile cache strictly bound to this authenticated user
      if (data.user) {
        saveCachedProfile(data.user.id, {
          id: data.user.id,
          email: data.user.email || cleanEmail,
          full_name: data.user.user_metadata?.full_name || "",
          avatar_url: data.user.user_metadata?.avatar_url || data.user.user_metadata?.picture || null,
        });
      }

      return { success: true };
    } catch (err: unknown) {
      const mapped = mapAuthException(err);
      // Outages must not increment the brute-force counter.
      if (isOutageKind(mapped.kind)) {
        try {
          const health = await probeServiceHealth();
          const refined = refineOutageMessage(health);
          return { success: false, error: refined.message, kind: refined.kind };
        } catch {
          return { success: false, error: mapped.message, kind: mapped.kind };
        }
      }
      recordFailedLoginAttempt();
      return {
        success: false,
        error: mapped.message,
        kind: mapped.kind,
      };
    }
  }, [syncSessionState]);

  const signUp = useCallback(async (payload: {
    email: string;
    password: string;
    fullName: string;
    companyName?: string;
  }) => {
    try {
      const cleanEmail = payload.email.trim().toLowerCase();
      const metadata: Record<string, string> = {
        full_name: payload.fullName.trim(),
      };
      if (payload.companyName && payload.companyName.trim()) {
        metadata.company_name = payload.companyName.trim();
      }
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password: payload.password,
        options: {
          data: metadata,
        },
      });

      if (error) {
        const mapped = mapSupabaseSignInError(error);
        return {
          success: false,
          error: mapped.message,
          kind: mapped.kind,
          sessionCreated: false,
        };
      }

      if (data.session) {
        resetThrottleState();
        recordSessionLogin(cleanEmail, true);
        syncSessionState(data.session, data.user);

        // Sync backend profile record
        try {
          const userId = data.user?.id || data.session.user.id;
          if (userId) {
            saveCachedProfile(userId, {
              id: userId,
              full_name: payload.fullName.trim(),
              avatar_url: null,
              email: cleanEmail,
            });
          }

          await fetch(apiUrl("/api/profiles/me"), {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${data.session.access_token}`,
            },
            body: JSON.stringify({
              full_name: payload.fullName.trim(),
            }),
          });
        } catch (syncErr) {
          console.warn("[AuthProvider] Backend profile sync warning:", syncErr);
        }

        return { success: true, sessionCreated: true };
      }

      return { success: true, sessionCreated: false };
    } catch (err: unknown) {
      const mapped = mapAuthException(err);
      return {
        success: false,
        error: mapped.message,
        kind: mapped.kind,
        sessionCreated: false,
      };
    }
  }, [syncSessionState]);

  const signOut = useCallback(async (reason?: string) => {
    setIsLoading(true);
    try {
      const currentToken = accessTokenRef.current;
      if (currentToken) {
        fetch(apiUrl("/api/system/offline"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${currentToken}`,
          },
          keepalive: true,
        }).catch(() => {});
      }
    } catch {}
    await signOutUser(reason);
    syncSessionState(null, null);
    if (reason) setLogoutReason(reason);
    setIsLoading(false);
  }, [syncSessionState]);

  const refreshSession = useCallback(async (): Promise<Session | null> => {
    const valid = await getValidSession();
    if (valid) {
      syncSessionState(valid, valid.user);
      return valid;
    }
    syncSessionState(null, null);
    return null;
  }, [syncSessionState]);

  const verifyOtp = useCallback(async (email: string, token: string): Promise<AuthResult> => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      const cleanToken = token.trim();

      const { error } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanToken,
        type: "signup",
      });

      if (error) {
        const mapped = mapSupabaseSignInError(error);
        return {
          success: false,
          error: mapped.message,
          kind: mapped.kind,
        };
      }

      // Enforce manual sign-in policy: purge newly issued session
      try {
        await supabase.auth.signOut();
      } catch {}
      clearAllAuthStorage();
      syncSessionState(null, null);

      return { success: true };
    } catch (err: unknown) {
      const mapped = mapAuthException(err);
      return {
        success: false,
        error: mapped.message,
        kind: mapped.kind,
      };
    }
  }, [syncSessionState]);

  const resendVerificationOtp = useCallback(async (email: string): Promise<AuthResult> => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: cleanEmail,
      });

      if (error) {
        if (error.message?.toLowerCase().includes("rate limit") || error.code === "over_email_send_rate_limit") {
          return {
            success: false,
            kind: "rate-limited",
            error: "Too many email requests sent. Please check your inbox or spam folder for the code already sent, or wait a minute before requesting another.",
          };
        }
        const mapped = mapSupabaseSignInError(error);
        return {
          success: false,
          error: mapped.message,
          kind: mapped.kind,
        };
      }

      return { success: true };
    } catch (err: unknown) {
      const mapped = mapAuthException(err);
      return {
        success: false,
        error: mapped.message,
        kind: mapped.kind,
      };
    }
  }, []);

  const value = useMemo<AuthContextType>(
    () => ({
      user,
      session,
      token: session?.access_token || null,
      isLoading,
      isAuthenticated: !!session && !!user,
      logoutReason,
      signIn,
      signUp,
      signOut,
      refreshSession,
      verifyOtp,
      resendVerificationOtp,
    }),
    [
      user,
      session,
      isLoading,
      logoutReason,
      signIn,
      signUp,
      signOut,
      refreshSession,
      verifyOtp,
      resendVerificationOtp,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
