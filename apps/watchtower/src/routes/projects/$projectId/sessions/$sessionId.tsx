// Project-scoped session chat.
//
// Renders SessionsView which detects the open session from the URL path and
// shows the chat interface in project context.
import { createFileRoute } from '@tanstack/react-router';
import SessionsView from '../../../../views/SessionsView';

export const Route = createFileRoute('/projects/$projectId/sessions/$sessionId')({
  component: () => <SessionsView />,
});