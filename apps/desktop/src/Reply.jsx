import { blocks } from './chat.js';

function inline(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/u).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('`')) return <code key={i}>{part.slice(1,-1)}</code>;
    if (part.startsWith('**')) return <strong key={i}>{part.slice(2,-2)}</strong>;
    if (part.startsWith('*')) return <em key={i}>{part.slice(1,-1)}</em>;
    const [label, target] = part.slice(1,-1).split('](');
    return <span key={i}>{label} (<code>{target}</code>)</span>;
  });
}

export function Reply({ text }) {
  return blocks(text).map((block,i) => {
    if (block.type === 'list') return <ul key={i}>{block.items.map((item,j) => <li key={j}>{inline(item)}</li>)}</ul>;
    if (block.type === 'code') return <pre key={i}><code>{block.text}</code></pre>;
    if (block.type === 'heading') return <h3 key={i}>{inline(block.text)}</h3>;
    return <p key={i}>{inline(block.text)}</p>;
  });
}
