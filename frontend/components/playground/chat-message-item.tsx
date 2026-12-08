"use client";

import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  Copy,
  FlaskConical,
  Loader2,
  User,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { PlaygroundMessage } from "@/context/chat-context";

const REMARK_PLUGINS = [remarkGfm];

interface ChatMessageItemProps {
  msg: PlaygroundMessage;
  isSelected: boolean;
  statusMessage: string | null;
  onSelectTurn: (msgId: string) => void;
  onOpenSources: (msgId: string) => void;
  onSaveToEval?: (msg: PlaygroundMessage) => void;
}

export const ChatMessageItem = React.memo(function ChatMessageItem({
  msg,
  isSelected,
  statusMessage,
  onSelectTurn,
  onOpenSources,
  onSaveToEval,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const isUser = msg.role === "user";
  const citationsCount = msg.citations?.length ?? 0;

  return (
    <div className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser ? (
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-foreground">
          <Bot className="size-3.5" aria-hidden="true" />
        </div>
      ) : null}

      <div
        className={`max-w-[88%] space-y-2 rounded-lg px-3.5 py-2.5 transition-colors ${
          isUser
            ? "bg-primary text-primary-foreground"
            : `border bg-card ${
                isSelected ? "border-primary/60" : "border-border"
              }`
        }`}
      >
        {isUser ? (
          <p className="text-xs leading-relaxed whitespace-pre-wrap sm:text-[13px]">
            {msg.content}
          </p>
        ) : (
          <>
            {msg.isStreaming && !msg.content ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2
                  className="size-3.5 animate-spin text-primary"
                  aria-hidden="true"
                />
                <span>{statusMessage || "Running RAG pipeline…"}</span>
              </div>
            ) : null}

            {msg.content ? (
              <div className="prose prose-sm dark:prose-invert max-w-none text-xs leading-relaxed sm:text-[13.5px]">
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                  {msg.content}
                </ReactMarkdown>
              </div>
            ) : null}

            {msg.error ? (
              <p className="flex items-center gap-1.5 text-xs text-destructive">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                {msg.error}
              </p>
            ) : null}

            {!msg.isStreaming ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                <div className="flex flex-wrap items-center gap-1.5">
                  {citationsCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectTurn(msg.id);
                        onOpenSources(msg.id);
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    >
                      <BookOpen className="size-3" aria-hidden="true" />
                      {citationsCount}{" "}
                      {citationsCount === 1 ? "Source" : "Sources"}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectTurn(msg.id)}
                    className={`inline-flex cursor-pointer items-center rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none ${
                      isSelected
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    }`}
                  >
                    {isSelected ? "Selected" : "Inspect"}
                  </button>

                  {msg.rag_analytics?.grounding_score !== null &&
                  msg.rag_analytics?.grounding_score !== undefined ? (
                    <Badge
                      variant={
                        msg.rag_analytics.grounding_status === "grounded"
                          ? "success"
                          : "warning"
                      }
                      className="text-[10px] tabular-nums"
                    >
                      Grounding {msg.rag_analytics.grounding_score.toFixed(0)}%
                    </Badge>
                  ) : null}

                  {msg.rag_analytics?.abstained ? (
                    <Badge variant="warning" className="text-[10px]">
                      Abstained
                    </Badge>
                  ) : null}

                  {msg.rag_analytics?.failover_used ? (
                    <Badge variant="outline" className="text-[10px]">
                      Fallback LLM
                    </Badge>
                  ) : null}

                  {msg.rag_analytics?.pii_redacted ? (
                    <Badge variant="outline" className="text-[10px]">
                      PII Redacted
                    </Badge>
                  ) : null}

                  {msg.rag_analytics ? (
                    <span className="font-mono text-[10px] tabular-nums">
                      {msg.rag_analytics.latency_ms}ms ·{" "}
                      {msg.rag_analytics.input_tokens +
                        msg.rag_analytics.output_tokens}{" "}
                      tok
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-2.5">
                  {onSaveToEval ? (
                    <button
                      type="button"
                      onClick={() => onSaveToEval(msg)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded text-[11px] transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    >
                      <FlaskConical className="size-3" aria-hidden="true" />
                      Save to Eval
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(msg.content);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      } catch {}
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded text-[11px] transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    {copied ? (
                      <>
                        <Check
                          className="size-3 text-green"
                          aria-hidden="true"
                        />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {isUser ? (
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-foreground">
          <User className="size-3.5" aria-hidden="true" />
        </div>
      ) : null}
    </div>
  );
});
