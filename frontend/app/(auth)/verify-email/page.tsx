"use client";

import { useState, useRef, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/auth-context";

function VerifyEmailContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialEmail = searchParams.get("email") || "";
  const promptType = searchParams.get("prompt");

  const {
    verifyOtp,
    resendVerificationOtp,
    isAuthenticated,
    isLoading: isAuthLoading,
  } = useAuth();
  const [email] = useState(initialEmail);
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isVerifiedSuccess, setIsVerifiedSuccess] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(60);
  const [isResending, setIsResending] = useState(false);

  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const pasteTimersRef = useRef<NodeJS.Timeout[]>([]);

  useEffect(() => {
    return () => {
      pasteTimersRef.current.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (!isAuthLoading && isAuthenticated) {
      router.replace("/dashboard");
    }
  }, [isAuthLoading, isAuthenticated, router]);

  useEffect(() => {
    inputRefs.current[0]?.focus();
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = setInterval(() => {
      setResendCooldown((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [resendCooldown]);

  const handleDigitChange = (index: number, value: string) => {
    const char = value.slice(-1).replace(/[^0-9]/g, "");
    const newDigits = [...digits];
    newDigits[index] = char;
    setDigits(newDigits);
    setErrorMsg("");

    if (char && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }

    if (char && index === 5 && newDigits.every((d) => d.length === 1)) {
      void triggerVerification(newDigits.join(""));
    }
  };

  const handleKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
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
        inputRefs.current[i]?.focus();

        if (i === pasted.length - 1 && pasted.length === 6) {
          const settleTimer = setTimeout(() => {
            void triggerVerification(pasted);
          }, 180);
          pasteTimersRef.current.push(settleTimer);
        }
      }, i * staggerMs);

      pasteTimersRef.current.push(timer);
    }
  };

  const triggerVerification = async (codeString?: string) => {
    const code = codeString || digits.join("");
    if (code.length < 6) {
      setErrorMsg("Please enter the complete 6-digit verification code.");
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setErrorMsg("Please provide your registered email address.");
      return;
    }

    setIsVerifying(true);
    setErrorMsg("");
    setSuccessMsg("");

    const res = await verifyOtp(cleanEmail, code);
    setIsVerifying(false);

    if (!res.success) {
      setErrorMsg(
        res.error ||
          "Invalid or expired verification code. Please check and try again."
      );
      return;
    }

    setIsVerifiedSuccess(true);
    setSuccessMsg("Email verified. Redirecting to sign in…");
    setTimeout(() => {
      router.replace(
        `/login?verified=true&email=${encodeURIComponent(cleanEmail)}`
      );
    }, 1200);
  };

  const handleResend = async () => {
    if (resendCooldown > 0 || isResending) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setErrorMsg(
        "Please enter your email address to receive a verification code."
      );
      return;
    }

    setIsResending(true);
    setErrorMsg("");
    setSuccessMsg("");

    const res = await resendVerificationOtp(cleanEmail);
    setIsResending(false);

    if (res.success) {
      setSuccessMsg(
        "A new 6-digit verification code has been dispatched to your email."
      );
      setResendCooldown(60);
      setDigits(["", "", "", "", "", ""]);
      inputRefs.current[0]?.focus();
    } else {
      setErrorMsg(
        res.error ||
          "Failed to resend verification code. Please try again shortly."
      );
    }
  };

  return (
    <div className="mx-auto w-full max-w-sm space-y-6 py-2">
      <div className="space-y-1.5 text-left">
        <div className="mb-2 flex size-9 items-center justify-center rounded-md border border-border bg-muted text-foreground">
          <KeyRound className="size-4" aria-hidden="true" />
        </div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
          Enter Verification Code
        </h1>
        <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
          Enter the 6-digit confirmation code sent to{" "}
          {email ? (
            <span className="font-medium text-foreground">{email}</span>
          ) : (
            "your email"
          )}{" "}
          to verify your account.
        </p>

        {promptType === "existing" ? (
          <div
            role="status"
            className="mt-3 flex items-start gap-2.5 rounded-lg border border-gold/25 bg-gold-soft p-3 text-left text-xs text-gold"
          >
            <ShieldCheck
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            <span>
              <strong>Verification required:</strong> A fresh 6-digit code has
              been sent to your email. Enter it below to continue.
            </span>
          </div>
        ) : null}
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

      {successMsg ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-green/25 bg-green-soft p-3 text-xs text-green"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="leading-snug">{successMsg}</span>
        </div>
      ) : null}

      <div className="space-y-5">
        <div className="flex justify-center gap-2" onPaste={handlePaste}>
          {digits.map((digit, idx) => (
            <input
              key={idx}
              id={`verify-otp-digit-${idx + 1}`}
              name={`verify_otp_digit_${idx + 1}`}
              ref={(el) => {
                inputRefs.current[idx] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={1}
              value={digit}
              disabled={isVerifying || isVerifiedSuccess}
              aria-label={`Confirmation digit ${idx + 1} of 6`}
              onChange={(e) => handleDigitChange(idx, e.target.value)}
              onKeyDown={(e) => handleKeyDown(idx, e)}
              className={`h-12 w-10 rounded-md border text-center text-lg font-semibold tabular-nums transition-[border-color,background-color,color] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 sm:w-11 ${
                isVerifiedSuccess
                  ? "border-green bg-green-soft text-green"
                  : digit
                    ? "border-primary bg-muted/50 text-foreground"
                    : "border-input bg-background text-foreground"
              }`}
            />
          ))}
        </div>

        <Button
          type="button"
          size="lg"
          onClick={() => void triggerVerification()}
          disabled={
            isVerifying || isVerifiedSuccess || digits.some((d) => !d)
          }
          className="w-full"
        >
          {isVerifying || isVerifiedSuccess ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" />
              {isVerifiedSuccess
                ? "Verified! Redirecting…"
                : "Verifying Code…"}
            </>
          ) : (
            <>
              Verify &amp; Enter VectraForge
              <ArrowRight aria-hidden="true" />
            </>
          )}
        </Button>

        <div className="flex items-center justify-between border-t border-border pt-3 text-xs">
          <span className="text-muted-foreground">
            Didn&apos;t receive the email?
          </span>
          <button
            type="button"
            onClick={() => void handleResend()}
            disabled={resendCooldown > 0 || isResending}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 disabled:no-underline"
          >
            {isResending ? (
              <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
            ) : null}
            <span className="tabular-nums">
              {resendCooldown > 0
                ? `Resend in ${resendCooldown}s`
                : "Resend Code"}
            </span>
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-border pt-4 text-xs text-muted-foreground">
        <Link
          href="/signup"
          className="inline-flex items-center gap-1 rounded transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <ArrowLeft className="size-3" aria-hidden="true" />
          Back to Registration
        </Link>
        <Link
          href="/login"
          className="rounded font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          Already verified? Sign In
        </Link>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-sm flex-col items-center justify-center gap-3 py-12">
          <Loader2
            className="size-5 animate-spin text-primary"
            aria-hidden="true"
          />
          <p className="text-xs text-muted-foreground">
            Loading verification portal…
          </p>
        </div>
      }
    >
      <VerifyEmailContent />
    </Suspense>
  );
}
