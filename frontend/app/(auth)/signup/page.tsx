"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordChecklist } from "@/components/auth/password-checklist";
import { useAuth } from "@/context/auth-context";
import { validatePassword } from "@/lib/password-policy";

export default function SignupPage() {
  const router = useRouter();
  const { signUp, isAuthenticated, isLoading: isAuthLoading } = useAuth();

  const [username, setUsername] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isPasswordFocused, setIsPasswordFocused] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (isAuthenticated && !isAuthLoading) {
      router.replace("/dashboard");
    }
  }, [isAuthenticated, isAuthLoading, router]);

  const isConfirmTyped = confirmPassword.length > 0;
  const isPasswordMatch =
    isConfirmTyped && password.length > 0 && password === confirmPassword;
  const isPasswordMismatch = isConfirmTyped && password !== confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const cleanUsername = username.trim();
    if (!cleanUsername) {
      setErrorMsg("Please enter a username.");
      return;
    }

    const cleanEmail = email.trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      setErrorMsg("Please enter a valid email address.");
      return;
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      setErrorMsg(passwordError);
      return;
    }

    if (password !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
      return;
    }

    setIsLoading(true);
    setErrorMsg("");

    try {
      const res = await signUp({
        email: cleanEmail,
        password,
        fullName: cleanUsername,
        companyName: companyName.trim() || undefined,
      });

      if (!res.success) {
        setErrorMsg(
          res.error || "Failed to create account. Please try again."
        );
        setIsLoading(false);
        return;
      }

      if (res.sessionCreated) {
        router.replace("/dashboard");
      } else {
        router.push(`/verify-email?email=${encodeURIComponent(cleanEmail)}`);
      }
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to create account. Please try again."
      );
      setIsLoading(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-md space-y-6 py-2">
      <div className="space-y-1.5 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
            Create your account
          </h1>
          <Badge variant="secondary" className="gap-1">
            <ShieldCheck className="size-3" aria-hidden="true" />
            Verified Portal
          </Badge>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
          Join VectraForge to build managed Knowledge Bases, test RAG pipelines,
          and ship grounded AI APIs.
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

      <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="username">
            Username <span className="text-destructive">*</span>
          </Label>
          <div className="relative">
            <User
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="username"
              name="username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Alex Rivera"
              className="h-9 pl-9"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="companyName">
            Company / Workspace Name{" "}
            <span className="font-normal text-muted-foreground">
              (optional)
            </span>
          </Label>
          <div className="relative">
            <Building2
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="companyName"
              name="companyName"
              type="text"
              autoComplete="organization"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="Acme Corp"
              className="h-9 pl-9"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email">
            Email <span className="text-destructive">*</span>
          </Label>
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
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="h-9 pl-9"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password">
            Password <span className="text-destructive">*</span>
          </Label>
          <div className="relative">
            <Lock
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (errorMsg) setErrorMsg("");
              }}
              onFocus={() => setIsPasswordFocused(true)}
              onBlur={(e) => {
                if (
                  !e.currentTarget.parentElement?.contains(
                    e.relatedTarget as Node
                  )
                ) {
                  setIsPasswordFocused(false);
                }
              }}
              placeholder="Create a strong password"
              aria-describedby={
                isPasswordFocused || password.length > 0
                  ? "password-requirements"
                  : undefined
              }
              className="h-9 pr-9 pl-9"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? (
                <EyeOff className="size-4" aria-hidden="true" />
              ) : (
                <Eye className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
          <PasswordChecklist
            id="password-requirements"
            password={password}
            visible={isPasswordFocused || password.length > 0}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="confirmPassword">
              Confirm Password <span className="text-destructive">*</span>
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
              id="confirmPassword"
              name="confirmPassword"
              type={showConfirmPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (errorMsg) setErrorMsg("");
              }}
              placeholder="Re-enter your password"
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
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              aria-label={
                showConfirmPassword
                  ? "Hide confirm password"
                  : "Show confirm password"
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

        <Button
          type="submit"
          size="lg"
          disabled={isLoading || isPasswordMismatch}
          className="mt-2 w-full"
        >
          {isLoading ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" />
              Setting up your workspace…
            </>
          ) : (
            <>
              Create Account
              <ArrowRight aria-hidden="true" />
            </>
          )}
        </Button>
      </form>

      <div className="border-t border-border pt-4 text-center">
        <p className="text-xs text-muted-foreground">
          Already registered with VectraForge?{" "}
          <Link
            href="/login"
            className="rounded font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
