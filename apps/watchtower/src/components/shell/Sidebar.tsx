// The sidebar body — one implementation, two placements.
//
// The shape follows the kspace shell (which follows the Kargul design): a 240 px
// column of 32 px rows with a 8 px radius, group labels in mono caps, the active
// row a tinted pill rather than an outline, and utilities pinned to the bottom.
//
// Rendered twice on purpose: as the fixed column from `lg` up, and inside the
// left drawer below it. One component means the two never drift.
import type { ReactNode } from 'react';
import { Activity, Archive, ChevronRight, FolderGit2, LayoutGrid, MessagesSquare, ScrollText } from 'lucide-react';
import { Wordmark } from '../Wordmark';
import { SECTIONS, type NavSection } from '../../lib/nav';
import { cn } from '../../lib/utils';
import { SectionLabel } from './SectionLabel';

const ICONS: Record<string, ReactNode> = {
  projects: <FolderGit2 className="h-3.5 w-3.5 shrink-0" />,
  sessions: <MessagesSquare className="h-3.5 w-3.5 shrink-0" />,
  machines: <LayoutGrid className="h-3.5 w-3.5 shrink-0" />,
  archive: <Archive className="h-3.5 w-3.5 shrink-0" />,
  gateway: <Activity className="h-3.5 w-3.5 shrink-0" />,
  prompts: <ScrollText className="h-3.5 w-3.5 shrink-0" />,
};

function NavRow({
  active,
  onClick,
  icon,
  label,
  badge,
}: {
  active: boolean;
  onClick: () => void;
  icon?: ReactNode;
  label: string;
  badge?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        // One height for the rail and the drawer: the drawer used to grow its rows
        // to 40 px, which made the same list read as a different, looser component
        // on a phone. The wide nav is the reference.
        'flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm outline-none transition-colors',
        'focus-visible:ring-2 focus-visible:ring-ring',
        active
          ? 'bg-accent font-medium text-foreground'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
    </button>
  );
}

/**
 * A collapsible group: the mono caps header is the control, not a title above one.
 *
 * Projects grow without bound (every project you ever made) and the sections
 * above them do not — so that one folds and the section rows never do. The old
 * machines group was the other foldable; it was a scope filter for a list that
 * never read it (the machine filter), so it is gone.
 */
function NavGroup({
  id,
  label,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const listId = `nav-group-${id}`;
  return (
    <div className="flex w-full flex-col gap-0.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={listId}
        className="flex h-7 w-full items-center gap-1 rounded-md px-2 text-left text-muted-foreground outline-none transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('h-3 w-3 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <span className="font-mono text-[0.6875rem] uppercase leading-none tracking-wide">{label}</span>
      </button>
      {open ? (
        <div id={listId} className="flex w-full flex-col gap-0.5">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export interface SidebarBodyProps {
  section: string;
  onSection: (id: string) => void;
  /** Finished-and-unseen agents: the one status that wants the operator's eyes. */
  doneCount: number;
  /** Cards waiting on a person: in `review`, or flagged blocked. */
  attention: number;
  /** Projects as navigation: the ones you actually work on, newest first. */
  projects: Array<{ id: string; name: string; live: number; attention: number }>;
  activeProject: string | null;
  onProject: (id: string, name: string) => void;
  /**
   * The rail's collapse control, rendered at the right end of the `workspace`
   * label row. Passed by the rail only — the drawer has its close button in its
   * own header, so the same row must not offer a second way to close it.
   */
  railToggle?: ReactNode;
  /** Which foldable groups are open. Owned by the shell, so the drawer and the
   *  rail do not disagree when a foldable crosses `lg`. */
  groups: { projects: boolean };
  onToggleGroup: (id: 'projects') => void;
  /**
   * Refresh and logout, rendered as the footer row at the bottom of the column.
   * The same node in both placements — the wide rail from `lg` up and the drawer
   * below it — so they cannot drift. The stream state and the appearance trigger
   * are in the site-wide header, at every width, so they are not here.
   */
  utilities?: ReactNode;
  className?: string;
}

export function SidebarBody({
  section,
  onSection,
  doneCount,
  attention,
  projects,
  activeProject,
  onProject,
  groups,
  onToggleGroup,
  utilities,
  railToggle,
  className,
}: SidebarBodyProps) {
  /**
   * One section row, with the badge it can carry.
   *
   * A function rather than a component because both placements of the nav render
   * the same rows from the same list (`SECTIONS`), and a second copy of these
   * badges is how the rail and the drawer start disagreeing about how much work
   * needs a person.
   */
  const sectionRow = (item: NavSection) => (
    <NavRow
      key={item.id}
      active={section === item.id}
      onClick={() => onSection(item.id)}
      icon={ICONS[item.id]}
      label={item.label}
      badge={
        item.id === 'projects' && attention > 0 ? (
          <span
            aria-label={`${attention} ${attention === 1 ? 'card needs' : 'cards need'} a person`}
            title="cards in review or blocked"
            className="shrink-0 rounded-full border border-warning/50 px-1.5 font-mono text-[0.625rem] font-medium state-ink-pending"
          >
            {attention}
          </span>
        ) : item.id === 'sessions' && doneCount > 0 ? (
          <span
            aria-label={`${doneCount} ${doneCount === 1 ? 'agent' : 'agents'} finished and unseen`}
            title="agents finished and unseen"
            className="shrink-0 rounded-full border border-success/50 px-1.5 font-mono text-[0.625rem] font-medium state-ink-running"
          >
            {doneCount}
          </span>
        ) : null
      }
    />
  );

  // Two groups, two placements: the workspace rows are the list of places, and
  // `settings` is its own section above the footer. See `SectionGroup` in
  // `lib/nav.ts` for why.
  const workspaceSections = SECTIONS.filter((item) => item.group === 'workspace');
  const settingsSections = SECTIONS.filter((item) => item.group === 'settings');

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col gap-3 p-3', className)}>
      {/* The list scrolls; the settings section and the footer do not. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto [scrollbar-width:none]">
        <nav aria-label="sections" className="flex w-full flex-col gap-0.5">
          {/* The rail's own collapse control rides this row: it is the top of the
              column that it hides, and it must not appear in the drawer (which has
              its close button in its own header). */}
          <SectionLabel trailing={railToggle}>workspace</SectionLabel>
          {workspaceSections.map(sectionRow)}
        </nav>

        {/* Projects as links, not a tree: the sidebar is the shortest path into
            the thing you are working on, and a project row is that path. The dot
            is "has a live run", the badge is "wants a person". Folded, because
            the list is capped at the recent ones but still grows. */}
        {projects.length > 0 ? (
          <NavGroup
            id="projects"
            label="projects"
            open={groups.projects}
            onToggle={() => onToggleGroup('projects')}
          >
            {projects.slice(0, 8).map((project) => (
              <NavRow
                key={project.id}
                active={activeProject === project.id}
                onClick={() => onProject(project.id, project.name)}
                icon={
                  <span
                    className={cn('dot shrink-0', `dot-${project.live > 0 ? 'up' : 'unknown'}`)}
                    aria-hidden="true"
                  />
                }
                label={project.name}
                badge={
                  project.attention > 0 ? (
                    <span
                      aria-label={`${project.attention} ${project.attention === 1 ? 'card needs' : 'cards need'} a person`}
                      className="shrink-0 rounded-full border border-warning/50 px-1.5 font-mono text-[0.625rem] font-medium state-ink-pending"
                    >
                      {project.attention}
                    </span>
                  ) : null
                }
              />
            ))}
          </NavGroup>
        ) : null}

      </div>

      {/* Configuration, in its own labelled section above the footer: `settings`
          is the section, and the rows under it are its pages (`Prompts` today).
          It is not another place in the workspace — the list above is where the
          fleet *is* — and a settings row that scrolled away under a long project
          list is the one row a person gives up looking for. Same label idiom as
          `workspace`: the mono caps header is the section, not a title above one. */}
      {settingsSections.length > 0 ? (
        <nav aria-label="settings" className="flex w-full shrink-0 flex-col gap-0.5">
          <SectionLabel>settings</SectionLabel>
          {settingsSections.map(sectionRow)}
        </nav>
      ) : null}

      {/* One row, and it never scrolls: the two controls that act on everything.
          The stream state used to lead this row; it is in the header now, so the
          row is controls only, pushed to the right edge. */}
      <div className="flex w-full shrink-0 items-center justify-end gap-1 pt-1">{utilities}</div>
    </div>
  );
}

/**
 * From `lg` up: the static 240 px column, unless the operator hid it. Below `lg`
 * the drawer in `MobileNav` is the navigation, and this is not rendered at all.
 *
 * It has no header row of its own any more. The wordmark and the control that
 * shows and hides this column moved into the site-wide header, which spans the
 * top of the app: a brand row *under* that header was a second title bar at a
 * second height, and its hide button was a second answer to a question the
 * header's burger already answers.
 */
export function Sidebar({
  children,
  open = true,
  railToggle,
  ...body
}: SidebarBodyProps & { children?: ReactNode; open?: boolean; railToggle?: ReactNode }) {
  return (
    <aside
      className={cn(
        'h-full w-60 shrink-0 flex-col overflow-hidden border-r border-border bg-background',
        // Two literals, so Tailwind generates both: `hidden lg:flex` is the rail,
        // `hidden` alone is the same element with no rail.
        open ? 'hidden lg:flex' : 'hidden',
      )}
    >
      {/**
       * The brand is the *rail's*, not the site header's: from `lg` up the logo
       * sits in the column it labels, and the header beside it carries only where
       * you are. The row's height and its rule are the site header's (53 px,
       * hairline bottom), so the line runs across the screen unbroken and the
       * content column's header starts level with this one.
       */}
      <div className="flex h-[var(--site-header-h)] shrink-0 items-center border-b border-border px-3">
        <div className="relative inline-flex items-center gap-1.5 overflow-hidden rounded-md px-1.5 py-1 text-[15px] font-semibold tracking-tight">
          <Wordmark light="run" />
        </div>
      </div>
      <SidebarBody {...body} railToggle={railToggle} />
      {children}
    </aside>
  );
}
