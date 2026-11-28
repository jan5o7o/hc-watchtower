// Project detail — workspaces tab.
//
// Renders the ProjectsView component; it reads the current tab from the URL
// and opens the workspaces tab on the project page.
import { createFileRoute } from '@tanstack/react-router';
import ProjectsView from '../../../views/ProjectsView';

export const Route = createFileRoute('/projects/$projectId/workspaces')({
  component: () => <ProjectsView />,
});