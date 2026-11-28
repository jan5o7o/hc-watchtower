// Slash commands: the registry, and the parser.
//
// Two layers, decided by who can actually execute a command:
//
//   app  the browser runs it — it needs UI (a picker, a tab) or an existing
//        endpoint, so parsing has to happen where the UI lives. No prompt is sent.
//   pi   forwarded verbatim as the prompt text. pi's own commands work this way
//        already, because `agent prompt` writes the text and the Enter atomically.
//
// Unknown commands are forwarded rather than refused: pi may support something
// this list has never heard of, and a wrong guess costs a turn while a refusal
// costs a feature.

export type CommandLayer = 'app' | 'pi';

export interface SlashCommand {
  name: string;
  /** Argument hint shown in the palette, e.g. `<id>`. */
  args?: string;
  summary: string;
  layer: CommandLayer;
}

/** The palette's contents, in the order they are offered. */
/**
 * The palette's contents: app commands first (they need UI, so the browser runs
 * them), then pi's own, generated from pi's `docs/slash-commands.md` so the list
 * and the descriptions come from pi rather than from guesses about what it
 * supports.
 */
export const COMMANDS: SlashCommand[] = [
  { name: 'model', summary: 'pick a model for this session', layer: 'app' },
  { name: 'cancel', summary: 'interrupt the running turn (Escape)', layer: 'app' },
  { name: 'close', summary: 'close this session’s workspace', layer: 'app' },
  { name: 'refresh', summary: 're-read the transcript now', layer: 'app' },
  { name: 'settings', summary: 'Open settings', layer: 'pi' },
  { name: 'model', args: '[provider/model]', summary: 'Select a model', layer: 'pi' },
  { name: 'thinking', args: '[level]', summary: 'Set the thinking level', layer: 'pi' },
  { name: 'scoped-models', summary: 'Configure the models used by interactive cycling', layer: 'pi' },
  { name: 'login', args: '[provider]', summary: 'Add provider authentication', layer: 'pi' },
  { name: 'logout', summary: 'Remove provider authentication', layer: 'pi' },
  { name: 'llama', summary: 'Manage models on the configured llama.cpp router', layer: 'pi' },
  { name: 'new', summary: 'Start a new session', layer: 'pi' },
  { name: 'resume', summary: 'Switch to another saved session', layer: 'pi' },
  { name: 'name', args: '[name]', summary: 'Set the session display name, or show the current name when omitted', layer: 'pi' },
  { name: 'session', summary: 'Show current session information and statistics', layer: 'pi' },
  { name: 'tree', summary: 'Navigate the session tree', layer: 'pi' },
  { name: 'fork', summary: 'Create a new session from an earlier user message', layer: 'pi' },
  { name: 'clone', summary: 'Duplicate the current session at its current position', layer: 'pi' },
  { name: 'compact', args: '[instructions]', summary: 'Compact the current context, optionally with custom instructions', layer: 'pi' },
  { name: 'copy', summary: 'Copy the last assistant message', layer: 'pi' },
  { name: 'export', args: '[path]', summary: 'Export the session as HTML or JSONL', layer: 'pi' },
  { name: 'share', summary: 'Upload the session and return a viewer link', layer: 'pi' },
  { name: 'bug', args: '[description]', summary: 'Prepare a private bug report for the Pi developers', layer: 'pi' },
  { name: 'trust', summary: 'Save a project trust decision for future Pi processes', layer: 'pi' },
  { name: 'reload', summary: 'Reload keybindings, extensions, skills, templates, themes, and context files', layer: 'pi' },
  { name: 'hotkeys', summary: 'Show active keyboard shortcuts', layer: 'pi' },
  { name: 'changelog', summary: 'Show changelog entries', layer: 'pi' },
  { name: 'quit', summary: 'Quit Pi', layer: 'pi' },
];

export interface ParsedCommand {
  name: string;
  args: string;
  /** True when the text starts with `//` — send the literal text instead. */
  escaped: boolean;
}

/**
 * Reads a leading slash command. Returns null for ordinary prose, which includes
 * any text where the slash is not the first character of the message.
 */
export function parseSlashCommand(value: string): ParsedCommand | null {
  const text = value.trimStart();
  if (!text.startsWith('/')) return null;
  if (text.startsWith('//')) return { name: '', args: text.slice(1), escaped: true };
  if (text.includes('\n')) return null; // a slash inside multi-line prose is prose
  // The name is optional: a bare `/` is the trigger that opens the palette, and
  // requiring a letter after it meant the list stayed empty until you guessed a
  // command — the opposite of what a palette is for.
  const match = /^\/([a-zA-Z][\w-]*)?\s*(.*)$/.exec(text);
  if (!match) return null;
  // `match[1]` is undefined for a bare `/`: the palette's trigger. Reading it
  // without a fallback threw during render and took the whole panel down with it.
  return { name: (match[1] ?? '').toLowerCase(), args: match[2].trim(), escaped: false };
}

/** Palette entries matching what has been typed so far, app commands first. */
export function matchCommands(input: string): SlashCommand[] {
  const parsed = parseSlashCommand(input);
  if (!parsed || parsed.escaped) return [];
  const needle = parsed.name.toLowerCase();
  const hasArgs = parsed.args.length > 0;
  const matching = COMMANDS.filter((command) => command.name.startsWith(needle));
  // Once arguments are being typed, only the no-argument app command is
  // ambiguous with pi's own — prefer the forwarding one there.
  return hasArgs
    ? matching.filter((command) => command.layer === 'pi' || command.args)
    : matching;
}

/** The app command to run for this input, or null to forward it to pi. */
export function appCommandFor(input: string): { command: SlashCommand; args: string } | null {
  const parsed = parseSlashCommand(input);
  if (!parsed || parsed.escaped) return null;
  // With arguments, prefer pi's own handling (e.g. `/model openrouter/free`).
  if (parsed.args) return null;
  const command = COMMANDS.find((c) => c.name === parsed.name && c.layer === 'app');
  return command ? { command, args: parsed.args } : null;
}
