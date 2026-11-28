// Project detail — details tab.
//
// The index route is the sessions page now (the tab bar leads with Sessions),
// so the settings-shaped Details view gets its own path. Tabs are routes, so
// this is one line each.
import { createFileRoute } from '@tanstack/react-router';
import ProjectsView from '../../../views/ProjectsView';

export const Route = createFileRoute('/projects/$projectId/details')({
  component: () => <ProjectsView />,
});
