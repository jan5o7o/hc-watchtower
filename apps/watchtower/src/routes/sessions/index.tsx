// Global sessions index — lists all sessions.
//
// Renders SessionsView with no open session, showing every session: the list is
// not scoped by a machine (the sidebar's filter never reached it, and is gone).
// The compose form is the one thing here that reads the URL, and it does so
// through `ctxMachine`.
import { createFileRoute } from '@tanstack/react-router';
import SessionsView from '../../views/SessionsView';

export const Route = createFileRoute('/sessions/')({
  component: () => <SessionsView />,
});