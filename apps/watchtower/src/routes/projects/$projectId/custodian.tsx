// Project detail — custodian logs tab.
//
// Every question the custodian has answered for this project, newest first. Tabs
// are routes, so this is one line like its neighbours: ProjectsView reads the tab
// from the URL and ProjectDetail renders the logs for it.
import { createFileRoute } from '@tanstack/react-router';
import ProjectsView from '../../../views/ProjectsView';

export const Route = createFileRoute('/projects/$projectId/custodian')({
  component: () => <ProjectsView />,
});
