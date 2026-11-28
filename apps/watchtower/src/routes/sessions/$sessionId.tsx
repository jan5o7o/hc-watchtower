// Direct session chat (no project context).
//
// Renders SessionsView which detects the open session from the URL path and
// shows the chat interface.
import { createFileRoute } from '@tanstack/react-router';
import SessionsView from '../../views/SessionsView';

export const Route = createFileRoute('/sessions/$sessionId')({
  component: () => <SessionsView />,
});