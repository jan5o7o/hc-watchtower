// Settings → its first page.
//
// The rail's `settings` section lists *pages*, and today there is one: the
// prompt templates. A bare `/settings` is that section's root, so it lands on
// the row it is the parent of rather than on a page of its own — the same shape
// `/fleet` uses for `/machines`. A second settings page turns this into an index;
// until then a redirect is one fewer page to keep in step with the section.
import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/settings/')({
  beforeLoad: () => {
    throw redirect({ to: '/settings/prompts' });
  },
});
