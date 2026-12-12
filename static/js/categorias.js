import { escapeHtml } from "./format.js";

// Categorias oferecidas no dropdown, por tipo de lançamento. A lista saiu das
// categorias que já estavam em uso no app — variantes de caixa foram unificadas
// na grafia mais usada ("Youtube"/"YOUTUBE" -> Youtube, "Wix"/"WIX" -> Wix,
// "Streamming" -> Streaming), que é o problema que o dropdown existe pra evitar
// daqui pra frente: digitando à mão, a mesma categoria virava duas.
//
// Não é uma lista fechada — `categoriaFieldHtml` sempre inclui a opção de escrever
// uma categoria nova, e a categoria atual do item entra na lista mesmo que não
// esteja aqui (editar um lançamento antigo não pode trocar a categoria dele sozinho).
export const CATEGORIAS = {
  entrada: ["Contrato", "Salário", "Renda extra", "Job Extra", "Venda", "Venda de Ativo",
            "13º/Entrada", "FGTS", "Seguro Desemprego", "Recisão de Contrato",
            "Reembolso", "Seguros", "Cashback", "Estorno", "Saque de Investimento",
            "Resgate de Investimento", "Transferência"],
  boleto: ["Moradia", "Internet", "MEI", "Impostos", "Saúde", "Seguro",
           "Transporte", "Gasolina", "Barbeiro", "Investimento", "Transferência"],
  cartao: ["Alimentação", "Compras", "Jogos", "Transporte", "Lazer", "Software",
           "Barbeiro", "Estacionamento", "Celular", "IA", "Saúde", "Cartão",
           "Computador", "A categorizar"],
  assinatura: ["Streaming", "Software", "Google", "Prime", "Gamepass", "Videogame",
               "Trabalho", "Wix", "Adobe", "Spotify", "Youtube", "HBO Max"],
  compra: ["Jogos", "Computador", "Eletrônicos", "Casa", "Presente", "A categorizar"],
  // Categoria de EQUIPAMENTO (tela de Patrimônio) — é o tipo do BEM, não o
  // agrupamento do gasto que o comprou, e por isso não reaproveita a lista de
  // `compra`: o notebook sai da fatura como "Computador" (onde gastei) e vive no
  // patrimônio como "Notebooks" (o que eu tenho). Os nomes saíram dos que já
  // estavam em uso no banco — antes esta tela oferecia a lista de `compra`, que
  // não continha nenhum deles, então todo cadastro novo estreava uma grafia.
  // "Casa" e "Outros" são as duas únicas adições, escolhidas por não colidirem
  // com nada das outras cinco (um headset já tem lugar em "PC Desktop / Setup";
  // criar "Áudio" ao lado dela é justamente o que este módulo existe pra evitar).
  equipamento: ["PC Desktop / Setup", "Notebooks", "Dispositivos Móveis", "Peças PC",
                "VideoGame", "Casa", "Outros"],
  // Categoria de ATIVO (tela de Investimentos) — é o tipo do produto, não um
  // agrupamento de gasto. Os nomes batem com os que inferir_specs_ativo usa ao criar
  // ativo pelo import de relatório, pra import e cadastro manual não gerarem duas
  // grafias da mesma coisa.
  ativo: ["CDB", "LCI", "LCA", "Tesouro IPCA+", "Tesouro Selic", "Tesouro Prefixado",
          "Fundo", "FII", "Ação", "ETF", "BDR", "Poupança", "Outros"],
};

const NOVA = "__nova__";

/** Lista final do dropdown: as sugestões do tipo + a categoria atual, se for uma
 *  que não está no catálogo (categoria de item antigo não pode sumir da lista). */
function opcoesPara(tipo, atual) {
  const base = CATEGORIAS[tipo] || CATEGORIAS.cartao;
  const cur = (atual || "").trim();
  return cur && !base.some((c) => c.toLowerCase() === cur.toLowerCase()) ? [cur, ...base] : base;
}

/**
 * Campo de categoria: <select> com as sugestões + "Escrever outra…", que revela um
 * input de texto. `id` é usado no select; o input de texto vira `${id}-novo`.
 * Leia o valor com `lerCategoria(root, id)`.
 */
export function categoriaFieldHtml(tipo, atual, { id = "f-cat", label = "Categoria" } = {}) {
  const cur = (atual || "").trim();
  const opts = opcoesPara(tipo, cur);
  return `
    <label>${escapeHtml(label)}</label>
    <select class="input" id="${id}" data-categoria-select>
      ${opts.map((c) => `<option value="${escapeHtml(c)}" ${c === cur ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
      <option value="${NOVA}">Escrever outra…</option>
    </select>
    <input class="input" id="${id}-novo" data-categoria-novo placeholder="Nome da categoria"
           style="display:none;margin-top:6px">`;
}

/** Liga o "Escrever outra…" ao input de texto. Chame uma vez depois de montar o HTML. */
export function bindCategoriaField(root, id = "f-cat") {
  const sel = root.querySelector(`#${id}`);
  const txt = root.querySelector(`#${id}-novo`);
  if (!sel || !txt) return;
  sel.addEventListener("change", () => {
    const nova = sel.value === NOVA;
    txt.style.display = nova ? "" : "none";
    if (nova) txt.focus();
  });
}

/** Valor final do campo: o texto digitado quando "Escrever outra…" está ativo. */
export function lerCategoria(root, id = "f-cat") {
  const sel = root.querySelector(`#${id}`);
  if (!sel) return "";
  if (sel.value !== NOVA) return sel.value;
  return (root.querySelector(`#${id}-novo`)?.value || "").trim();
}
