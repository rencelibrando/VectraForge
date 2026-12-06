export interface HistorySessionSummary {
  id: string;
  title: string;
  created_at: string;
  kb_name?: string | null;
  llm_connection_name?: string | null;
}

export const TIME_GROUP_ORDER = [
  "Today",
  "Yesterday",
  "Past 7 Days",
  "Earlier This Month",
  "Older Archives",
] as const;

export function formatRelativeTime(
  dateString: string,
  nowMs: number = Date.now()
): string {
  const date = new Date(dateString);
  const diffMs = nowMs - date.getTime();
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function getTimeGroup(
  dateString: string,
  now: Date = new Date()
): (typeof TIME_GROUP_ORDER)[number] {
  const date = new Date(dateString);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const itemDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.floor(
    (today.getTime() - itemDate.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays <= 7) return "Past 7 Days";
  if (diffDays <= 30) return "Earlier This Month";
  return "Older Archives";
}

export function filterAndSortSessions<T extends HistorySessionSummary>(
  sessions: readonly T[],
  searchQuery: string
): T[] {
  let list = [...sessions];
  const trimmed = searchQuery.trim().toLowerCase();
  if (trimmed) {
    list = list.filter(
      (s) =>
        s.title.toLowerCase().includes(trimmed) ||
        (Boolean(s.kb_name) && String(s.kb_name).toLowerCase().includes(trimmed)) ||
        (Boolean(s.llm_connection_name) &&
          String(s.llm_connection_name).toLowerCase().includes(trimmed))
    );
  }
  list.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
  return list;
}

export function groupSessionsByTime<T extends HistorySessionSummary>(
  sessions: readonly T[],
  now: Date = new Date()
): Record<string, T[]> {
  const groups: Record<string, T[]> = {};
  for (const item of sessions) {
    const group = getTimeGroup(item.created_at, now);
    if (!groups[group]) groups[group] = [];
    groups[group].push(item);
  }
  return groups;
}
