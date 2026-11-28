// The prompts, and the two things that can silently break them.
//
// The first is the **template**. A card's brief is composed from the card and the
// run, and the one optional line is the branch: a card started on its default
// branch must not be told to "work on branch ." — a sentence about nothing — and
// a card *with* a branch must still be told. So the drop rule is pinned here.
//
// The second is **the database**. What a person edits on `/settings` is what the
// next custodian question and the next started card are sent, and a default that
// a save did not replace (or a reset that did not come back) is a page that lies
// about the words in flight. These run against the scratch cache that
// `tests/preload.ts` points `WATCHTOWER_DATA` at, never a live instance.
import { beforeEach, describe, expect, test } from 'bun:test';
import {
  PROMPTS,
  cardBrief,
  listPrompts,
  placeholdersIn,
  presetQuestion,
  promptBody,
  promptDef,
  promptView,
  renderTemplate,
  resetPrompt,
  savePrompt,
  sessionBrief,
  validatePromptBody,
} from './prompts';
import { db } from './db';

const clear = () => db.run('DELETE FROM prompt');

beforeEach(clear);

describe('the catalog', () => {
  test('every prompt has a unique id and a body', () => {
    const ids = PROMPTS.map((prompt) => prompt.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const prompt of PROMPTS) {
      expect(prompt.defaultBody.trim().length).toBeGreaterThan(0);
      expect(prompt.maxChars).toBeGreaterThan(200);
    }
  });

  test('the four pi-facing prompts are all here', () => {
    expect(PROMPTS.map((prompt) => prompt.id).sort()).toEqual([
      'custodian.next',
      'custodian.stale',
      'custodian.state',
      'custodian.system',
      'session.brief',
      'task.brief',
    ]);
  });

  test('both agent-facing briefs teach the card sentinel the parser reads', () => {
    // `proposalsOf` in board.ts matches this shape. A default that stopped
    // saying it would leave every agent unable to file a card, silently — an
    // agent that was never told the format cannot be blamed for not using it.
    for (const id of ['task.brief', 'session.brief']) {
      const body = promptDef(id)!.defaultBody;
      expect(body).toContain('CARD: ');
      expect(body).toContain('::');
      // ...and that no card is the agent's to move.
      expect(body).toContain('never move');
    }
  });

  test('the session brief carries the project it is about', () => {
    const def = promptDef('session.brief')!;
    expect(def.group).toBe('run');
    expect(def.placeholders).toEqual(['project']);
    expect(def.required).toEqual(['project']);
    expect(sessionBrief('The Brut')).toContain('watchtower project "The Brut"');
    // A session linked to a project id without a name still gets the rules: the
    // intro line goes, the board paragraph stays.
    const unnamed = sessionBrief(null);
    expect(unnamed).not.toContain('watchtower project');
    expect(unnamed).toContain('CARD: ');
  });

  test('the default brief keeps the claim the board reads', () => {
    // `handoffOf` in board.ts looks for this exact line; a default without it
    // leaves every run's card in `doing` for a person to drag.
    expect(promptDef('task.brief')!.defaultBody).toContain('HANDOFF: review');
    expect(promptDef('task.brief')!.required).toContain('acceptance');
  });
});

describe('renderTemplate', () => {
  const values = { title: 'fix the login redirect', brief: 'only the web app', acceptance: 'bun test web', branch: '' };

  test('fills the run facts in', () => {
    const out = renderTemplate('{{title}}\n\n{{brief}}\n\nDone when this passes: `{{acceptance}}`', values);
    expect(out).toBe('fix the login redirect\n\nonly the web app\n\nDone when this passes: `bun test web`');
  });

  test('drops a line whose placeholder is empty, rather than a sentence about nothing', () => {
    const out = renderTemplate('one\nWork on branch {{branch}}. Commit there.\ntwo', values);
    expect(out).toBe('one\ntwo');
    expect(out).not.toContain('branch .');
  });

  test('keeps the branch line when there is a branch', () => {
    const out = renderTemplate('one\nWork on branch {{branch}}. Commit there.\ntwo', {
      ...values,
      branch: 'card/login',
    });
    expect(out).toContain('Work on branch card/login. Commit there.');
  });

  test('substitutes in one pass, so a value cannot smuggle another placeholder', () => {
    const out = renderTemplate('{{title}}\n{{brief}}', { title: '{{brief}}', brief: 'real brief' });
    expect(out).toBe('{{brief}}\nreal brief');
  });

  test('collapses the empty lanes a dropped label leaves behind', () => {
    const out = renderTemplate('a\n\n\n{{branch}}\n\n\nb', { branch: '' });
    expect(out).toBe('a\n\nb');
  });

  test('the shipped brief renders with and without a branch', () => {
    const plain = renderTemplate(promptBody('task.brief'), {
      ...values,
      cwd: '/home/you/worktrees/watchtower/settings-4a39',
    });
    const branched = renderTemplate(promptBody('task.brief'), {
      ...values,
      branch: 'card/x',
      cwd: '/home/you/worktrees/watchtower/settings-4a39',
    });
    expect(plain).toContain('Done when this passes: `bun test web`');
    expect(plain).not.toContain('Work on branch');
    expect(plain.trimEnd().endsWith('it never moves it to done.')).toBe(true);
    expect(branched).toContain('Work on branch card/x.');
    // A dropped line must not change the shape of the rest.
    expect(branched.split('\n').length).toBe(plain.split('\n').length + 1);
  });
});

describe('placeholdersIn', () => {
  test('names each token once, in order', () => {
    expect(placeholdersIn('{{title}} {{ brief }} {{TITLE}}')).toEqual(['title', 'brief']);
  });

  test('a plain prompt may carry braces nobody meant as tokens', () => {
    expect(placeholdersIn('use {curly} braces')).toEqual([]);
  });
});

describe('validatePromptBody', () => {
  const system = promptDef('custodian.system')!;
  const brief = promptDef('task.brief')!;

  test('an empty or whitespace-only prompt is refused', () => {
    expect(validatePromptBody(system, '   \n ')?.error).toBe('prompt_required');
  });

  test('a prompt over the cap is refused, with its own numbers', () => {
    const tooLong = validatePromptBody(system, 'x'.repeat(system.maxChars + 1));
    expect(tooLong?.error).toBe('prompt_too_long');
    expect(tooLong?.status).toBe(413);
  });

  test('a template may not invent a placeholder', () => {
    expect(validatePromptBody(brief, '{{titel}}: {{brief}} {{acceptance}}')?.error).toBe('unknown_placeholder');
  });

  test('a template may not drop the done test or the title', () => {
    expect(validatePromptBody(brief, '{{title}}\n\n{{brief}}\n\nno test')?.error).toBe('missing_placeholder');
    expect(validatePromptBody(brief, '{{brief}}\n{{acceptance}}')?.detail).toContain('{{title}}');
  });

  test('a plain prompt is not placeholder-checked', () => {
    expect(validatePromptBody(system, 'say {whatever} you like')).toBeNull();
  });
});

describe('the edit is one row', () => {
  test('a prompt with no row is the build default', () => {
    const view = promptView('task.brief')!;
    expect(view.overridden).toBe(false);
    expect(view.body).toBe(view.defaultBody);
    expect(view.updatedAt).toBeNull();
    expect(promptBody('task.brief')).toBe(view.defaultBody);
  });

  test('saving replaces what the callers send, and survives a re-read', () => {
    const result = savePrompt('custodian.state', 'Where are we, in one paragraph?');
    expect(result.ok).toBe(true);
    expect(promptBody('custodian.state')).toBe('Where are we, in one paragraph?');
    const view = listPrompts().find((prompt) => prompt.id === 'custodian.state')!;
    expect(view.overridden).toBe(true);
    expect(view.body).toBe('Where are we, in one paragraph?');
    expect(typeof view.updatedAt).toBe('number');
  });

  test('a refusal writes nothing', () => {
    expect(savePrompt('custodian.system', '   ').ok).toBe(false);
    expect(savePrompt('nope.nope', 'text').ok).toBe(false);
    expect(promptBody('custodian.system')).toBe(promptDef('custodian.system')!.defaultBody);
    expect(listPrompts().every((prompt) => !prompt.overridden)).toBe(true);
  });

  test('reset drops the edit, and an id that was never edited resets anyway', () => {
    savePrompt('custodian.next', 'Propose one card.');
    expect(promptBody('custodian.next')).toBe('Propose one card.');
    const back = resetPrompt('custodian.next')!;
    expect(back.overridden).toBe(false);
    expect(back.body).toBe(promptDef('custodian.next')!.defaultBody);
    expect(promptBody('custodian.next')).toBe(promptDef('custodian.next')!.defaultBody);
    expect(resetPrompt('custodian.next')!.overridden).toBe(false);
    expect(resetPrompt('made.up')).toBeNull();
  });

  test("saving the build's own text is a reset, not an edit", () => {
    const def = promptDef('custodian.stale')!;
    savePrompt('custodian.stale', 'something else entirely');
    const result = savePrompt('custodian.stale', `  ${def.defaultBody}\n`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.prompt.overridden).toBe(false);
      expect(result.prompt.body).toBe(def.defaultBody);
    }
  });

  test('an edit is trimmed, and line endings are normalised', () => {
    savePrompt('custodian.system', '  line one\r\nline two  ');
    expect(promptBody('custodian.system')).toBe('line one\nline two');
  });
});

describe('the two callers read the table', () => {
  const task = {
    title: 'wire the settings page',
    brief: 'only the prompts route',
    acceptance: 'bun test prompts',
    branch: null,
    cwd: '/home/you/worktrees/watchtower/settings-4a39',
  };

  test('a started card gets this build’s brief, with its own facts in it', () => {
    const brief = cardBrief(task);
    expect(brief).toContain('wire the settings page');
    expect(brief).toContain('only the prompts route');
    expect(brief).toContain('Done when this passes: `bun test prompts`');
    expect(brief).toContain('HANDOFF: review');
    expect(brief).not.toContain('Work on branch');
    // The run's own directory is named, and only that one is work — a project can
    // have several checkouts on one machine now.
    expect(brief).toContain('Work only in `/home/you/worktrees/watchtower/settings-4a39`');
    // No preview on this checkout: the line is dropped rather than left as a
    // sentence about nothing.
    expect(brief).not.toContain('This change is served at');
  });

  test('a preview URL is handed to the agent, and dropped when there is none', () => {
    const withPreview = cardBrief({ ...task, preview: 'https://watchtower.example.com:8444' });
    expect(withPreview).toContain('This change is served at https://watchtower.example.com:8444');
    expect(cardBrief({ ...task, preview: null })).not.toContain('This change is served at');
  });

  test('a project session is told by its own prompt, and an edit is what it sends', () => {
    expect(sessionBrief('The Brut')).toContain('The Brut');
    savePrompt('session.brief', 'PROJECT: {{project}} — propose with CARD:');
    expect(sessionBrief('The Brut')).toBe('PROJECT: The Brut — propose with CARD:');
    resetPrompt('session.brief');
    expect(sessionBrief('The Brut')).toContain('watchtower project "The Brut"');
  });

  test('and an edited brief is what the next start sends', () => {
    savePrompt('task.brief', 'CARD {{title}} in {{cwd}}\n\n{{brief}}\n\nPROVE IT: {{acceptance}}');
    expect(cardBrief(task)).toBe(
      'CARD wire the settings page in /home/you/worktrees/watchtower/settings-4a39\n\nonly the prompts route\n\nPROVE IT: bun test prompts',
    );
  });

  test('a custodian preset reads its edited question', () => {
    expect(presetQuestion('state')).toBe(promptDef('custodian.state')!.defaultBody);
    savePrompt('custodian.state', 'One paragraph: where are we?');
    expect(presetQuestion('state')).toBe('One paragraph: where are we?');
    // A preset this build does not know is an unknown id, not a guess.
    expect(presetQuestion('nope')).toBe('');
  });
});
