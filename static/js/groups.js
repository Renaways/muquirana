// Color mapping for investment groups — mirrors grupo_do_ativo() in app.py
// (CDI/IPCA/Tesouro/Fundos/Renda Variável/Outros). Spans all three accent hues
// (orange/azul/verde) plus neutral rather than just varying the shade of one
// or two — segments need to be distinguishable by color, not just lightness,
// in the portfolio donut this feeds (Dashboard + Investimentos).
export const GROUP_COLOR = {
  // --dado-* são as cores de classe do protótipo (tema padrão); o Vidro, que não as define, cai no fallback de sempre.
  CDI: "var(--dado-cdi, var(--color-accent-500))",
  Tesouro: "var(--dado-tesouro, var(--color-accent-300))",
  IPCA: "var(--dado-ipca, var(--color-accent-2-500))",
  Fundos: "var(--dado-fundos, var(--color-accent-3-500))",
  "Renda Variável": "var(--dado-rv, var(--color-neutral-300))",
  Outros: "var(--dado-outros, var(--color-neutral-600))",
};

export function groupColor(name) {
  return GROUP_COLOR[name] || "var(--color-neutral-600)";
}
