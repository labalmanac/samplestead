import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo } from 'react';

marked.setOptions({ gfm: true, breaks: true });

/** Notebook text is rendered from Markdown and then sanitised, so stored text can never run script. */
export function Markdown({ text, linkCodes }: { text: string; linkCodes?: (code: string) => string | undefined }) {
  const html = useMemo(() => {
    const raw = marked.parse(text ?? '', { async: false }) as string;
    const clean = DOMPurify.sanitize(raw, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed', 'svg', 'math'], FORBID_ATTR: ['style', 'srcset'], ALLOW_DATA_ATTR: false });
    const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html');
    const root = doc.body.firstElementChild as HTMLElement;
    for (const a of Array.from(root.querySelectorAll('a'))) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer nofollow'); }
    // remote images would tell another server that this page was opened
    for (const img of Array.from(root.querySelectorAll('img'))) {
      const src = img.getAttribute('src') ?? '';
      if (!src.startsWith('/api/attachments/') && !src.startsWith('data:image/')) img.replaceWith(doc.createTextNode(`[image: ${img.getAttribute('alt') || src}]`));
    }
    if (linkCodes) {
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      for (const n of nodes) {
        if (n.parentElement?.closest('a, code, pre')) continue;
        const parts = (n.nodeValue ?? '').split(/\b([A-Z]{2,5}-\d{4,})\b/);
        if (parts.length < 2) continue;
        const frag = doc.createDocumentFragment();
        parts.forEach((part, i) => {
          const href = i % 2 ? linkCodes(part) : undefined;
          if (href) { const a = doc.createElement('a'); a.setAttribute('href', href); a.textContent = part; frag.appendChild(a); } else frag.appendChild(doc.createTextNode(part));
        });
        n.replaceWith(frag);
      }
    }
    return root.innerHTML;
  }, [text, linkCodes]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
