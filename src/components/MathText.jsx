import { useMemo } from 'react';
import katex from 'katex';
import { Marked } from 'marked';

// Convention du bus : $$…$$ pour une formule encadrée, $…$ pour une formule dans le texte.
const MATH = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
const PLACEHOLDER = /@@MATH(\d+)@@/g;

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Markdown de l'agent (gras, listes…) ; tout HTML brut est affiché comme du texte.
const markdown = new Marked({ gfm: true, breaks: true, renderer: { html: ({ text }) => escapeHtml(text) } });

/** Markdown, puis formules KaTeX. Les formules sont mises à l'abri avant le Markdown, qui les abîmerait (_ et *). */
export function renderMessage(text) {
  const formulas = [];
  const sheltered = text.replace(MATH, (_, display, inline) => {
    formulas.push(display !== undefined ? { tex: display, display: true } : { tex: inline, display: false });
    return `@@MATH${formulas.length - 1}@@`;
  });
  return markdown.parse(sheltered).replace(PLACEHOLDER, (_, i) => {
    const { tex, display } = formulas[Number(i)];
    const html = katex.renderToString(tex, { throwOnError: false, displayMode: display });
    return display ? `<span class="formula">${html}</span>` : html;
  });
}

/** Texte d'un message de l'agent : Markdown et formules. */
export default function MathText({ text }) {
  const html = useMemo(() => renderMessage(text ?? ''), [text]);
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Une formule seule (LaTeX), en ligne. */
export function Formula({ tex }) {
  const html = useMemo(() => katex.renderToString(tex, { throwOnError: false }), [tex]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}
