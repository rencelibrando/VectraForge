/**
 * Centralized B2B copy and starter-prompt helpers for VectraForge Playground.
 */

import type { KnowledgeBase } from "@/types/rag-contracts";

export const DEFAULT_STARTER_PROMPTS: string[] = [
  "Summarize the main policies covered in this knowledge base.",
  "What key procedures or requirements should new team members know?",
  "List the important timelines, SLAs, or approval steps mentioned in these documents.",
  "Highlight any exceptions, limits, or compliance rules across the indexed files.",
];

export function getPlaygroundGreeting(options?: {
  firstName?: string | null;
  kbName?: string | null;
  assistantName?: string | null;
}): string {
  const greetingName = options?.firstName?.trim() ? `, ${options.firstName.trim()}` : "";
  const assistant = options?.assistantName?.trim() || "your VectraForge Knowledge Assistant";
  const kbLabel = options?.kbName?.trim()
    ? ` connected to "${options.kbName.trim()}"`
    : "";
  return (
    `Hello${greetingName}! I am ${assistant}${kbLabel}. ` +
    `Ask a question to retrieve grounded excerpts and cited answers from your workspace documents.`
  );
}

export function getStarterPromptsForKb(kb?: KnowledgeBase | null): string[] {
  const configured = kb?.prompt_config?.starter_prompts;
  if (Array.isArray(configured)) {
    const clean = configured.map((item) => item.trim()).filter(Boolean);
    if (clean.length > 0) {
      return clean;
    }
  }
  return DEFAULT_STARTER_PROMPTS;
}

export function getPlaygroundInputPlaceholder(mode: "chat" | "retrieve", kbName?: string): string {
  const target = kbName?.trim() ? kbName.trim() : "your selected Knowledge Base";
  if (mode === "retrieve") {
    return `Test hybrid retrieval scores against ${target}...`;
  }
  return `Ask a question grounded in ${target}...`;
}
