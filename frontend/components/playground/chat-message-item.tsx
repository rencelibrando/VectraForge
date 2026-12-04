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
}

export const ChatMessageItem = React.memo(function ChatMessageItem({
  msg,
  isSelected,
  statusMessage,
  onSelectTurn,
  onOpenSources,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);
  const isUser = msg.role === "user";
  const citationsCount = msg.citations?.length ?? 0;

  return (
    <div className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser && (
        <div className="w-7 h-7 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
          <Bot className="w-4 h-4" />
        </div>
      )}

      <div
        onClick={() => {
          if (!isUser) onSelectTurn(msg.id);
        }}
        className={`max-w-[85%] rounded-2xl px-4 py-3 space-y-2 transition-colors ${
          isUser
            ? "bg-primary text-primary-foreground"
            : `bg-muted/30 border ${
                isSelected ? "border-primary/50" : "border-border/70"
              } cursor-pointer`
        }`}
      >
        {isUser ? (
          <p className="text-xs sm:text-sm whitespace-pre-wrap leading-relaxed">
            {msg.content}
          </p>
        ) : (
          <>
            {msg.isStreaming && !msg.content && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                <span>{statusMessage || "Running RAG pipeline..."}</span>
              </div>
            )}

            {msg.content && (
              <div className="prose prose-sm dark:prose-invert max-w-none text-xs sm:text-[13.5px] leading-relaxed">
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
                  {msg.content}
                </ReactMarkdown>
              </div>
            )}

            {msg.error && (
              <p className="text-xs text-destructive flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {msg.error}
              </p>
            )}

            {!msg.isStreaming && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/50 text-[10px] text-muted-foreground">
                <div className="flex flex-wrap items-center gap-1.5">
                  {citationsCount > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenSources(msg.id);
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-primary/10 text-primary px-2 py-0.5 font-medium hover:bg-primary/20 cursor-pointer"
                    >
                      <BookOpen className="w-3 h-3" />
                      {citationsCount} {citationsCount === 1 ? "Source" : "Sources"}
                    </button>
                  )}

                  {msg.rag_analytics?.grounding_score !== null &&
                    msg.rag_analytics?.grounding_score !== undefined && (
                      <Badge
                        variant="outline"
                        className={
                          msg.rag_analytics.grounding_status === "grounded"
                            ? "text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                            : "text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                        }
                      >
                        Grounding {msg.rag_analytics.grounding_score.toFixed(0)}%
                      </Badge>
                    )}

                  {msg.rag_analytics?.abstained && (
                    <Badge
                      variant="outline"
                      className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                    >
                      Abstained
                    </Badge>
                  )}

                  {msg.rag_analytics?.failover_used && (
                    <Badge variant="outline" className="text-[10px]">
                      Fallback LLM
                    </Badge>
                  )}

                  {msg.rag_analytics?.pii_redacted && (
                    <Badge variant="outline" className="text-[10px]">
                      PII Redacted
                    </Badge>
                  )}

                  {msg.rag_analytics && (
                    <span className="font-mono">
                      {msg.rag_analytics.latency_ms}ms ·{" "}
                      {msg.rag_analytics.input_tokens + msg.rag_analytics.output_tokens} tok
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    try {
                      await navigator.clipboard.writeText(msg.content);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    } catch {}
                  }}
                  className="inline-flex items-center gap-1 hover:text-foreground cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-500" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {isUser && (
        <div className="w-7 h-7 rounded-xl bg-muted text-foreground flex items-center justify-center shrink-0 mt-0.5">
          <User className="w-4 h-4" />
        </div>
      )}
    </div>
  );
});
