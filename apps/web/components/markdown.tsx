import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders agent/JARVIS Markdown. Raw HTML is not rendered (react-markdown default), links open safely. */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="prose-jarvis">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children: c }) => (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
              {c}
            </a>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
