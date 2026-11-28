// Fleet → machines redirect.
//
// The old /fleet route now redirects to /machines, which serves the real
// machine → terminal model. Keeping this file lets old links and bookmarks
// survive.
import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/fleet')({
  beforeLoad: () => {
    throw redirect({ to: '/machines' });
  },
});