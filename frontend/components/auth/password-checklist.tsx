"use client";

import { Check, X } from "lucide-react";
import {
  PASSWORD_RULES,
  getPasswordStrength,
} from "@/lib/password-policy";

const STRENGTH_COLORS = [
  "bg-border",
  "bg-destructive",
  "bg-gold",
  "bg-green/80",
  "bg-green",
];

interface PasswordChecklistProps {
  password: string;
  id?: string;
  visible?: boolean;
}

export function PasswordChecklist({
  password,
  id,
  visible = true,
}: PasswordChecklistProps) {
  const { score, label } = getPasswordStrength(password);

  return (
    <div
      id={id}
      aria-live="polite"
      className={`grid transition-[grid-template-rows,opacity,margin] duration-200 ease-in-out ${
        visible
          ? "mt-2 grid-rows-[1fr] opacity-100"
          : "pointer-events-none mt-0 grid-rows-[0fr] opacity-0"
      }`}
    >
      <div className="overflow-hidden">
        <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-2.5">
          <div className="flex items-center gap-2">
            <div className="flex flex-1 gap-1" aria-hidden="true">
              {[1, 2, 3, 4].map((segment) => (
                <div
                  key={segment}
                  className={`h-1 flex-1 rounded-full transition-colors duration-200 ${
                    score >= segment ? STRENGTH_COLORS[score] : "bg-border"
                  }`}
                />
              ))}
            </div>
            <span className="w-12 text-right text-[10px] font-semibold text-muted-foreground">
              {label}
            </span>
          </div>
          <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2">
            {PASSWORD_RULES.map((rule) => {
              const met = rule.test(password);
              return (
                <li
                  key={rule.id}
                  className={`flex items-center gap-1.5 text-[11px] transition-colors ${
                    met ? "text-green" : "text-muted-foreground"
                  }`}
                >
                  {met ? (
                    <Check className="size-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <X className="size-3 shrink-0" aria-hidden="true" />
                  )}
                  <span>{rule.label}</span>
                  <span className="sr-only">
                    {met ? "(met)" : "(not met)"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
