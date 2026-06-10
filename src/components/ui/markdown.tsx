import { isValidElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/lib/utils";
import { CodeBlock } from "@/components/ai-elements/code-block";

/**
 * Shared markdown renderer (GFM) with manual Tailwind element styling — the
 * project deliberately does not use `@tailwindcss/typography`. Used for any
 * model- or operator-authored markdown surface (file previews, the chat
 * preview's assistant answers). Pass `className` to tune the wrapper for the
 * context (e.g. tighter type inside a chat bubble).
 */
export function Markdown({ children, className }: { children: string; className?: string }) {
  // `wrap-anywhere` (overflow-wrap: anywhere) lets unbroken tokens — long URLs,
  // composite file_ids, single-line JSON a tool returns as text — wrap instead
  // of blowing out the min-content width of ancestor grid tracks.
  return (
    <div className={cn("text-foreground text-sm leading-relaxed wrap-anywhere", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (props) => (
            <h1 className="mt-6 mb-2 text-xl font-semibold tracking-[-0.01em]" {...props} />
          ),
          h2: (props) => (
            <h2 className="mt-6 mb-2 text-lg font-semibold tracking-[-0.01em]" {...props} />
          ),
          h3: (props) => <h3 className="mt-4 mb-1 text-base font-semibold" {...props} />,
          h4: (props) => <h4 className="mt-3 mb-1 text-sm font-semibold" {...props} />,
          p: (props) => <p className="my-2 whitespace-pre-wrap" {...props} />,
          ul: (props) => <ul className="my-2 ml-5 list-disc space-y-1" {...props} />,
          ol: (props) => <ol className="my-2 ml-5 list-decimal space-y-1" {...props} />,
          li: (props) => <li className="leading-relaxed" {...props} />,
          a: (props) => (
            <a
              className="text-brand underline-offset-2 hover:underline"
              target="_blank"
              rel="noreferrer"
              {...props}
            />
          ),
          // Inline code only — fenced blocks are rendered by the `pre` override
          // below (which routes through the shiki `CodeBlock`), so a block's
          // inner `code` element is never mounted here.
          code: ({ children: codeChildren, ...props }) => (
            <code className="bg-muted rounded px-1 py-0.5 font-mono text-xs" {...props}>
              {codeChildren}
            </code>
          ),
          // Fenced code block: pull the language + raw text off the child `code`
          // element and hand them to the shared shiki CodeBlock.
          pre: ({ children }) => {
            const child = Array.isArray(children) ? children[0] : children;
            const childProps = isValidElement(child)
              ? (child.props as { className?: string; children?: unknown })
              : {};
            const lang = /language-([\w-]+)/.exec(childProps.className ?? "")?.[1];
            const raw = childProps.children;
            const code = (typeof raw === "string" ? raw : String(raw ?? "")).replace(/\n$/, "");
            return <CodeBlock code={code} language={lang} className="my-3" />;
          },
          blockquote: (props) => (
            <blockquote
              className="border-border text-muted-foreground my-3 border-l-2 pl-3 italic"
              {...props}
            />
          ),
          table: (props) => (
            <div className="my-3 overflow-x-auto">
              <table className="border-border w-full border-collapse border text-xs" {...props} />
            </div>
          ),
          th: (props) => (
            <th
              className="border-border bg-muted/50 border px-2 py-1 text-left font-semibold"
              {...props}
            />
          ),
          td: (props) => <td className="border-border border px-2 py-1 align-top" {...props} />,
          hr: () => <hr className="border-border my-4" />,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
