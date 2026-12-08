"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ServerOff,
  ShieldCheck,
  Trash2,
  WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { validatePassword } from "@/lib/password-policy";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/context/auth-context";
import {
  AUTH_STORAGE_KEYS,
  SESSION_MAX_AGE_DAYS,
  checkAndConsumeJustLoggedOut,
  getRemainingLockoutSeconds,
  resetThrottleState,
} from "@/lib/auth-storage";
import {
  isProductionSupabaseMisconfigured,
  mapAuthException,
  type AuthErrorKind,
} from "@/lib/auth-errors";

function LoginFormContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    signIn,
    isAuthenticated,
    isLoading: isAuthLoading,
    logoutReason,
    resendVerificationOtp,
  } = useAuth();

  const emailParam = searchParams.get("email");
  const initialResetMode =
    searchParams.get("mode") === "reset" ||
    searchParams.get("forgot") === "true";

  const [email, setEmail] = useState(() => emailParam || "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [errorKind, setErrorKind] = useState<AuthErrorKind | null>(null);
  const [isMisconfigured] = useState<boolean>(() =>
    isProductionSupabaseMisconfigured()
  );
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(0);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);

  const redirectUrl = searchParams.get("redirect") || "/dashboard";
  const urlReason = searchParams.get("reason");
  const registered = searchParams.get("registered");
  const verified = searchParams.get("verified");
  const deleted = searchParams.get("deleted");
  const reset = searchParams.get("reset");

  const [isResetMode, setIsResetMode] = useState(initialResetMode);
  const [resetStep, setResetStep] = useState<"email" | "otp" | "password">(
    "email"
  );
  const [resetEmail, setResetEmail] = useState(() =>
    initialResetMode && emailParam ? emailParam : ""
  );
  const [resetDigits, setResetDigits] = useState<string[]>([
    "",
    "",
    "",
    "",
    "",
    "",
  ]);
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [resetConfirmPassword, setResetConfirmPassword] = useState("");
  const [showResetNewPassword, setShowResetNewPassword] = useState(false);
  const [showResetConfirmPassword, setShowResetConfirmPassword] =
    useState(false);
  const [isResetPasswordFocused, setIsResetPasswordFocused] = useState(false);
  const [isResetLoading, setIsResetLoading] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetSuccess, setResetSuccess] = useState("");
  const [resetCooldown, setResetCooldown] = useState(0);
  const [resetSuccessBanner, setResetSuccessBanner] = useState(false);
  const [isResetVerified, setIsResetVerified] = useState(false);

  const resetDigitRefs = useRef<(HTMLInputElement | null)[]>([]);
  const resetPasteTimersRef = useRef<NodeJS.Timeout[]>([]);
  const resetNewPasswordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      resetPasteTimersRef.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (isResetMode && resetStep === "password") {
      const timer = setTimeout(() => {
        resetNewPasswordRef.current?.focus();
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [isResetMode, resetStep]);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const interval = setInterval(() => {
      setResetCooldown((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [resetCooldown]);

  useEffect(() => {
    if (isResetMode && resetStep === "otp") {
      resetDigitRefs.current[0]?.focus();
    }
  }, [isResetMode, resetStep]);

  const handleSendResetOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = resetEmail.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!clean || !emailRegex.test(clean)) {
      setResetError("Please enter a valid email address.");
      return;
    }

    setIsResetLoading(true);
    setResetError("");
    setResetSuccess("");

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(clean);
      if (error) {
        if (error.message?.toLowerCase().includes("rate limit")) {
          setResetError(
            "Too many password reset requests. Please wait a moment before trying again."
          );
        } else {
          setResetError(
            error.message ||
              "Failed to send verification code. Please check your email."
          );
        }
        setIsResetLoading(false);
        return;
      }

      setResetStep("otp");
      setResetCooldown(60);
      setResetSuccess(`Verification code dispatched to ${clean}`);
    } catch (err: unknown) {
      setResetError(
        err instanceof Error
          ? err.message
          : "Failed to initiate password reset."
      );
    } finally {
      setIsResetLoading(false);
    }
  };

  const handleVerifyResetOtp = async (codeOverride?: string) => {
    const code = codeOverride || resetDigits.join("");
    if (code.length < 6) {
      setResetError("Please enter the complete 6-digit verification code.");
      return;
    }

    const clean = resetEmail.trim().toLowerCase();
    if (!clean) {
      setResetError("Email address missing. Please go back to step 1.");
      setResetStep("email");
      return;
    }

    setIsResetLoading(true);
    setResetError("");

    try {
      const { error } = await supabase.auth.verifyOtp({
        email: clean,
        token: code,
        type: "recovery",
      });

      if (error) {
        if (
          error.message?.toLowerCase().includes("expired") ||
          error.message?.toLowerCase().includes("invalid")
        ) {
          setResetError(
            "The code is invalid or has expired. Please verify or request a fresh code."
          );
        } else {
          setResetError(error.message || "Failed to verify code.");
        }
        setIsResetLoading(false);
        return;
      }

      setIsResetVerified(true);
      await new Promise((resolve) => setTimeout(resolve, 380));
      setResetStep("password");
      setIsResetVerified(false);
      setResetSuccess("");
      setResetError("");
    } catch (err: unknown) {
      setResetError(
        err instanceof Error ? err.message : "Verification error occurred."
      );
    } finally {
      setIsResetLoading(false);
    }
  };

  const handleSaveNewPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError("");

    const policyError = validatePassword(resetNewPassword);
    if (policyError) {
      setResetError(policyError);
      return;
    }

    if (resetNewPassword !== resetConfirmPassword) {
      setResetError("Passwords do not match.");
      return;
    }

    setIsResetLoading(true);

    try {
      const { error } = await supabase.auth.updateUser({
        password: resetNewPassword,
      });

      if (error) {
        setResetError(
          error.message || "Failed to update password. Please try again."
        );
        setIsResetLoading(false);
        return;
      }

      try {
        await supabase.auth.signOut();
      } catch {}

      setEmail(resetEmail.trim().toLowerCase());
      setPassword("");
      setIsResetMode(false);
      setResetSuccessBanner(true);
      setTimeout(() => setResetSuccessBanner(false), 8000);
    } catch (err: unknown) {
      setResetError(
        err instanceof Error ? err.message : "Failed to update password."
      );
    } finally {
      setIsResetLoading(false);
    }
  };

  const handleResetDigitChange = (index: number, value: string) => {
    const char = value.slice(-1).replace(/[^0-9]/g, "");
    const newDigits = [...resetDigits];
    newDigits[index] = char;
    setResetDigits(newDigits);
    setResetError("");

    if (char && index < 5) {
      resetDigitRefs.current[index + 1]?.focus();
    }

    if (char && index === 5 && newDigits.every((d) => d.length === 1)) {
      void handleVerifyResetOtp(newDigits.join(""));
    }
  };

  const handleResetKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !resetDigits[index] && index > 0) {
      resetDigitRefs.current[index - 1]?.focus();
    }
  };

  const handleResetPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData
      .getData("text")
      .replace(/[^0-9]/g, "")
      .slice(0, 6);
    if (!pasted) return;

    resetPasteTimersRef.current.forEach(clearTimeout);
    resetPasteTimersRef.current = [];

    setResetError("");
    setResetDigits(["", "", "", "", "", ""]);

    const staggerMs = 70;
    for (let i = 0; i < pasted.length; i++) {
      const timer = setTimeout(() => {
        setResetDigits((prev) => {
          const next = [...prev];
          next[i] = pasted[i];
          return next;
        });
        resetDigitRefs.current[i]?.focus();

        if (i === pasted.length - 1 && pasted.length === 6) {
          const settleTimer = setTimeout(() => {
            void handleVerifyResetOtp(pasted);
          }, 180);
          resetPasteTimersRef.current.push(settleTimer);
        }
      }, i * staggerMs);

      resetPasteTimersRef.current.push(timer);
    }
  };

  useEffect(() => {
    const justLoggedOut = checkAndConsumeJustLoggedOut();
    if (justLoggedOut) return;

    if (isAuthenticated && !isAuthLoading && !logoutReason) {
      router.replace(redirectUrl);
    }
  }, [isAuthenticated, isAuthLoading, logoutReason, router, redirectUrl]);

  const isLockedOut = lockoutSeconds > 0;

  useEffect(() => {
    const syncLockoutFromStorage = () => {
      const remaining = getRemainingLockoutSeconds();
      setLockoutSeconds(remaining);
      if (remaining === 0) {
        setErrorMsg((prevMsg) =>
          prevMsg.includes("temporarily locked") ||
          prevMsg.includes("Too many failed login attempts")
            ? ""
            : prevMsg
        );
        setErrorKind((prevKind) =>
          prevKind === "rate-limited" ? null : prevKind
        );
      }
    };

    syncLockoutFromStorage();

    const handleStorage = (event: StorageEvent) => {
      if (!event.key || event.key === AUTH_STORAGE_KEYS.THROTTLE) {
        syncLockoutFromStorage();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncLockoutFromStorage();
      }
    };

    window.addEventListener("storage", handleStorage);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("storage", handleStorage);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!isLockedOut) return;

    const interval = setInterval(() => {
      const remaining = getRemainingLockoutSeconds();
      if (remaining <= 0) {
        resetThrottleState();
        setLockoutSeconds(0);
        setErrorMsg("");
        setErrorKind(null);
      } else {
        setLockoutSeconds((prev) => (prev === remaining ? prev : remaining));
      }
    }, 250);

    return () => clearInterval(interval);
  }, [isLockedOut]);

  const setFormError = (
    message: string,
    kind: AuthErrorKind | null = "unknown"
  ) => {
    setErrorMsg(message);
    setErrorKind(kind);
  };

  const clearFormError = () => {
    setErrorMsg("");
    setErrorKind(null);
  };

  const validateForm = (): boolean => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setFormError("Please enter your registered email address.", null);
      return false;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmedEmail)) {
      setFormError("Please enter a valid email address.", null);
      return false;
    }
    if (!password) {
      setFormError("Please enter your password.", null);
      return false;
    }
    return true;
  };

  const attemptSignIn = async () => {
    const liveLockout = getRemainingLockoutSeconds();
    if (liveLockout > 0) {
      setLockoutSeconds(liveLockout);
      setFormError(
        `Authentication is temporarily locked. Please wait ${liveLockout} seconds.`,
        "rate-limited"
      );
      return;
    }
    if (lockoutSeconds > 0) {
      setLockoutSeconds(0);
    }

    if (!validateForm()) return;

    setIsSubmitting(true);

    try {
      const res = await signIn(email, password, rememberMe);
      if (!res.success) {
        if (
          res.kind === "email-not-confirmed" ||
          res.error?.toLowerCase().includes("email not confirmed")
        ) {
          const cleanEmail = email.trim().toLowerCase();
          setUnverifiedEmail(cleanEmail);
          clearFormError();
          try {
            await resendVerificationOtp(cleanEmail);
          } catch {}
          router.push(
            `/verify-email?email=${encodeURIComponent(cleanEmail)}&prompt=existing`
          );
          return;
        }
        setUnverifiedEmail(null);
        setFormError(
          res.error || "Invalid email or password.",
          res.kind ?? "unknown"
        );
        const remaining = getRemainingLockoutSeconds();
        if (remaining > 0) {
          setLockoutSeconds(remaining);
        }
      } else {
        clearFormError();
        window.location.href = redirectUrl;
      }
    } catch (err: unknown) {
      const mapped = mapAuthException(err);
      setFormError(mapped.message, mapped.kind);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFormError();
    await attemptSignIn();
  };

  const handleRetry = async () => {
    if (isSubmitting || lockoutSeconds > 0) return;
    clearFormError();
    await attemptSignIn();
  };

  const isOutageError =
    errorKind === "offline" ||
    errorKind === "auth-down" ||
    errorKind === "backend-down";

  const getErrorTitle = (): string => {
    switch (errorKind) {
      case "offline":
        return "You are offline";
      case "auth-down":
        return "Server is offline";
      case "backend-down":
        return "App server is offline";
      case "credentials":
        return "Sign-in failed";
      case "rate-limited":
        return "Too many attempts";
      default:
        return "Sign-in failed";
    }
  };

  const isFormLocked = lockoutSeconds > 0 || isSubmitting;

  return (
    <div className="mx-auto w-full max-w-sm space-y-6">
      {!isResetMode ? (
        <>
          <div className="space-y-1.5 text-left">
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
              Welcome back
            </h1>
            <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
              Sign in to manage Knowledge Bases, test RAG pipelines, and
              configure LLM connections.
            </p>
          </div>

          {deleted ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-xs text-destructive"
            >
              <Trash2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                Your account and all associated data have been permanently
                deleted.
              </span>
            </div>
          ) : null}

          {(reset || resetSuccessBanner) && !deleted && !verified ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-green/25 bg-green-soft p-3 text-xs text-green"
            >
              <ShieldCheck
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>
                Password reset successfully. Please enter your new password to
                sign in.
              </span>
            </div>
          ) : null}

          {verified && !deleted ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-green/25 bg-green-soft p-3 text-xs text-green"
            >
              <ShieldCheck
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>
                Email verified successfully. Please enter your credentials to
                sign in.
              </span>
            </div>
          ) : null}

          {unverifiedEmail && !verified ? (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-lg border border-gold/25 bg-gold-soft p-3 text-xs text-gold"
            >
              <div className="flex items-start gap-2">
                <AlertCircle
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <div>
                  <p className="font-semibold">Email verification required</p>
                  <p className="mt-0.5 text-foreground/80">
                    Your email has not been confirmed yet. Enter the 6-digit
                    code sent to your inbox.
                  </p>
                </div>
              </div>
              <Link
                href={`/verify-email?email=${encodeURIComponent(unverifiedEmail)}`}
                className="inline-flex shrink-0 items-center rounded-md border border-gold/30 bg-background/70 px-2.5 py-1 font-medium whitespace-nowrap text-gold transition-colors hover:bg-background"
              >
                Verify Now →
              </Link>
            </div>
          ) : null}

          {registered && !unverifiedEmail && !verified ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-green/25 bg-green-soft p-3 text-xs text-green"
            >
              <ShieldCheck
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>
                Account created successfully. Please enter your credentials to
                sign in.
              </span>
            </div>
          ) : null}

          {logoutReason ||
          urlReason === "expired" ||
          urlReason === "session_timeout" ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-gold/25 bg-gold-soft p-3 text-xs text-gold"
            >
              <Clock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                {logoutReason ||
                  "Your session key has expired (15-day maximum policy). Please sign in to renew your access."}
              </span>
            </div>
          ) : null}

          {lockoutSeconds > 0 ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-xs text-destructive"
            >
              <Clock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div>
                <span className="block font-semibold">
                  Authentication Throttled
                </span>
                <span className="tabular-nums">
                  Multiple failed attempts detected. Cooldown remaining:{" "}
                  <strong>{lockoutSeconds}s</strong>.
                </span>
              </div>
            </div>
          ) : null}

          {errorMsg && lockoutSeconds === 0 ? (
            <div
              role="alert"
              className={
                errorKind === "offline"
                  ? "flex items-start gap-2.5 rounded-lg border border-gold/25 bg-gold-soft p-3 text-xs text-gold"
                  : "flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-xs text-destructive"
              }
            >
              {errorKind === "offline" ? (
                <WifiOff
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
              ) : isOutageError ? (
                <ServerOff
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
              ) : (
                <AlertCircle
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-snug">{getErrorTitle()}</p>
                <p className="mt-0.5 leading-snug">{errorMsg}</p>
                {isOutageError ? (
                  <button
                    type="button"
                    onClick={handleRetry}
                    disabled={isSubmitting}
                    className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-background disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`size-3 ${isSubmitting ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                    {isSubmitting ? "Retrying…" : "Retry connection"}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {isMisconfigured && !errorMsg && lockoutSeconds === 0 ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-gold/25 bg-gold-soft p-3 text-xs text-gold"
            >
              <ServerOff
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>
                Sign-in service may be misconfigured for this environment. If
                sign-in fails, please contact support.
              </span>
            </div>
          ) : null}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="email">Email Address</Label>
              <div className="relative">
                <Mail
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  disabled={isFormLocked}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="h-9 pl-9"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="password">Password</Label>
                <button
                  type="button"
                  onClick={() => {
                    setResetEmail(email.trim());
                    setResetStep("email");
                    setResetError("");
                    setResetSuccess("");
                    setResetDigits(["", "", "", "", "", ""]);
                    setResetNewPassword("");
                    setResetConfirmPassword("");
                    setIsResetMode(true);
                  }}
                  className="cursor-pointer rounded text-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  disabled={isFormLocked}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="h-9 pr-9 pl-9"
                />
                <button
                  type="button"
                  disabled={isFormLocked}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <EyeOff className="size-4" aria-hidden="true" />
                  ) : (
                    <Eye className="size-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <label className="flex cursor-pointer items-center gap-2 select-none">
                <Checkbox
                  checked={rememberMe}
                  disabled={isFormLocked}
                  onCheckedChange={setRememberMe}
                />
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>Keep me signed in</span>
                  <span className="rounded border border-border bg-muted px-1 py-0.25 text-[10px] tabular-nums">
                    {SESSION_MAX_AGE_DAYS}d
                  </span>
                </span>
              </label>
            </div>

            <Button
              type="submit"
              size="lg"
              disabled={isFormLocked}
              className="w-full"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden="true" />
                  Verifying credentials…
                </>
              ) : lockoutSeconds > 0 ? (
                <>
                  <Clock aria-hidden="true" />
                  <span className="tabular-nums">
                    Locked ({lockoutSeconds}s)
                  </span>
                </>
              ) : (
                <>
                  Sign In to VectraForge
                  <ArrowRight aria-hidden="true" />
                </>
              )}
            </Button>
          </form>

          <div className="border-t border-border pt-4 text-center">
            <p className="text-xs text-muted-foreground">
              Don&apos;t have an account yet?{" "}
              <Link
                href="/signup"
                className="rounded font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                Create an account
              </Link>
            </p>
          </div>
        </>
      ) : (
        <>
          <div className="space-y-1.5 text-left">
            <button
              type="button"
              onClick={() => {
                setIsResetMode(false);
                setResetError("");
                setResetSuccess("");
              }}
              className="mb-1 inline-flex cursor-pointer items-center gap-1.5 rounded text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              <span>Back to Sign In</span>
            </button>
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
              {resetStep === "email" && "Reset Password"}
              {resetStep === "otp" && "Enter Verification Code"}
              {resetStep === "password" && "Create New Password"}
            </h1>
            <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
              {resetStep === "email" &&
                "Enter your registered email address to receive a 6-digit recovery code."}
              {resetStep === "otp" &&
                `Enter the 6-digit verification code sent to ${resetEmail}.`}
              {resetStep === "password" &&
                "Enter a new secure password meeting workspace security policies."}
            </p>
          </div>

          {resetError ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-xs text-destructive"
            >
              <AlertCircle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span className="leading-snug">{resetError}</span>
            </div>
          ) : null}

          {resetSuccess && resetStep !== "password" ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-green/25 bg-green-soft p-3 text-xs text-green"
            >
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span className="leading-snug">{resetSuccess}</span>
            </div>
          ) : null}

          {resetStep === "email" ? (
            <form onSubmit={handleSendResetOtp} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="reset-in-place-email">
                  Registered Email Address
                </Label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    id="reset-in-place-email"
                    type="email"
                    required
                    disabled={isResetLoading}
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="h-9 pl-9"
                  />
                </div>
              </div>

              <Button
                type="submit"
                size="lg"
                disabled={isResetLoading || !resetEmail.trim()}
                className="w-full"
              >
                {isResetLoading ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden="true" />
                    Dispatching 6-Digit Code…
                  </>
                ) : (
                  <>
                    Send Verification Code
                    <ArrowRight aria-hidden="true" />
                  </>
                )}
              </Button>

              <div className="pt-1 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setIsResetMode(false);
                    setResetError("");
                    setResetSuccess("");
                  }}
                  className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                >
                  Cancel and return to sign in
                </button>
              </div>
            </form>
          ) : null}

          {resetStep === "otp" ? (
            <div className="space-y-4">
              <div
                className="flex justify-center gap-2"
                onPaste={handleResetPaste}
              >
                {resetDigits.map((digit, idx) => (
                  <input
                    key={idx}
                    id={`reset-otp-digit-${idx + 1}`}
                    name={`reset_otp_digit_${idx + 1}`}
                    ref={(el) => {
                      resetDigitRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={1}
                    value={digit}
                    disabled={isResetLoading || isResetVerified}
                    aria-label={`Recovery code digit ${idx + 1} of 6`}
                    onChange={(e) =>
                      handleResetDigitChange(idx, e.target.value)
                    }
                    onKeyDown={(e) => handleResetKeyDown(idx, e)}
                    className={`h-12 w-10 rounded-md border text-center text-lg font-semibold tabular-nums transition-[border-color,background-color,color] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 sm:w-11 ${
                      isResetVerified
                        ? "border-green bg-green-soft text-green"
                        : digit
                          ? "border-primary bg-muted/50 text-foreground"
                          : "border-input bg-background text-foreground"
                    }`}
                  />
                ))}
              </div>

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setResetStep("email");
                    setResetError("");
                    setResetSuccess("");
                  }}
                  className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
                >
                  Change email
                </button>

                <button
                  type="button"
                  disabled={
                    isResetLoading || isResetVerified || resetCooldown > 0
                  }
                  onClick={() => void handleSendResetOtp()}
                  className="cursor-pointer text-primary underline-offset-4 hover:underline disabled:opacity-50 disabled:no-underline"
                >
                  {resetCooldown > 0 ? (
                    <span className="tabular-nums">
                      Resend code in {resetCooldown}s
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <RefreshCw className="size-3" aria-hidden="true" />
                      Resend code
                    </span>
                  )}
                </button>
              </div>

              <Button
                type="button"
                size="lg"
                onClick={() => void handleVerifyResetOtp()}
                disabled={
                  isResetLoading ||
                  isResetVerified ||
                  resetDigits.some((d) => !d)
                }
                className="w-full"
              >
                {isResetLoading || isResetVerified ? (
                  <>
                    <Loader2 className="animate-spin" aria-hidden="true" />
                    Verifying Code…
                  </>
                ) : (
                  <>
                    Verify Code
                    <ArrowRight aria-hidden="true" />
                  </>
                )}
              </Button>

              <div className="pt-1 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setIsResetMode(false);
                    setResetError("");
                    setResetSuccess("");
                  }}
                  className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                >
                  Cancel and return to sign in
                </button>
              </div>
            </div>
          ) : null}

          {resetStep === "password"
            ? (() => {
                const isConfirmTyped = resetConfirmPassword.length > 0;
                const isPasswordMatch =
                  isConfirmTyped &&
                  resetNewPassword.length > 0 &&
                  resetNewPassword === resetConfirmPassword;
                const isPasswordMismatch =
                  isConfirmTyped && resetNewPassword !== resetConfirmPassword;

                return (
                  <form
                    onSubmit={handleSaveNewPassword}
                    autoComplete="off"
                    className="space-y-4"
                  >
                    <div
                      className="pointer-events-none sr-only absolute -top-[9999px] -left-[9999px] h-0 w-0 opacity-0"
                      aria-hidden="true"
                      tabIndex={-1}
                    >
                      <input
                        type="text"
                        name="prevent_autofill_username"
                        tabIndex={-1}
                        autoComplete="username"
                        defaultValue=""
                      />
                      <input
                        type="password"
                        name="prevent_autofill_password"
                        tabIndex={-1}
                        autoComplete="current-password"
                        defaultValue=""
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="reset-in-place-new-password">
                        New Password
                      </Label>
                      <div className="relative">
                        <Lock
                          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <Input
                          ref={resetNewPasswordRef}
                          id="reset-in-place-new-password"
                          name="reset_new_password"
                          type={showResetNewPassword ? "text" : "password"}
                          autoComplete="new-password"
                          required
                          disabled={isResetLoading}
                          value={resetNewPassword}
                          onChange={(e) => {
                            setResetNewPassword(e.target.value);
                            if (resetError) setResetError("");
                          }}
                          onFocus={() => setIsResetPasswordFocused(true)}
                          onBlur={() => setIsResetPasswordFocused(false)}
                          placeholder="Enter new strong password"
                          className="h-9 pr-9 pl-9"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShowResetNewPassword(!showResetNewPassword)
                          }
                          className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                          aria-label={
                            showResetNewPassword
                              ? "Hide password"
                              : "Show password"
                          }
                        >
                          {showResetNewPassword ? (
                            <EyeOff className="size-4" aria-hidden="true" />
                          ) : (
                            <Eye className="size-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label htmlFor="reset-in-place-confirm-password">
                          Confirm New Password
                        </Label>
                        {isPasswordMatch ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-green">
                            <CheckCircle2
                              className="size-3"
                              aria-hidden="true"
                            />
                            Passwords match
                          </span>
                        ) : null}
                        {isPasswordMismatch ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-destructive">
                            <AlertCircle
                              className="size-3"
                              aria-hidden="true"
                            />
                            Passwords do not match
                          </span>
                        ) : null}
                      </div>
                      <div className="relative">
                        <Lock
                          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <Input
                          id="reset-in-place-confirm-password"
                          name="reset_confirm_password"
                          type={showResetConfirmPassword ? "text" : "password"}
                          autoComplete="new-password"
                          required
                          disabled={isResetLoading}
                          value={resetConfirmPassword}
                          onChange={(e) => {
                            setResetConfirmPassword(e.target.value);
                            if (resetError) setResetError("");
                          }}
                          placeholder="Confirm your new password"
                          aria-invalid={isPasswordMismatch}
                          className={`h-9 pr-9 pl-9 ${
                            isPasswordMatch
                              ? "border-green/60 focus-visible:border-green"
                              : isPasswordMismatch
                                ? "border-destructive"
                                : ""
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShowResetConfirmPassword(
                              !showResetConfirmPassword
                            )
                          }
                          className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                          aria-label={
                            showResetConfirmPassword
                              ? "Hide password"
                              : "Show password"
                          }
                        >
                          {showResetConfirmPassword ? (
                            <EyeOff className="size-4" aria-hidden="true" />
                          ) : (
                            <Eye className="size-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    <PasswordChecklist
                      id="reset-password-checklist"
                      password={resetNewPassword}
                      visible={
                        isResetPasswordFocused || resetNewPassword.length > 0
                      }
                    />

                    <Button
                      type="submit"
                      size="lg"
                      disabled={
                        isResetLoading ||
                        !resetNewPassword ||
                        !resetConfirmPassword ||
                        isPasswordMismatch
                      }
                      className="w-full"
                    >
                      {isResetLoading ? (
                        <>
                          <Loader2 className="animate-spin" aria-hidden="true" />
                          Updating Password…
                        </>
                      ) : (
                        <>
                          Save New Password &amp; Sign In
                          <ArrowRight aria-hidden="true" />
                        </>
                      )}
                    </Button>

                    <div className="pt-1 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setIsResetMode(false);
                          setResetError("");
                          setResetSuccess("");
                        }}
                        className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                      >
                        Cancel and return to sign in
                      </button>
                    </div>
                  </form>
                );
              })()
            : null}
        </>
      )}
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-sm items-center justify-center p-12">
          <Loader2
            className="size-5 animate-spin text-primary"
            aria-hidden="true"
          />
        </div>
      }
    >
      <LoginFormContent />
    </Suspense>
  );
}
