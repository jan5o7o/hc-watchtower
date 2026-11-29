// The sections, in the order the sidebar shows them.
//
// Projects first, deliberately: the store is the entry point to the work,
// and a session is normally something you start *from* a project. The direct
// sessions that do not belong to one are still first-class, just second.
//
// **`group` is where a row is drawn, not what it is.** `workspace` sections are
// the places the fleet is: they are the list under `workspace` in the rail, and
// they fold (projects) with the work they name. `settings` is configuration, not
// a place — it changes what the other rows do — so its rows are drawn in a
// labelled section of their own above the footer, one tap from anywhere and never
// scrolled away under a long project list.
//
// **The settings section lists pages, not one page called Settings.** Today
// there is one (`Prompts`), and the section label says `settings`; a second
// arrives as another row rather than as a second item inside a page called
// settings. That is why `id` and `to` are separate: the row's id is its identity
// in the shell (`/settings/prompts` → `prompts`), and `to` is where it goes.
export type SectionGroup = 'workspace' | 'settings';

export interface NavSection {
  id: string;
  label: string;
  /** The page the row opens. A row is never `/${id}` by convention any more. */
  to: string;
  group: SectionGroup;
}

export const SECTIONS: NavSection[] = [
  { id: 'projects', label: 'Projects', to: '/projects', group: 'workspace' },
  { id: 'sessions', label: 'Sessions', to: '/sessions', group: 'workspace' },
  { id: 'machines', label: 'Machines', to: '/machines', group: 'workspace' },
  { id: 'archive', label: 'Archive', to: '/archive', group: 'workspace' },
  { id: 'gateway', label: 'Gateway', to: '/gateway', group: 'workspace' },
  { id: 'prompts', label: 'Prompts', to: '/settings/prompts', group: 'settings' },
];

export function sectionLabel(id: string): string {
  return SECTIONS.find((s) => s.id === id)?.label ?? 'projects';
}

/** Where a section row goes. Unknown ids fall back to the projects index. */
export function sectionPath(id: string): string {
  return SECTIONS.find((s) => s.id === id)?.to ?? '/projects';
}
