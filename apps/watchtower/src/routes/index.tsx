// Redirect the root URL to the projects list.
// The route tree still needs a route at `/` for the router to match it, so
// the Navigate component sends the browser straight to the real landing page.
import { createFileRoute, Navigate } from '@tanstack/react-router';

export const Route = createFileRoute('/')({
  component: () => <Navigate to="/projects" />,
});