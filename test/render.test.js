import { describe, expect, it } from 'vitest';
import { renderMessage } from '../src/components/MathText.jsx';

describe('rendu des messages de l’agent', () => {
  it('rend le Markdown : gras, listes, retours à la ligne', () => {
    const html = renderMessage('**Le café**\n\n1. Première\n2. Seconde\nligne');
    expect(html).toContain('<strong>Le café</strong>');
    expect(html).toContain('<ol>');
    expect(html).toContain('<li>Seconde<br>ligne</li>');
  });

  it("rend les formules sans que le Markdown n'abîme leurs _ et *", () => {
    const html = renderMessage('Écart $T_a - T_0$ et $a*b*c$, puis :\n$$T(t) = T_a + (T_0 - T_a)\\,e^{-kt}$$');
    expect(html).not.toContain('<em>');
    expect(html).toContain('class="katex"');
    expect(html).toContain('<span class="formula"><span class="katex-display">');
    expect(html).not.toContain('@@MATH');
  });

  it('affiche le HTML brut comme du texte', () => {
    const html = renderMessage('<img src=x onerror=alert(1)> et <b>gras</b>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('garde une formule fautive lisible au lieu de planter', () => {
    expect(() => renderMessage('$\\frac{1}{$')).not.toThrow();
  });
});
