// Project detail — sessions tab.
//
// Renders the ProjectsView component; it reads the current tab from the URL
// and opens the sessions tab on the project page.
import { createFileRoute } from '@tanstack/react-router';
import ProjectsView from '../../../../views/ProjectsView';

export const Route = createFileRoute('/projects/$projectId/sessions/')({
  component: () => <ProjectsView />,
});