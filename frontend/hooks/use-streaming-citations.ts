import { useEffect, useRef, useState } from "react";

export interface UseStreamingCitationsResult<T> {
  visibleCitations: T[];
  visibleCount: number;
  totalCount: number;
  isStreamingCitations: boolean;
}

/**
 * Staggers citation reveal one by one while the assistant streams a reply.
 */
export function useStreamingCitations<T = unknown>(
  citations: T[],
  isStreaming: boolean,
  intervalMs = 240
): UseStreamingCitationsResult<T> {
  const [revealedCount, setRevealedCount] = useState<number>(() =>
    isStreaming ? 0 : citations.length
  );
  const streamIdRef = useRef<number>(0);

  useEffect(() => {
    if (!isStreaming || citations.length === 0) {
      return;
    }

    const currentStreamId = ++streamIdRef.current;
    const startTimer = setTimeout(() => {
      if (streamIdRef.current !== currentStreamId) return;
      setRevealedCount((prev) => Math.max(prev, Math.min(1, citations.length)));
    }, 0);

    const timer = setInterval(() => {
      if (streamIdRef.current !== currentStreamId) {
        clearInterval(timer);
        return;
      }

      setRevealedCount((prev) => {
        const next = Math.min(citations.length, prev + 1);
        if (next >= citations.length) {
          clearInterval(timer);
        }
        return next;
      });
    }, intervalMs);

    return () => {
      clearTimeout(startTimer);
      clearInterval(timer);
    };
  }, [citations.length, isStreaming, intervalMs]);

  const effectiveCount = isStreaming
    ? Math.min(revealedCount, citations.length)
    : citations.length;

  return {
    visibleCitations: citations.slice(0, effectiveCount),
    visibleCount: effectiveCount,
    totalCount: citations.length,
    isStreamingCitations: isStreaming && effectiveCount < citations.length,
  };
}
