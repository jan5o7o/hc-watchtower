// Project detail — board tab.
//
// The index route is the project's *details* now (the settings-shaped page), so
// the board gets its own path. Tabs are routes, so this is one line each.
import { createFileRoute } from '@tanstack/react-router';
import ProjectsView from '../../../views/ProjectsView';

export const Route = createFileRoute('/projects/$projectId/board')({
  component: () => <ProjectsView />,
});
