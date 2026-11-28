# Vendored smoothui.dev components

These files are **verbatim copies** of the smoothui.dev registry items listed below, fetched on
2026-10-12. **Do not hand-edit them** — the only permitted delta from upstream is the import-path
adaptation recorded in the last column. To change a component, re-fetch it from the registry and
re-apply that adaptation.

**Licence: MIT** — smoothui.dev is `github.com/educlopez/smoothui`
(verified 2026-11-21). MIT requires the copyright and permission notice to travel
with copies of the code, so it is recorded in the repo's attribution file rather
than repeated here.

| Component | Registry URL | Fetch date | Declared dependencies | Files written | Non-`cn` import path rewritten |
|---|---|---|---|---|---|
| file-tree | https://smoothui.dev/r/file-tree.json | 2026-10-12 | `motion`, `lucide-react` (+ registry: tokens) | `file-tree.tsx` | — |
| animated-list | https://smoothui.dev/r/animated-list.json | 2026-10-12 | `motion` | `animated-list.tsx` | — |
| notification-badge | https://smoothui.dev/r/notification-badge.json | 2026-10-12 | `motion` (+ registry: tokens) | `notification-badge.tsx` | — |
| dialog | https://smoothui.dev/r/dialog.json | 2026-10-12 | `lucide-react`, `motion`, `radix-ui` (+ registry: `alert-dialog`, `dialog`) | `dialog.tsx` | `@/components/ui/alert-dialog` → `./alert-dialog`; `@/components/ui/dialog` → `./dialog` |
| searchable-dropdown | https://smoothui.dev/r/searchable-dropdown.json | 2026-10-12 | `motion`, `lucide-react` (+ registry: tokens) | ~~`searchable-dropdown.tsx`~~ — **removed 2026-11-14** | — |
| skeleton-loader | https://smoothui.dev/r/skeleton-loader.json | 2026-10-12 | none | `skeleton-loader.tsx` | — |
| glass-card | https://smoothui.dev/r/glass-card.json | 2026-10-12 | `motion` | `glass-card.tsx` | — |
| theme-toggle | https://smoothui.dev/r/theme-toggle.json | 2026-10-12 | `motion`, `lucide-react` | `theme-toggle.tsx` | — |
| ai-message | https://smoothui.dev/r/ai-message.json | 2026-10-12 | `lucide-react`, `motion` | `ai-message.tsx` | — |
| ai-reasoning | https://smoothui.dev/r/ai-reasoning.json | 2026-10-12 | `lucide-react`, `motion` | `ai-reasoning.tsx` | — |
| ai-sources | https://smoothui.dev/r/ai-sources.json | 2026-10-12 | `lucide-react`, `motion` | `ai-sources.tsx` | — |
| ai-tool-call | https://smoothui.dev/r/ai-tool-call.json | 2026-10-12 | `lucide-react`, `motion` | `ai-tool-call.tsx` | — |
| ai-conversation | https://smoothui.dev/r/ai-conversation.json | 2026-10-12 | `lucide-react`, `motion` | `ai-conversation.tsx` | — |
| ai-prompt-input **(not vendored)** | https://smoothui.dev/r/ai-prompt-input.json | 2026-10-12 | `lucide-react`, `motion` (+ registry: `ai-core`) | — dropped 2026-11-21 | — |

Every item above also required the shared shadcn alias rewrite
`@/lib/utils` → `../../lib/utils` (present in all items except `searchable-dropdown.tsx`, which is
gone — see below; all six
`ai-*` items have it).

## Dropped, not parked: `dialog.tsx` and `ai-prompt-input.tsx`

Both were once kept under `vendor/smoothui-pending/` — outside `tsconfig.json`'s
`include` — because neither could be compiled here. **That directory was deleted on
2026-11-21**, before the public release: a parked copy of someone else's code is
still a copy of someone else's code, and it served nothing. The reasons below are
kept because they are why these two components are not vendored, and they will be
needed again if either is wanted.

**`dialog.tsx`** — upstream imports twelve shadcn base primitives from
`@/components/ui/alert-dialog` and `@/components/ui/dialog` and re-exports them.
Those are shadcn registry items (declared in `registryDependencies`), not smoothui
ones, and they are not vendored; rewriting to relative paths also produced a
**self-import**, since the vendored file already occupied
`src/components/ui/dialog.tsx`. To adopt it: vendor the two shadcn primitives, add
their radix dependencies, and land it as `smoothui-dialog.tsx`.

**`ai-prompt-input.tsx`** — upstream declares
`registryDependencies: ["https://smoothui.dev/r/ai-core.json"]` and imports
`../ai-core` (shared `AIState` types, `AI_STATE_MOTION` presets, amplitude hooks).
Placed at `src/components/ui/ai-prompt-input.tsx` it fails typecheck with
`TS2307: Cannot find module '../ai-core'`. To adopt it: vendor `ai-core` (its
registry item declares only `motion`) at `src/components/ui/ai-core.tsx` and
rewrite `../ai-core` → `./ai-core` for this repo's flat layout.

## Theme tokens (`registryDependencies: https://smoothui.dev/r/tokens.json`)

`file-tree`, `notification-badge` and `searchable-dropdown` declare the smoothui tokens theme.
That item carries `cssVars` (light + dark `--smooth-*`, `--amber-*`, `--blue-*`, `--green-*`,
`--red-*` tokens) and no files; it is applied to the global stylesheet, which another workstream
owns. No component in this batch declared a non-empty `css` object, so no `registry-css.css` was
written.

None of the six `ai-*` items fetched for the chat view declared a non-empty `css` object either,
so no `registry-css.css` was written for that batch. None needed a new npm package: all six declare
only `lucide-react` and `motion`, both already installed.


## Removed: `searchable-dropdown.tsx` (2026-11-14)

The copy was deleted, not edited, so nothing here is a hand-modified vendored file.

It had one caller — the session composer's machine field — and one defect that the
copy could not fix through its documented props: **the selection lives in the
component's own state and there is no controlled prop**, so a machine chosen *for*
the form (`ctxMachine` from a project's start-session link or a worktree row's
"start a session" button) left the trigger reading `machine`. The POST went to the
right host while the form claimed no machine was chosen — the worst kind of lie,
because it is invisible until a session lands somewhere unexpected.

The replacement is a native `<select>` in `SessionsView`, which is what the card's
start form and the worktree form already use, for 2–4 machines. It is the same
lesson this project records about lists that open on focus and close on blur, and it
costs one keyboard-reachable control instead of a portal, a focus trap and a
`pointer-events` dance.
