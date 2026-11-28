// Project list — the landing page.
//
// Renders the ProjectsView component with no project selected, showing the
// full list of projects from the lens.
import { createFileRoute } from '@tanstack/react-router';
import ProjectsView from '../../views/ProjectsView';

export const Route = createFileRoute('/projects/')({
  component: () => <ProjectsView />,
});