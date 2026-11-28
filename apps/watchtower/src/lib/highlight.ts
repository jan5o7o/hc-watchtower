// Lazy syntax highlighter for the file viewer.
//
// Deliberately imported with a dynamic `import()` from FileDrawer: this module and
// its grammars land in their own chunk, so the chat bundle pays nothing for code
// colouring nobody opened. The languages are registered explicitly rather than
// using the `highlight.js` bundle (which carries ~190 grammars and passes 1 MB).
//
// The returned string is HTML. That is what the highlighter is for — it escapes
// the source itself — and the text comes from the file we asked to read, never
// from the server as markup.
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import lua from 'highlight.js/lib/languages/lua';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

for (const [name, language] of Object.entries({
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json,
  lua, markdown, php, plaintext, python, ruby, rust, sql, typescript, xml, yaml,
})) {
  hljs.registerLanguage(name, language);
}

/** The gateway's short hints, mapped onto the grammars registered above. */
const ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  sh: 'bash',
  cs: 'csharp',
  rs: 'rust',
  rb: 'ruby',
  html: 'xml',
  md: 'markdown',
  // highlight.js has no separate grammar: its `ini` handles TOML too.
  toml: 'ini',
};

/**
 * Highlights `text` for a language hint. An unknown hint falls back to
 * plaintext — still escaped, just uncoloured — rather than to auto-detection,
 * which guesses badly on fragmentary files and is expensive on a 256 KB one.
 */
export function highlightCode(text: string, language?: string): string {
  const name = language ? (ALIASES[language] ?? language) : undefined;
  const chosen = name && hljs.getLanguage(name) ? name : 'plaintext';
  try {
    return hljs.highlight(text, { language: chosen, ignoreIllegals: true }).value;
  } catch {
    return hljs.highlight(text, { language: 'plaintext', ignoreIllegals: true }).value;
  }
}
