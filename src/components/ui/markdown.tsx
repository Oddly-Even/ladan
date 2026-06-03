import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/lib/utils";

/**
 * Shared markdown renderer (GFM) with manual Tailwind element styling — the
 * project deliberately does not use `@tailwindcss/typography`. Used for any
 * model- or operator-authored markdown surface (file previews, the chat
 * preview's assistant answers). Pass `className` to tune the wrapper for the
 * context (e.g. tighter type inside a chat bubble).
 */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("text-foreground text-sm leading-relaxed", className)}>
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
          code: ({ className: codeClassName, children: codeChildren, ...props }) => {
            const isBlock = codeClassName?.startsWith("language-");
            if (isBlock) {
              return (
                <code className="font-mono text-xs" {...props}>
                  {codeChildren}
                </code>
              );
            }
            return (
              <code className="bg-muted rounded px-1 py-0.5 font-mono text-xs" {...props}>
                {codeChildren}
              </code>
            );
          },
          pre: (props) => (
            <pre
              className="bg-muted/60 my-3 overflow-x-auto rounded-md p-3 font-mono text-xs"
              {...props}
            />
          ),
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
