"use client";

import { useState, useRef, useEffect, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { validatePassword } from "@/lib/password-policy";
import { supabase } from "@/lib/supabase";

type ResetStep = "email" | "otp" | "password" | "success";

function ResetPasswordContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialEmail = searchParams.get("email") || "";

  const [step, setStep] = useState<ResetStep>("email");
  const [email, setEmail] = useState(initialEmail);
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isPasswordFocused, setIsPasswordFocused] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [isVerified, setIsVerified] = useState(false);

  const digitRefs = useRef<(HTMLInputElement | null)[]>([]);
  const pasteTimersRef = useRef<NodeJS.Timeout[]>([]);
  const newPasswordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      pasteTimersRef.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (step === "password") {
      const timer = setTimeout(() => {
        newPasswordRef.current?.focus();
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [step]);

  useEffect(() => {
    const checkRecoverySession = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.user) {
        setStep("password");
        if (session.user.email) {
          setEmail(session.user.email);
        }
      }
    };
    void checkRecoverySession();
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = setInterval(() => {
      setResendCooldown((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [resendCooldown]);

  useEffect(() => {
    if (step === "otp") {
      digitRefs.current[0]?.focus();
    }
  }, [step]);

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      setErrorMsg("Please enter a valid email address.");
      return;
    }

    setIsLoading(true);
    setErrorMsg("");
    setSuccessMsg("");

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail);
      if (error) {
        if (error.message?.toLowerCase().includes("rate limit")) {
          setErrorMsg(
            "Too many password reset requests. Please wait a moment before trying again."
          );
        } else {
          setErrorMsg(
            error.message ||
              "Failed to send verification code. Please check your email."
          );
        }
        setIsLoading(false);
        return;
      }

      setStep("otp");
      setResendCooldown(60);
      setSuccessMsg(
        `A 6-digit verification code has been dispatched to ${cleanEmail}`
      );
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to initiate password reset."
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleDigitChange = (index: number, value: string) => {
    const char = value.slice(-1).replace(/[^0-9]/g, "");
    const newDigits = [...digits];
    newDigits[index] = char;
    setDigits(newDigits);
    setErrorMsg("");

    if (char && index < 5) {
      digitRefs.current[index + 1]?.focus();
    }

    if (char && index === 5 && newDigits.every((d) => d.length === 1)) {
      void handleVerifyOtp(newDigits.join(""));
    }
  };

  const handleKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      digitRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData
      .getData("text")
      .replace(/[^0-9]/g, "")
      .slice(0, 6);
    if (!pasted) return;

    pasteTimersRef.current.forEach(clearTimeout);
    pasteTimersRef.current = [];

    setErrorMsg("");
    setDigits(["", "", "", "", "", ""]);

    const staggerMs = 70;
    for (let i = 0; i < pasted.length; i++) {
      const timer = setTimeout(() => {
        setDigits((prev) => {
          const next = [...prev];
          next[i] = pasted[i];
          return next;
        });
        digitRefs.current[i]?.focus();

        if (i === pasted.length - 1 && pasted.length === 6) {
          const settleTimer = setTimeout(() => {
            void handleVerifyOtp(pasted);
          }, 180);
          pasteTimersRef.current.push(settleTimer);
        }
      }, i * staggerMs);

      pasteTimersRef.current.push(timer);
    }
  };

  const handleVerifyOtp = async (codeOverride?: string) => {
    const code = codeOverride || digits.join("");
    if (code.length < 6) {
      setErrorMsg("Please enter the complete 6-digit verification code.");
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setErrorMsg("Email address is missing. Please return to step 1.");
      setStep("email");
      return;
    }

    setIsLoading(true);
    setErrorMsg("");

    try {
      const { error } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: code,
        type: "recovery",
      });

      if (error) {
        if (
          error.message?.toLowerCase().includes("expired") ||
          error.message?.toLowerCase().includes("invalid")
        ) {
          setErrorMsg(
            "The code is invalid or has expired. Please verify or request a fresh code."
          );
        } else {
          setErrorMsg(
            error.message || "Failed to verify code. Please try again."
          );
        }
        setIsLoading(false);
        return;
      }

      setIsVerified(true);
      await new Promise((resolve) => setTimeout(resolve, 380));
      setStep("password");
      setIsVerified(false);
      setSuccessMsg("");
      setErrorMsg("");
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Verification encountered an error."
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    const policyError = validatePassword(newPassword);
    if (policyError) {
      setErrorMsg(policyError);
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
      return;
    }

    setIsLoading(true);

    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        setErrorMsg(
          error.message || "Failed to update password. Please try again."
        );
        setIsLoading(false);
        return;
      }

      try {
        await supabase.auth.signOut();
      } catch {}

      setStep("success");
      setTimeout(() => {
        router.push(
          `/login?reset=true&email=${encodeURIComponent(email.trim().toLowerCase())}`
        );
      }, 1500);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update password."
      );
      setIsLoading(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-sm space-y-6 py-2">
      <div className="space-y-1.5 text-left">
        <Link
          href="/login"
          className="mb-1 inline-flex items-center gap-1.5 rounded text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          <span>Back to Sign In</span>
        </Link>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
          {step === "email" && "Reset Password"}
          {step === "otp" && "Enter Verification Code"}
          {step === "password" && "Create New Password"}
          {step === "success" && "Password Updated"}
        </h1>
        <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
          {step === "email" &&
            "Enter your registered email address to receive a 6-digit recovery code."}
          {step === "otp" &&
            `Enter the 6-digit verification code sent to ${email}.`}
          {step === "password" &&
            "Enter a new secure password meeting workspace security policies."}
          {step === "success" &&
            "Your password has been updated. Redirecting to sign in…"}
        </p>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="leading-snug">{errorMsg}</span>
        </div>
      ) : null}

      {successMsg && step !== "password" && step !== "success" ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-green/25 bg-green-soft p-3 text-xs text-green"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="leading-snug">{successMsg}</span>
        </div>
      ) : null}

      {step === "email" ? (
        <form onSubmit={handleSendOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="reset-email">Email Address</Label>
            <div className="relative">
              <Mail
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="reset-email"
                type="email"
                required
                disabled={isLoading}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="h-9 pl-9"
              />
            </div>
          </div>

          <Button
            type="submit"
            size="lg"
            disabled={isLoading || !email.trim()}
            className="w-full"
          >
            {isLoading ? (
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
        </form>
      ) : null}

      {step === "otp" ? (
        <div className="space-y-4">
          <div className="flex justify-center gap-2" onPaste={handlePaste}>
            {digits.map((digit, idx) => (
              <input
                key={idx}
                id={`recovery-otp-digit-${idx + 1}`}
                name={`recovery_otp_digit_${idx + 1}`}
                ref={(el) => {
                  digitRefs.current[idx] = el;
                }}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={1}
                value={digit}
                disabled={isLoading || isVerified}
                aria-label={`Verification digit ${idx + 1} of 6`}
                onChange={(e) => handleDigitChange(idx, e.target.value)}
                onKeyDown={(e) => handleKeyDown(idx, e)}
                className={`h-12 w-10 rounded-md border text-center text-lg font-semibold tabular-nums transition-[border-color,background-color,color] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 sm:w-11 ${
                  isVerified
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
                setStep("email");
                setErrorMsg("");
                setSuccessMsg("");
              }}
              className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
            >
              Change email
            </button>

            <button
              type="button"
              disabled={isLoading || isVerified || resendCooldown > 0}
              onClick={() => void handleSendOtp()}
              className="cursor-pointer text-primary underline-offset-4 hover:underline disabled:opacity-50 disabled:no-underline"
            >
              {resendCooldown > 0 ? (
                <span className="tabular-nums">
                  Resend code in {resendCooldown}s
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
            onClick={() => void handleVerifyOtp()}
            disabled={isLoading || isVerified || digits.some((d) => !d)}
            className="w-full"
          >
            {isLoading || isVerified ? (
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
        </div>
      ) : null}

      {step === "password"
        ? (() => {
            const isConfirmTyped = confirmPassword.length > 0;
            const isPasswordMatch =
              isConfirmTyped &&
              newPassword.length > 0 &&
              newPassword === confirmPassword;
            const isPasswordMismatch =
              isConfirmTyped && newPassword !== confirmPassword;

            return (
              <form
                onSubmit={handleUpdatePassword}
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
                  <Label htmlFor="new-password">New Password</Label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      ref={newPasswordRef}
                      id="new-password"
                      name="new_password"
                      type={showNewPassword ? "text" : "password"}
                      autoComplete="new-password"
                      required
                      disabled={isLoading}
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (errorMsg) setErrorMsg("");
                      }}
                      onFocus={() => setIsPasswordFocused(true)}
                      onBlur={() => setIsPasswordFocused(false)}
                      placeholder="Enter new strong password"
                      className="h-9 pr-9 pl-9"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword(!showNewPassword)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                      aria-label={
                        showNewPassword ? "Hide password" : "Show password"
                      }
                    >
                      {showNewPassword ? (
                        <EyeOff className="size-4" aria-hidden="true" />
                      ) : (
                        <Eye className="size-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="confirm-password">
                      Confirm New Password
                    </Label>
                    {isPasswordMatch ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-green">
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                        Passwords match
                      </span>
                    ) : null}
                    {isPasswordMismatch ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-destructive">
                        <AlertCircle className="size-3" aria-hidden="true" />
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
                      id="confirm-password"
                      name="confirm_password"
                      type={showConfirmPassword ? "text" : "password"}
                      autoComplete="new-password"
                      required
                      disabled={isLoading}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (errorMsg) setErrorMsg("");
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
                        setShowConfirmPassword(!showConfirmPassword)
                      }
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                      aria-label={
                        showConfirmPassword ? "Hide password" : "Show password"
                      }
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="size-4" aria-hidden="true" />
                      ) : (
                        <Eye className="size-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <PasswordChecklist
                  id="reset-password-checklist"
                  password={newPassword}
                  visible={isPasswordFocused || newPassword.length > 0}
                />

                <Button
                  type="submit"
                  size="lg"
                  disabled={
                    isLoading ||
                    !newPassword ||
                    !confirmPassword ||
                    isPasswordMismatch
                  }
                  className="w-full"
                >
                  {isLoading ? (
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
              </form>
            );
          })()
        : null}

      {step === "success" ? (
        <div className="space-y-4 rounded-lg border border-border bg-card p-6 text-center">
          <div className="mx-auto flex size-11 items-center justify-center rounded-lg border border-green/25 bg-green-soft text-green">
            <ShieldCheck className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-foreground">
              Password Successfully Updated
            </h2>
            <p className="text-xs text-muted-foreground">
              You will be redirected to the sign-in screen shortly…
            </p>
          </div>
          <Button
            onClick={() =>
              router.push(
                `/login?reset=true&email=${encodeURIComponent(email.trim().toLowerCase())}`
              )
            }
          >
            Sign In Now
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default function ResetPasswordPage() {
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
      <ResetPasswordContent />
    </Suspense>
  );
}
