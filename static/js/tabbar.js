// Bottom tab bar — ported from project/TabBar.dc.html (same 5 tabs/labels/icons/
// active-color logic), driven by the router's current tab instead of a prop.
//
// "Mais" não navega: ele EXPANDE a própria barra e revela os itens secundários
// numa segunda fileira, dentro da mesma cápsula de vidro. A tela #mais continua
// existindo como fallback (ver views/mais.js), mas deixou de ser o caminho normal
// — abrir uma tela inteira só pra mostrar cinco links custava uma troca de view
// e um caminho de volta pra cada item.

import { icon } from "./icons.js";
import { navigate, getCurrentKey } from "./router.js";
import { MENU_SECUNDARIO, ITEM_PFPJ, trocarPfPj } from "./menu-secundario.js";
import { EH_PJ } from "./state.js";
import { abrirNovoLancamento } from "./views/addLancamento.js";

// `labelLongo` só existe onde a legenda precisou ser abreviada pra caber na
// célula de ~66px da barra de baixo. Na barra lateral do modo desktop (ver
// css/desktop.css) o espaço é outro e quem aparece é a versão inteira.
// Em PJ o que é de todo dia é faturar e pagar; Investimentos raramente, e vai pro Mais.
const TABS = EH_PJ ? [
  { key: "dashboard", label: "Início", icon: "home" },
  { key: "entradas", label: "Faturamento", icon: "arrow-down-circle" },
  { key: "pagamentos", label: "Despesas", icon: "calendar" },
  { key: "cartao", label: "Cartão", icon: "credit-card" },
  { key: "mais", label: "Mais", icon: "grid" },
] : [
  { key: "dashboard", label: "Hoje", icon: "home" },
  { key: "movimentos", label: "Movimentos", icon: "list" },
  { key: "lancar", label: "Lançar", icon: "plus" },
  { key: "investimentos", label: "Patrimônio", icon: "trending-up" },
  { key: "mais", label: "Mais", icon: "grid" },
];

// Barra lateral do modo desktop (≥1024px): os mesmos destinos, agrupados pelo que
// eles SÃO, em vez de "os 5 que cabem embaixo" + "o resto". No celular ela nasce
// display:none (desktop.css), e as duas fileiras de baixo continuam valendo.
const LATERAL = EH_PJ ? [
  { titulo: "Empresa", itens: [["dashboard", "Início", "home"], ["entradas", "Faturamento", "arrow-down-circle"],
    ["pagamentos", "Despesas", "calendar"], ["cartao", "Cartão", "credit-card"], ["assinaturas", "Assinaturas", "repeat"],
    ["notas", "Notas fiscais", "file-text"],
    ["salario", "Salário", "wallet"]] },
  { titulo: "Impostos", itens: [["das", "DAS MEI", "landmark"], ["dasn", "DASN-SIMEI", "shield"]] },
  { titulo: "Patrimônio", itens: [["investimentos", "Investimentos", "trending-up"], ["inventario", "Bens", "box"]] },
] : [
  { titulo: "Mês", itens: [["dashboard", "Hoje", "home"], ["movimentos", "Movimentos", "list"], ["entradas", "Entradas", "arrow-down-circle"],
    ["pagamentos", "Pagamentos", "calendar"], ["cartao", "Cartão", "credit-card"], ["assinaturas", "Assinaturas", "repeat"]] },
  { titulo: "Patrimônio", itens: [["investimentos", "Investimentos", "trending-up"], ["inventario", "Inventário", "box"]] },
  { titulo: "Ferramentas", itens: [["busca", "Busca", "search"], ["cambio", "Câmbio", "coins"], ["simulacao", "Simuladores", "calculator"]] },
];

function lateralHtml(atual) {
  const item = ([key, label, ic]) => botao(key, ic, label, key === atual, "data-ir", label);
  return `<nav class="tabbar-lateral" aria-label="Navegação">
    ${EH_PJ ? "" : `<button class="tabbar-btn lateral-lancar" data-lancar aria-label="Novo lançamento">${icon("plus", { size: 18 })}<span class="label-longa">Lançar</span></button>`}
    ${LATERAL.map((g) => `<div class="lateral-grupo">${g.titulo}</div>${g.itens.map(item).join("")}`).join("")}
    <div class="lateral-fim">
      ${ITEM_PFPJ ? botao("pfpj", ITEM_PFPJ.icon, ITEM_PFPJ.labelLongo, false, "data-acao", ITEM_PFPJ.labelLongo) : ""}
      ${item(["configuracoes", "Configurações", "gear"])}
    </div>
  </nav>`;
}

// Registrado uma vez só: renderTabBar() reescreve o innerHTML a cada troca de
// rota, então um listener preso aqui dentro vazaria uma cópia por navegação.
let listenersGlobais = false;

function shell() {
  return document.querySelector(".tabbar-shell");
}

function recolher() {
  const s = shell();
  if (!s) return;
  s.classList.remove("expandido");
  s.querySelector('[data-tab="mais"]')?.setAttribute("aria-expanded", "false");
}

function alternar() {
  const s = shell();
  if (!s) return;
  const abrindo = !s.classList.contains("expandido");
  s.classList.toggle("expandido", abrindo);
  s.querySelector('[data-tab="mais"]')?.setAttribute("aria-expanded", String(abrindo));
}

// As duas legendas saem juntas no HTML e o CSS escolhe qual mostrar — não dá pra
// decidir aqui: a barra é redesenhada só na troca de rota, e girar o iPad ou
// arrastar a janela pra outra largura não é troca de rota.
function botao(key, nome, label, ativo, attr, labelLongo, soIcone) {
  const cor = ativo ? "var(--color-accent)" : "var(--color-neutral-600)";
  const estilo = `font-weight:${ativo ? 700 : 400};color:${cor}`;
  return `<button class="tabbar-btn" ${attr}="${key}" aria-current="${ativo ? "page" : "false"}" aria-label="${labelLongo || label}">
    ${icon(nome, { size: 20, color: cor })}
    ${soIcone ? "" : `<span class="label" style="${estilo}">${label}</span>`}
    <span class="label-longa" style="${estilo}">${labelLongo || label}</span>
  </button>`;
}

// A fileira secundária cabe em UMA linha até 5 itens (é a mesma matemática da
// fileira principal: ~66px por célula em 375px, o mínimo pra legenda mais longa
// caber a 9px — ver .tabbar-btn span.label em glass-components.css). Do sexto
// item em diante ela quebra em duas linhas de três, via a classe .duas-linhas.
export function renderTabBar(active) {
  const el = document.getElementById("tabbar");
  // A rota corrente (e não `active`) é o que marca o item secundário: o router
  // passa "mais" pras cinco telas secundárias, senão nenhuma delas se destacaria
  // na fileira de cima.
  const atual = getCurrentKey();

  // A marca só aparece no modo desktop, onde esta cápsula é a barra lateral e
  // precisa de um topo (ver css/desktop.css); na barra de baixo ela é
  // display:none. Fica aqui, e não no index.html, porque pertence à barra: se um
  // dia a barra sair, ela sai junto.
  el.innerHTML = `<div class="tabbar-shell">
    <div class="tabbar-marca" aria-hidden="true">
      <span class="marca-icone">${icon("wallet", { size: 17, color: "#fff" })}</span>
      <span class="marca-texto"><b>Muquirana</b><span>Finanças</span></span>
    </div>
    ${lateralHtml(atual)}
    <div class="tabbar-more">
      <div class="tabbar-more-row${MENU_SECUNDARIO.length > 5 ? (MENU_SECUNDARIO.length > 6 ? " duas-linhas tres-linhas" : " duas-linhas") : ""}">
        ${MENU_SECUNDARIO.map((m) => m.acao
          ? botao(m.acao, m.icon, m.label, false, "data-acao", m.labelLongo)
          : botao(m.view, m.icon, m.label, m.view === atual, "data-ir", m.labelLongo)).join("")}
      </div>
    </div>
    <div class="tabbar-row">
      ${TABS.map((t) => t.key === "lancar"
        ? `<button class="tabbar-btn tb-lancar" data-lancar aria-label="Novo lançamento"><span>${icon("plus", { size: 22 })}</span></button>`
        : botao(t.key, t.icon, t.label, t.key === active, "data-tab", t.labelLongo, true)).join("")}
    </div>
  </div>`;

  el.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.tab === "mais") return alternar();
      navigate(btn.dataset.tab);
    });
  });
  // O "+" do centro não é destino: abre a folha de lançamento por cima da tela atual.
  el.querySelectorAll("[data-lancar]").forEach((btn) => btn.addEventListener("click", () => abrirNovoLancamento({ origem: btn })));
  el.querySelectorAll("[data-ir]").forEach((btn) => {
    // Não precisa recolher aqui: navegar dispara renderTabBar de novo e a barra
    // renasce fechada.
    btn.addEventListener("click", () => navigate(btn.dataset.ir));
  });
  el.querySelectorAll('[data-acao="pfpj"]').forEach((btn) => btn.addEventListener("click", trocarPfPj));

  if (!listenersGlobais) {
    listenersGlobais = true;
    document.addEventListener("click", (e) => {
      const s = shell();
      if (s && s.classList.contains("expandido") && !s.contains(e.target)) recolher();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") recolher();
    });
    // Na virada pro modo desktop a barra deita e o "Mais" some: aberta, ela
    // ficaria num estado que a tela não tem mais como fechar.
    window.matchMedia("(min-width: 1024px) and (min-height: 600px)")
      .addEventListener("change", recolher);
  }
}
