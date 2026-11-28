import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '../lib/utils';

/**
 * Markdown renderer for chat replies.
 * Supports GFM: tables, strikethrough, task lists, autolinks, footnotes.
 */
export default function Markdown({ children }: { children: string }) {
  const components: Components = {
    h1: ({ children }) => (
      <h1 className="mt-4 mb-2 border-b border-border pb-1 text-xl font-bold first:mt-0">
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className="mt-4 mb-2 border-b border-border pb-1 text-lg font-semibold first:mt-0">
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className="mt-3 mb-1 text-base font-semibold first:mt-0">{children}</h3>
    ),
    h4: ({ children }) => (
      <h4 className="mt-3 mb-1 text-sm font-semibold first:mt-0">{children}</h4>
    ),
    p: ({ children }) => <p className="my-2 leading-relaxed first:mt-0 last:mb-0">{children}</p>,
    a: ({ href, children }) => (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2 hover:text-primary/80"
      >
        {children}
      </a>
    ),
    ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
    li: ({ children }) => <li className="leading-relaxed">{children}</li>,
    blockquote: ({ children }) => (
      <blockquote className="my-2 border-l-4 border-muted-foreground/30 pl-4 text-muted-foreground italic">
        {children}
      </blockquote>
    ),
    hr: () => <hr className="my-4 border-border" />,
    table: ({ children }) => (
      <div className="my-3 overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    ),
    thead: ({ children }) => (
      <thead className="border-b border-border bg-muted/60 text-left">{children}</thead>
    ),
    th: ({ children }) => (
      <th className="px-3 py-2 font-semibold whitespace-nowrap">{children}</th>
    ),
    td: ({ children }) => <td className="border-b border-border px-3 py-2">{children}</td>,
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="line-through">{children}</del>,
    input: ({ checked, disabled }) => (
      <input type="checkbox" checked={checked} disabled={disabled} className="mr-2 align-middle" readOnly />
    ),
    code: ({ className, children }) => {
      const isBlock = /language-/.test(className ?? '') || String(children).includes('\n');
      if (!isBlock) {
        return (
          <code
            className={cn(
              'rounded bg-muted px-1.5 py-0.5 font-mono text-[0.8125rem] text-foreground',
              className,
            )}
          >
            {children}
          </code>
        );
      }
      const lang = /language-(\w+)/.exec(className ?? '')?.[1] ?? 'code';
      // Theme tokens, not zinc: the block used to hardcode `bg-zinc-950`,
      // `text-zinc-100`, `border-white/10` and `text-zinc-400`, which ignored all
      // 21 Base24 schemes — a light-paper palette got a black slab in the middle
      // of it. `bg-muted`/`text-foreground` is the same pair the inline code chip
      // above uses, so the two now agree under every theme.
      return (
        <div className="my-3 overflow-hidden rounded-lg border border-border bg-muted">
          <div className="flex items-center justify-between border-b border-border bg-accent/50 px-3 py-1.5">
            <span className="font-mono text-xs text-muted-foreground">{lang}</span>
          </div>
          <pre className="overflow-x-auto p-3 text-[0.8125rem] leading-relaxed text-foreground">
            <code className={cn('font-mono', className)}>{children}</code>
          </pre>
        </div>
      );
    },
    pre: ({ children }) => <>{children}</>,
  };

  return (
    <div className="text-sm">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
