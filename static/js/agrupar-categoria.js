import { fmtBRL, escapeHtml } from "./format.js";

// Agrupamento por categoria com subtotal no cabeçalho do grupo — compartilhado
// entre a Fatura do cartão (views/cartao.js) e as Entradas (views/entradas.js),
// pra as duas telas terem exatamente o mesmo desenho em vez de duas cópias que
// divergem com o tempo.
//
// renderRow recebe (item, indiceOriginal): as duas telas resolvem o clique pela
// posição do item na lista ORIGINAL, e o agrupamento reordena a tela — então o
// índice de origem precisa sobreviver ao reagrupamento.

// localeCompare("pt-BR") em vez de < / >: sem isso "Água" cairia depois de "Zebra"
// (letras acentuadas têm code point alto) e a ordem alfabética sairia errada
// justamente nos nomes em português.
const porNome = (a, b) => String(a).localeCompare(String(b), "pt-BR", { sensitivity: "base" });

export function agruparPorCategoriaHtml(lista, {
  categoriaDe = (it) => it.categoria,
  valorDe = (it) => it.valor,
  descricaoDe = (it) => it.descricao,
  renderRow,
  // "alfabetica" ordena os grupos pelo nome; "valor" ordena do maior subtotal pro
  // menor (usado na fatura, onde a pergunta natural é "onde gastei mais").
  ordemDosGrupos = "alfabetica",
  corDoTitulo = "var(--color-neutral-500)",
  // A fatura tem as barras de "Onde mais gastou" no lugar da faixa de cards.
  comFaixa = true,
} = {}) {
  const grupos = new Map();
  lista.forEach((it, idx) => {
    const cat = categoriaDe(it) || "A categorizar";
    if (!grupos.has(cat)) grupos.set(cat, []);
    grupos.get(cat).push({ it, idx });
  });

  const ordenados = [...grupos.entries()]
    .map(([cat, entradas]) => ({
      cat,
      total: entradas.reduce((s, e) => s + (valorDe(e.it) || 0), 0),
      // Dentro do grupo é sempre alfabético: a ordem de chegada (linha da fatura,
      // id do lançamento) não ajuda quem está procurando um item específico.
      entradas: [...entradas].sort((a, b) => porNome(descricaoDe(a.it), descricaoDe(b.it))),
    }))
    .sort((a, b) => (ordemDosGrupos === "valor" ? b.total - a.total : porNome(a.cat, b.cat)));

  // Os subtotais saíram da linha de cabeçalho de cada grupo e viraram uma faixa
  // de cards no topo. Antes o valor do grupo era um texto miúdo à direita de um
  // título miúdo, espalhado ao longo da rolagem: pra comparar dois grupos era
  // preciso rolar e guardar de cabeça. Juntos e no topo, a comparação é imediata,
  // e cada card leva pro seu grupo na lista.
  const faixa = `<div class="grupos-resumo">
    ${ordenados.map((g, i) => `<button class="grupo-card" data-ir-grupo="${i}">
      <span class="grupo-card-nome">${escapeHtml(g.cat)}</span>
      <span class="privacy-value grupo-card-valor">${fmtBRL(g.total)}</span>
      <span class="grupo-card-qtd">${g.entradas.length} ${g.entradas.length === 1 ? "item" : "itens"}</span>
    </button>`).join("")}
  </div>`;

  const listas = ordenados.map((g, i) => `
      <div class="grupo-titulo" id="grupo-${i}" style="color:${corDoTitulo}">${escapeHtml(g.cat)}</div>
      ${g.entradas.map((e) => renderRow(e.it, e.idx)).join("")}
    `).join("");

  return (comFaixa ? faixa : "") + listas;
}

// Clicar num card leva até o grupo na lista. O scrollIntoView suave é explícito
// aqui, e não via scroll-behavior no container: o router zera o scrollTop ao
// trocar de tela, e com rolagem suave global isso viraria uma animação visível
// de "voltar ao topo" por cima do conteúdo da tela nova.
export function bindGruposResumo(raiz) {
  raiz.querySelectorAll("[data-ir-grupo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      raiz.querySelector(`#grupo-${btn.dataset.irGrupo}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}
