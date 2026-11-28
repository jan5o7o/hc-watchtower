// The archive — cards that have left the board.
//
// A global page, not a project tab: archiving is a fact about time, and the
// question this page answers ("what did we finish, and when") spans projects.
// The project a row belongs to travels on the row, and opening one goes to that
// project's board.
import { createFileRoute } from '@tanstack/react-router';
import ArchiveView from '../views/ArchiveView';

export const Route = createFileRoute('/archive')({
  component: () => <ArchiveView />,
});
