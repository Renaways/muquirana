// Ações de cada tela, como uma fileira de cards no meio do conteúdo. Moravam atrás de
// um "…" no cabeçalho, e o que fica escondido ninguém descobre. A view monta a lista
// e põe a fileira onde faz sentido na tela; entradas falsas são ignoradas, então a
// lista pode ter condicionais.
import { icon } from "./icons.js";

/** `acoes`: [{ label, icon, onClick(botao) }]. A mesma lista vai pra bindAcoesCards. */
export function acoesCardsHtml(acoes) {
  const itens = acoes.filter(Boolean);
  // 6 quebra em 3+3 e 5 em 2+3 (.acoes-5, base.css): numa linha só não cabem em 375px.
  const n = itens.length;
  return `<div class="acoes-3${n === 5 ? " acoes-5" : ""}" style="--n:${n === 6 ? 3 : n}">
    ${itens.map((a, i) => `<button class="card acao" type="button" data-acao-card="${i}">${icon(a.icon, { size: 20, color: "var(--color-text)" })}${a.label}</button>`).join("")}
  </div>`;
}

/** Chame depois de cada pintura que incluiu a fileira. */
export function bindAcoesCards(escopo, acoes) {
  const itens = acoes.filter(Boolean);
  escopo.querySelectorAll("[data-acao-card]").forEach((b) => {
    b.addEventListener("click", () => itens[Number(b.dataset.acaoCard)].onClick?.(b));
  });
}
