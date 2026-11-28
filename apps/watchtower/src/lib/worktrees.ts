// The one key for a project's worktrees.
//
// Its own module so the read, the create and the remove can share it without
// importing each other's hooks — the chat's rule for `['board', …]`, applied to a
// smaller thing. It sits under no prefix on purpose: a worktree is not a card and
// must not be refreshed by a card write.
import type { QueryKey } from '@tanstack/react-query';

export const worktreesKey = (projectId: string): QueryKey => ['worktrees', projectId];
