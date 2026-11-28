// One tab bar for "which of these rows", used by both indexes.
//
// The projects list and the sessions list answer the same question — what is
// moving, what has gone quiet, what has been put away — so they answer it with
// the same control, the same words and the same counts. Two copies would drift,
// and a reader who learned the tabs on one page would be misled by the other.
//
// The row itself is `TabBar` (36 px, a 2 px underline, `role="tab"`), which the
// project page and the session chat use too: this file only decides *which three*
// tabs and what each one holds. The selection is the caller's state — it is not
// in the URL, exactly like the tabs inside a project.
import { Archive, Clock, Zap, type LucideIcon } from 'lucide-react';
import { BUCKETS, BUCKET_LABEL, type Bucket } from '../lib/activity';
import TabBar, { type TabItem } from './TabBar';

const ICON: Record<Bucket, LucideIcon> = {
  active: Zap,
  stale: Clock,
  archived: Archive,
};

const TITLE: Record<Bucket, (noun: string) => string> = {
  active: (noun) => `${noun}s with activity in the last five days, newest first`,
  stale: (noun) => `${noun}s nobody has touched in five days`,
  archived: (noun) => `${noun}s put away — they still exist, and can be restored`,
};

/** What an empty tab means, in the words of the thing it holds. */
export interface EmptyTabCopy {
  active: string;
  stale: string;
  archived: string;
}

export interface StatusTabsProps {
  value: Bucket;
  onChange: (next: Bucket) => void;
  /**
   * How many rows are in each tab. `null` while the read is in flight: a `0` is
   * a claim about the world, and it is the wrong one for a screen that has not
   * been told anything yet.
   */
  counts: Record<Bucket, number> | null;
  /** Names the thing in the bar, e.g. "project" — used in each tab's tooltip. */
  noun: string;
  label: string;
}

export default function StatusTabs({ value, onChange, counts, noun, label }: StatusTabsProps) {
  // Three activity buckets, in the shared order, each with its own icon —
  // the sessions index adds two more to the same row from its own list.
  const items: TabItem[] = BUCKETS.map((bucket) => ({
    id: bucket,
    label: BUCKET_LABEL[bucket],
    icon: ICON[bucket],
    count: counts?.[bucket] ?? null,
    title: TITLE[bucket](noun),
  }));

  return <TabBar label={label} items={items} value={value} onChange={(id) => onChange(id as Bucket)} className="mb-3" />;
}
