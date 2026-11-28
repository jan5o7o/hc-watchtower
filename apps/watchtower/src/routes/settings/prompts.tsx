// Prompt templates — the words this gateway hands to pi, editable.
import { createFileRoute } from '@tanstack/react-router';
import PromptsView from '../../views/PromptsView';

export const Route = createFileRoute('/settings/prompts')({
  component: () => <PromptsView />,
});
