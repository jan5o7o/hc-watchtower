// Project detail — sessions tab (index route for a project).
//
// Renders the project page on the sessions tab, which is the default when
// navigating to a project: the tab bar leads with Sessions and the work lives
// there. Details keeps its own path (`/projects/$projectId/details`) so the
// index can be the sessions page without stealing that tab's URL. The machine
// filter and compose context arrive as search params.
import { createFileRoute } from '@tanstack/react-router';
import ProjectDetailView from '../../../views/ProjectsView';

export const Route = createFileRoute('/projects/$projectId/')({
  component: () => <ProjectDetailView />,
});