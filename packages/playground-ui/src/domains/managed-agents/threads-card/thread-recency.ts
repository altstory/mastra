import { t as studioT } from '@/lib/i18n';
export type ThreadRecencyFilter = 'any' | 'day' | 'week' | 'month';

export const THREAD_RECENCY = [
  { value: 'any', label: studioT('Any time') },
  { value: 'day', label: studioT('Past 24 hours') },
  { value: 'week', label: studioT('Past 7 days') },
  { value: 'month', label: studioT('Past 30 days') },
] as const;

const DAYS: Record<Exclude<ThreadRecencyFilter, 'any'>, number> = { day: 1, week: 7, month: 30 };

/** Whether a thread updated at `updatedAt` falls inside the picked window. */
export function updatedWithin({
  updatedAt,
  recency,
  now = Date.now(),
}: {
  updatedAt: Date;
  recency: ThreadRecencyFilter;
  now?: number;
}) {
  if (recency === 'any') return true;
  return now - updatedAt.getTime() <= DAYS[recency] * 24 * 60 * 60 * 1000;
}
