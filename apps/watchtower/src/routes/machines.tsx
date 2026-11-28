// Machines view — the real fleet: machines → terminals.
//
// Renders MachinesView; replaces the old FleetView's synthetic hierarchy.
import { createFileRoute } from '@tanstack/react-router';
import MachinesView from '../views/MachinesView';

export const Route = createFileRoute('/machines')({
  component: () => <MachinesView />,
});