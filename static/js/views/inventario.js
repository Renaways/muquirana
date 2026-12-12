import { get, post, put, del } from "../api.js";
import { fmtBRL, fmtDate, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { openModal, toast, confirmDialog, botaoOcupado } from "../ui.js";
import { emptyState } from "../empty.js";
import { badgeHtml } from "../badge-color.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";

// Esta tela é o "Inventário": os itens de casa (a tabela continua sendo
// `equipamentos` e a rota /api/equipamentos — ver ADD_COLUMN_MIGRATIONS em
// app.py). Ela substituiu a tela "Patrimônio", que um dia volta pra carros e
// imóveis; o câmbio, que morava junto, ganhou tela própria (views/cambio.js).
//
// Funções, na ordem do arquivo:
// - renderInventario -> roda quando a tela abre
// - loadContent      -> busca os itens e desenha resumo + filtros + cards/lista
// - cardHtml / linhaHtml -> as duas formas de ver o mesmo item
// - etiquetasDe      -> as tags (garantia, arrependimento, parcelas, emprestado)
// - openItemSheet    -> a folha flutuante com tudo do item (leitura)
// - openEquipModal   -> o formulário (criar/editar), com foto e NF-e
// - openSeletorCompra -> "Pago com": escolhe a compra do cartão vinculada
// - reduzirImagem    -> encolhe a foto no navegador antes de subir
//
// Toda regra derivada (valor pra soma, garantia, arrependimento, saldo devedor
// do parcelamento) vem PRONTA do servidor em cada item — a Busca e o sino leem
// as mesmas contas, e uma segunda implementação aqui divergiria delas.

let itens = [];
// Preferências só desta tela e só deste navegador: forma de ver e filtros. Não é
// estado da conta (ver Configurações pra isso), é o jeito de olhar a lista.
const PREF = "inventario.pref";
let pref = { modo: "cards", categoria: "", mostrarForaDeCasa: false };
try { pref = { ...pref, ...JSON.parse(localStorage.getItem(PREF) || "{}") }; } catch { /* sem pref */ }
function salvarPref() { try { localStorage.setItem(PREF, JSON.stringify(pref)); } catch { /* sem espaço */ } }

const SITUACOES = {
  em_uso: "Em uso", guardado: "Guardado", emprestado: "Emprestado",
  vendido: "Vendido", descartado: "Descartado",
};
const CONDICOES = { novo: "Novo", usado: "Usado", defeito: "Com defeito" };

// Grupos da tela, na ordem em que aparecem. "Em uso" é o normal e vem primeiro;
// o resto é o que merece um olhar (emprestado a quem? guardado onde? defeito
// pra consertar ou descartar?). Defeito ganha da situação: um item guardado com
// defeito é, antes de tudo, um item com defeito.
const GRUPOS = {
  em_uso: { titulo: "Em uso", destaque: false },
  emprestado: { titulo: "Emprestados", destaque: true },
  guardado: { titulo: "Guardados", destaque: true },
  defeito: { titulo: "Com defeito", destaque: true },
  fora: { titulo: "Vendidos e descartados", destaque: false },
};
function grupoDe(e) {
  if (e.fora_de_casa) return "fora";
  if (e.condicao === "defeito") return "defeito";
  return GRUPOS[e.situacao] ? e.situacao : "em_uso";
}
// Do mais caro pro mais barato; empate por nome.
const porValorDesc = (a, b) => (b.valor || 0) - (a.valor || 0) || String(a.item).localeCompare(String(b.item), "pt-BR", { sensitivity: "base" });
const ORIGENS = { nacional: "Nacional", internacional: "Internacional" };
const FORMAS = { dinheiro: "Dinheiro", pix: "Pix", cartao: "Cartão", boleto: "Boleto" };

// Controle segmentado de rádios (mesmo desenho do "Comprou como").
function segCampo(nome, label, opcoes, atual) {
  return `<div class="field"><label>${label}</label><div class="seg" style="display:flex">
    ${Object.entries(opcoes).map(([v, r]) => `<label class="seg-opt" style="flex:1;justify-content:center"><input type="radio" name="${nome}" value="${v}" ${atual === v ? "checked" : ""}>${r}</label>`).join("")}
  </div></div>`;
}

export async function renderInventario() {
  const root = document.getElementById("view-inventario");
  root.innerHTML = `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>Inventário</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"></div>
  `;
  bindAcoesHeader(root);
  await loadContent(root);
}

async function loadContent(root) {
  const scroll = root.querySelector(".scr-scroll");
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  itens = await get("/api/equipamentos");

  // A soma é do que está EM CASA: vendido/descartado fica na lista (histórico,
  // NF, garantia de quem comprou de você) mas não vale nada aqui.
  const emCasa = itens.filter((e) => !e.fora_de_casa);
  const total = emCasa.reduce((s, e) => s + (e.valor || 0), 0);
  const categorias = [...new Set(itens.map((e) => e.categoria || "A categorizar"))]
    .sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
  if (pref.categoria && !categorias.includes(pref.categoria)) pref.categoria = "";

  const visiveis = itens.filter((e) =>
    (pref.mostrarForaDeCasa || !e.fora_de_casa) &&
    (!pref.categoria || (e.categoria || "A categorizar") === pref.categoria));

  const garantias = emCasa.filter((e) => e.garantia?.ativa).length;
  const arrependimentos = emCasa.filter((e) => e.arrependimento?.dentro).length;
  const devendo = emCasa.reduce((s, e) => s + (e.compra?.restante || 0), 0);
  const avisos = [
    garantias ? `${garantias} na garantia` : null,
    arrependimentos ? `${arrependimentos} em prazo de arrependimento` : null,
    devendo ? `<span class="privacy-value">${fmtBRL(devendo)}</span> a pagar em parcelas` : null,
  ].filter(Boolean).join(" · ");

  const acoes = [
    { label: "Novo item", icon: "plus", onClick: (b) => openEquipModal(null, () => loadContent(root), b) },
    { label: pref.mostrarForaDeCasa ? "Esconder vendidos e descartados" : "Mostrar vendidos e descartados",
      icon: "eye", onClick: () => { pref.mostrarForaDeCasa = !pref.mostrarForaDeCasa; salvarPref(); renderInventario(); } },
    { label: "Câmbio", icon: "coins", onClick: () => { location.hash = "cambio"; } },
  ];
  scroll.innerHTML = itens.length ? `
      <div class="card elev-sm" style="margin-bottom:14px">
        <div class="card-kicker">Total em itens</div>
        <div class="privacy-value" style="font:800 28px var(--font-heading)">${fmtBRL(total)}</div>
        <div style="font-size:11.5px;color:var(--color-neutral-600);margin-top:2px">${emCasa.length} ${emCasa.length === 1 ? "item" : "itens"} em ${categorias.length} ${categorias.length === 1 ? "categoria" : "categorias"}</div>
        ${avisos ? `<div style="font-size:11.5px;color:var(--color-neutral-500);margin-top:6px">${avisos}</div>` : ""}
      </div>
      ${acoesCardsHtml(acoes)}
      <div class="inv-toolbar">
        <div class="seg" role="group">
          <label class="seg-opt"><input type="radio" name="inv-modo" value="cards" ${pref.modo === "cards" ? "checked" : ""}>${icon("layout-grid", { size: 15 })}Cards</label>
          <label class="seg-opt"><input type="radio" name="inv-modo" value="lista" ${pref.modo === "lista" ? "checked" : ""}>${icon("list", { size: 15 })}Lista</label>
        </div>
      </div>
      ${categorias.length > 1 ? `<div class="chip-row" style="margin-bottom:12px">
        <button type="button" class="chip${pref.categoria ? "" : " on"}" data-cat="">Todas</button>
        ${categorias.map((c) => `<button type="button" class="chip${pref.categoria === c ? " on" : ""}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("")}
      </div>` : ""}
      ${destaqueGarantiaHtml(visiveis)}
      ${visiveis.length ? gruposHtml(visiveis) : emptyState("box", "Nada nesta seleção")}
    ` : emptyState("box", "Nenhum item cadastrado ainda",
        `<button class="btn btn-ghost" style="padding:2px 6px" id="btnAddEmpty">Adicionar item</button>`);

  bindAcoesCards(scroll, acoes);
  scroll.querySelector("#btnAddEmpty")?.addEventListener("click", (e) => openEquipModal(null, () => loadContent(root), e.currentTarget));
  scroll.querySelectorAll("input[name=inv-modo]").forEach((r) => r.addEventListener("change", () => {
    pref.modo = r.value; salvarPref(); loadContent(root);
  }));
  scroll.querySelectorAll("[data-cat]").forEach((b) => b.addEventListener("click", () => {
    pref.categoria = b.dataset.cat; salvarPref(); loadContent(root);
  }));
  // O clique resolve pelo id, não pela posição: o agrupamento reordena a tela.
  scroll.querySelectorAll("[data-item]").forEach((el) => {
    el.addEventListener("click", () => {
      const e = itens.find((x) => x.id === Number(el.dataset.item));
      if (e) openItemSheet(e, () => loadContent(root));
    });
  });
}

// ---------------------------------------------------------------------------
// Grupos, destaque e as duas formas de ver (cards e linhas)
// ---------------------------------------------------------------------------
// Faixa no topo com o que está NA GARANTIA, do que vence antes pro que vence
// depois — é a pergunta que a garantia responde ("ainda dá pra acionar?"), e
// uma tag miúda no meio de 40 cards não respondia. Rola de lado no celular e
// não duplica a informação da lista: aqui só nome, foto e a data.
function destaqueGarantiaHtml(lista) {
  const na = lista.filter((e) => !e.fora_de_casa && e.garantia?.ativa)
    .sort((a, b) => a.garantia.dias_restantes - b.garantia.dias_restantes);
  if (!na.length) return "";
  return `<div class="inv-destaque">
    <div class="inv-grupo-cab"><span class="inv-grupo-titulo">${icon("shield", { size: 15 })} Na garantia</span><span class="inv-grupo-meta">${na.length} ${na.length === 1 ? "item" : "itens"}</span></div>
    <div class="inv-faixa">${na.map((e) => {
      const foto = fotoDe(e);
      const urgente = e.garantia.dias_restantes <= 30;
      return `<button type="button" class="inv-mini" data-item="${e.id}">
        <div class="inv-mini-foto">${badgeHtml(e.item, 32)}${foto ? `<img src="${escapeHtml(foto)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</div>
        <div class="inv-mini-nome">${escapeHtml(e.item)}</div>
        <div class="inv-mini-prazo${urgente ? " urgente" : ""}">${urgente ? prazoCurto(e.garantia.dias_restantes) : "até " + fmtDate(e.garantia.fim)}</div>
      </button>`;
    }).join("")}</div>
  </div>`;
}

function gruposHtml(lista) {
  const grupos = new Map();
  for (const e of lista) {
    const g = grupoDe(e);
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(e);
  }
  return Object.keys(GRUPOS).filter((g) => grupos.has(g)).map((g) => {
    const itensDoGrupo = grupos.get(g).sort(porValorDesc);
    const subtotal = g === "fora" ? 0 : itensDoGrupo.reduce((s, e) => s + (e.valor || 0), 0);
    const meta = `${itensDoGrupo.length} ${itensDoGrupo.length === 1 ? "item" : "itens"}${subtotal ? ` · <span class="privacy-value">${fmtBRL(subtotal)}</span>` : ""}`;
    return `<div class="inv-grupo${GRUPOS[g].destaque ? " inv-grupo-destaque" : ""}">
      <div class="inv-grupo-cab"><span class="inv-grupo-titulo">${GRUPOS[g].titulo}</span><span class="inv-grupo-meta">${meta}</span></div>
      ${pref.modo === "cards" ? `<div class="inv-grid">${itensDoGrupo.map(cardHtml).join("")}</div>` : itensDoGrupo.map(linhaHtml).join("")}
    </div>`;
  }).join("");
}

function fotoDe(e) {
  const anexo = (e.anexos || []).find((a) => a.tipo === "foto");
  if (anexo) return `/api/anexos/${anexo.id}`;
  return e.foto_url || null;
}

function nfeDe(e) {
  return (e.anexos || []).find((a) => a.tipo === "nfe") || null;
}

// As etiquetas curtas do card/linha. Só o que está em curso — garantia vencida
// e arrependimento passado não são informação de relance, ficam na folha.
function etiquetasDe(e) {
  const tags = [];
  if (e.arrependimento?.dentro) tags.push(`<span class="tag inv-tag-alerta">${prazoCurto(e.arrependimento.dias_restantes, "pra desistir")}</span>`);
  if (e.garantia?.ativa) tags.push(`<span class="tag tag-neutral">garantia ${e.garantia.dias_restantes <= 30 ? prazoCurto(e.garantia.dias_restantes) : "até " + fmtDate(e.garantia.fim)}</span>`);
  if (e.compra?.faltam) tags.push(`<span class="tag tag-outline privacy-value">faltam ${e.compra.faltam}× ${fmtBRL(e.compra.valor_parcela)}</span>`);
  if (e.seguro?.dias_restantes != null && e.seguro.dias_restantes >= 0 && e.seguro.dias_restantes <= 30) tags.push(`<span class="tag tag-neutral">seguro ${prazoCurto(e.seguro.dias_restantes)}</span>`);
  if (e.situacao === "emprestado") tags.push(`<span class="tag tag-accent">emprestado${e.emprestado_para ? " · " + escapeHtml(e.emprestado_para) : ""}</span>`);
  else if (e.situacao === "guardado" && !e.fora_de_casa) tags.push(`<span class="tag tag-outline">guardado</span>`);
  if (e.condicao === "defeito" && !e.fora_de_casa) tags.push(`<span class="tag tag-accent">com defeito</span>`);
  if (e.fora_de_casa) tags.push(`<span class="tag tag-strike">${SITUACOES[e.situacao]}</span>`);
  return tags.join("");
}

function prazoCurto(dias, sufixo = "") {
  const s = sufixo ? ` ${sufixo}` : "";
  if (dias === 0) return `último dia${s}`;
  if (dias === 1) return `1 dia${s}`;
  return `${dias} dias${s}`;
}

function unidades(e) {
  const qtd = Number(e.qtd ?? 1);
  return `${qtd.toLocaleString("pt-BR")} un.`;
}

function cardHtml(e) {
  const foto = fotoDe(e);
  // Quantidade sempre visível, mesmo "1 un.": um inventário é contagem, e
  // "2× 32gb" no nome do item não substitui o número no lugar certo.
  const sub = [unidades(e), e.categoria, e.local].filter(Boolean).join(" · ");
  return `<button type="button" class="card inv-card${e.fora_de_casa ? " inv-fora" : ""}" data-item="${e.id}">
    <div class="inv-foto">${badgeHtml(e.item, 44)}${foto ? `<img src="${escapeHtml(foto)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</div>
    <div class="inv-nome">${escapeHtml(e.item)}</div>
    ${sub ? `<div class="inv-sub">${escapeHtml(sub)}</div>` : ""}
    <div class="inv-valor privacy-value">${fmtBRL(e.valor)}</div>
    <div class="inv-tags">${etiquetasDe(e)}</div>
  </button>`;
}

function linhaHtml(e) {
  const foto = fotoDe(e);
  const sub = [unidades(e), e.marca && e.modelo ? `${e.marca} ${e.modelo}` : (e.marca || e.modelo), e.local]
    .filter(Boolean).join(" · ");
  return `<div class="row${e.fora_de_casa ? " inv-fora" : ""}" data-item="${e.id}" style="cursor:pointer">
    ${foto ? `<div class="badge inv-thumb">${badgeHtml(e.item).replace(/^<div class="badge"/, '<div class="badge inv-thumb-fallback"')}<img src="${escapeHtml(foto)}" alt="" loading="lazy" onerror="this.remove()"></div>` : badgeHtml(e.item)}
    <div style="flex:1;min-width:0">
      <div style="font:600 14px var(--font-body);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(e.item)}</div>
      ${sub ? `<div style="font-size:11.5px;color:var(--color-neutral-600);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(sub)}</div>` : ""}
      <div class="inv-tags inv-tags-linha">${etiquetasDe(e)}</div>
    </div>
    <div class="privacy-value" style="flex:none;font:700 14px var(--font-heading)">${fmtBRL(e.valor)}</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Folha do item (leitura)
// ---------------------------------------------------------------------------
function fato(rotulo, valor, { privado = false, html = false } = {}) {
  if (valor === null || valor === undefined || valor === "") return "";
  return `<div class="inv-fato"><span class="inv-fato-rotulo">${rotulo}</span><span class="inv-fato-valor${privado ? " privacy-value" : ""}">${html ? valor : escapeHtml(String(valor))}</span></div>`;
}

function secao(titulo, corpo) {
  return corpo.trim() ? `<div class="inv-secao"><div class="card-kicker">${titulo}</div>${corpo}</div>` : "";
}

function garantiaHtml(g) {
  if (!g) return fato("Garantia", "sem data de compra — informe pra contar o prazo");
  // Fabricante já inclui a legal (é o maior dos dois); estendida soma no fim.
  const partes = g.fabricante_meses && g.fim_fabricante !== g.fim_legal
    ? [`${g.fabricante_meses} ${g.fabricante_meses === 1 ? "mês" : "meses"} do fabricante (inclui os ${g.legal_dias} dias legais)`]
    : [`${g.legal_dias} dias (legal)`];
  if (g.estendida_meses) partes.push(`+ ${g.estendida_meses} ${g.estendida_meses === 1 ? "mês" : "meses"} de estendida`);
  const status = g.ativa
    ? `<span style="color:var(--color-positivo)">válida — ${g.dias_restantes === 0 ? "termina hoje" : `faltam ${g.dias_restantes} dias`}</span>`
    : `<span style="color:var(--color-neutral-500)">venceu há ${-g.dias_restantes} dias</span>`;
  return fato("Garantia", status, { html: true })
    + fato("Até", `${fmtDate(g.fim)}${g.fim !== g.fim_legal ? ` (legal até ${fmtDate(g.fim_legal)}${g.estendida_meses && g.fim_fabricante !== g.fim_legal ? `, fabricante até ${fmtDate(g.fim_fabricante)}` : ""})` : ""}`)
    + fato("Prazo", partes.join(" "))
    + fato("Contada de", `${fmtDate(g.inicio)}${g.estimada ? " — da compra; informe a entrega pra contar certo" : ""}`);
}

function arrependimentoHtml(a) {
  if (!a) return "";
  const txt = a.dentro
    ? `<span style="color:var(--color-positivo)">ainda dá pra desistir — ${a.dias_restantes === 0 ? "só hoje" : `até ${fmtDate(a.ate)} (${a.dias_restantes} dias)`}</span>`
    : `<span style="color:var(--color-neutral-500)">encerrado em ${fmtDate(a.ate)}</span>`;
  return fato("Arrependimento", txt + (a.estimado ? " · contado da compra" : ""), { html: true });
}

function compraHtml(c) {
  if (!c) return "";
  if (c.orfao) return fato("Pago com", "compra vinculada não existe mais");
  const cabeca = `${escapeHtml(c.item)}${c.mes ? ` · ${escapeHtml(c.mes)}` : ""}${c.banco ? ` · ${escapeHtml(c.banco)}` : ""}`;
  let linhas = fato("Pago com", cabeca, { html: true }) + fato("Valor", fmtBRL(c.valor_total), { privado: true });
  if (c.parcelas > 1) {
    linhas += fato("Parcelas", `${c.parcelas}× de ${fmtBRL(c.valor_parcela)} · ${c.pagas} pagas`, { privado: true });
    linhas += fato("Falta pagar", c.faltam ? `${fmtBRL(c.restante)} (${c.faltam} ${c.faltam === 1 ? "parcela" : "parcelas"})` : "quitado", { privado: true });
  }
  return linhas;
}

function seguroHtml(s) {
  if (!s) return "";
  let status = "";
  if (s.ativo === true) status = `<span style="color:var(--color-positivo)">vigente — ${s.dias_restantes === 0 ? "termina hoje" : `faltam ${s.dias_restantes} dias`}</span>`;
  else if (s.ativo === false) status = `<span style="color:var(--color-neutral-500)">venceu há ${-s.dias_restantes} dias</span>`;
  return fato("Seguradora", s.nome)
    + fato("Apólice", s.apolice)
    + (s.ate ? fato("Válido até", `${fmtDate(s.ate)} · ${status}`, { html: true }) : "")
    + (s.valor ? fato("Custo", fmtBRL(s.valor), { privado: true }) : "");
}

function openItemSheet(e, onChanged) {
  const foto = fotoDe(e);
  const nfe = nfeDe(e);
  const situacao = SITUACOES[e.situacao || "em_uso"];
  const modalidade = e.modalidade === "online" ? "Online" : e.modalidade === "presencial" ? "Presencial" : null;
  const { el, close } = openModal({
    title: escapeHtml(e.item),
    width: "520px",
    bodyHtml: `
      ${foto ? `<div class="inv-hero"><img src="${escapeHtml(foto)}" alt="" onerror="this.parentElement.remove()"></div>` : ""}
      <div class="inv-cabeca">
        <div class="inv-tags">${e.categoria ? `<span class="tag tag-neutral">${escapeHtml(e.categoria)}</span>` : ""}<span class="tag ${e.fora_de_casa ? "tag-strike" : "tag-outline"}">${situacao}${e.situacao === "emprestado" && e.emprestado_para ? ` · ${escapeHtml(e.emprestado_para)}` : ""}</span>${e.condicao ? `<span class="tag tag-neutral">${CONDICOES[e.condicao] || escapeHtml(e.condicao)}</span>` : ""}</div>
        <div class="inv-valores">
          <div><div class="card-kicker">Valor atual</div><div class="privacy-value" style="font:800 22px var(--font-heading)">${fmtBRL(e.valor)}</div></div>
          ${e.valor_compra ? `<div><div class="card-kicker">Pago</div><div class="privacy-value" style="font:700 16px var(--font-heading);color:var(--color-neutral-500)">${fmtBRL(e.valor_compra)}</div></div>` : ""}
        </div>
      </div>
      ${e.descricao ? `<p class="inv-descricao">${escapeHtml(e.descricao)}</p>` : ""}
      ${secao("Item",
        fato("Marca / modelo", [e.marca, e.modelo].filter(Boolean).join(" "))
        + fato("Nº de série", e.numero_serie)
        + fato("Quantidade", `${unidades(e)}${Number(e.qtd ?? 1) !== 1 && e.valor_unit ? ` · ${fmtBRL(e.valor_unit)} cada` : ""}`, { privado: true })
        + fato("Onde fica", e.local)
        + fato("Observações", e.obs))}
      ${secao("Compra",
        fato("Data", fmtDate(e.data_compra))
        + fato("Onde", [e.loja, modalidade, ORIGENS[e.origem]].filter(Boolean).join(" · "))
        + fato("Pagamento", FORMAS[e.forma_pagamento])
        + (e.modalidade === "online" ? fato("Entregue em", e.data_entrega ? fmtDate(e.data_entrega) : "não informado") : "")
        + arrependimentoHtml(e.arrependimento)
        + compraHtml(e.compra)
        + (e.link_url ? fato("Link", `<a href="${escapeHtml(e.link_url)}" target="_blank" rel="noopener">${escapeHtml(e.link_url.replace(/^https?:\/\//, "").slice(0, 48))}</a>`, { html: true }) : ""))}
      ${secao("Garantia", garantiaHtml(e.garantia))}
      ${secao("Seguro", seguroHtml(e.seguro))}
      ${secao("Nota fiscal",
        (nfe ? fato("Arquivo", `<a href="/api/anexos/${nfe.id}?download=1">${escapeHtml(nfe.nome || "nota")}</a>${nfe.tamanho ? ` <span style="color:var(--color-neutral-600)">(${(nfe.tamanho / 1024).toFixed(0)} KB)</span>` : ""}`, { html: true }) : "")
        + fato("Chave de acesso", e.nfe_chave))}
      ${e.fora_de_casa && e.situacao === "vendido" ? secao("Venda", fato("Data", fmtDate(e.data_venda)) + fato("Valor", e.valor_venda ? fmtBRL(e.valor_venda) : "", { privado: true })) : ""}
    `,
    actionsHtml: `
      <button class="btn btn-danger" id="btn-del">Excluir</button>
      <button class="btn btn-secondary" data-close>Fechar</button>
      <button class="btn btn-primary" id="btn-edit">Editar</button>
    `,
    onMount: (root, fechar) => {
      root.querySelector(".dialog").classList.add("folha-rolavel");
      root.querySelector("#btn-edit").addEventListener("click", () => {
        fechar();
        openEquipModal(e, async () => { await onChanged(); const novo = itens.find((x) => x.id === e.id); if (novo) openItemSheet(novo, onChanged); });
      });
      root.querySelector("#btn-del").addEventListener("click", async () => {
        if (!(await confirmDialog("Excluir este item do inventário? Foto e nota anexadas vão junto."))) return;
        try { await del(`/api/equipamentos/${e.id}`); fechar(); toast("Excluído"); onChanged(); }
        catch (err) { toast(err.message, true); }
      });
    },
  });
  return { el, close };
}

// ---------------------------------------------------------------------------
// Formulário
// ---------------------------------------------------------------------------
// Desenho: a nota fiscal primeiro (preenche o resto), depois SEÇÕES DOBRÁVEIS
// em ordem de frequência — o que todo cadastro tem (Item, Compra) aberto; o que
// poucos têm (Garantia, Seguro, Situação, Detalhes) fechado, e cada uma abre
// sozinha quando o item já traz algo lá dentro. O formulário antigo listava
// trinta campos numa coluna só, com "Situação" antes de "Valor pago" — ninguém
// achava o que procurava.
const campo = (id, label, { tipo = "text", valor = "", placeholder = "", step, extra = "", dica = "" } = {}) =>
  `<div class="field"><label>${label}</label><input class="input" id="${id}" type="${tipo}" ${step ? `step="${step}"` : ""} value="${escapeHtml(valor ?? "")}" placeholder="${escapeHtml(placeholder)}" ${extra}>${dica ? `<div class="inv-dica">${dica}</div>` : ""}</div>`;
const selectCampo = (id, label, opcoes, atual) =>
  `<div class="field"><label>${label}</label><select class="input" id="${id}">${Object.entries(opcoes).map(([v, r]) => `<option value="${v}" ${v === (atual || "") ? "selected" : ""}>${r}</option>`).join("")}</select></div>`;
const colunas = (...campos) => `<div class="inv-colunas">${campos.join("")}</div>`;
// <details> nativo: abre/fecha sem JS, o estado é do elemento, e o <summary>
// vira o título da seção. `aberta` = já tem conteúdo ou é seção essencial.
const secaoForm = (id, titulo, corpo, { aberta = false, resumo = "" } = {}) =>
  `<details class="inv-sec" id="${id}" ${aberta ? "open" : ""}>
    <summary><span>${titulo}</span>${resumo ? `<span class="inv-sec-resumo">${resumo}</span>` : ""}${icon("chevron-right", { size: 16 })}</summary>
    <div class="inv-sec-corpo">${corpo}</div>
  </details>`;

function rotuloVinculo(c) {
  if (!c) return "";
  if (c.orfao) return "compra vinculada não existe mais";
  return `${c.item}${c.parcelas > 1 ? ` · ${c.parcelas}×` : ""}${c.mes ? ` · ${c.mes}` : ""} · ${fmtBRL(c.valor_total)}`;
}

const temAlgum = (obj, chaves) => chaves.some((k) => obj?.[k] !== null && obj?.[k] !== undefined && obj?.[k] !== "" && obj?.[k] !== 0);

export function openEquipModal(item, onSaved, origem) {
  // O vínculo com a compra vive aqui, fora dos inputs: é escolhido numa folha
  // própria e o formulário só guarda o resultado.
  let vinculo = item?.compra && !item.compra.orfao ? { tipo: item.compra.tipo, id: item.compra.id, rotulo: rotuloVinculo(item.compra) } : null;
  let vinculoLimpo = false;
  let fotoArquivo = null, nfeArquivo = null;
  const fotoAtual = item ? fotoDe(item) : null;
  const nfeAtual = item ? nfeDe(item) : null;
  const temSeguro = temAlgum(item, ["seguro_nome", "seguro_apolice", "seguro_ate", "seguro_valor"]);
  const situacaoFora = item?.situacao && item.situacao !== "em_uso";

  openModal({
    title: item?.id ? "Editar item" : "Novo item",
    width: "520px",
    origem,
    bodyHtml: `<div class="inv-form">
      <div class="inv-nfe-topo">
        <label class="btn btn-secondary" style="display:inline-flex">${icon("paperclip", { size: 15 })} <span id="f-nfe-nome">${nfeAtual ? escapeHtml(nfeAtual.nome || "anexada") : "Anexar nota fiscal"}</span><input type="file" id="f-nfe" accept=".pdf,.xml,image/*" hidden></label>
        <div class="inv-dica" id="f-nfe-dica">${item?.id ? "PDF (DANFE) ou XML: o app lê e preenche o que estiver vazio." : "PDF (DANFE) ou XML: o app lê a nota e preenche o cadastro pra você."}</div>
        <div id="f-nfe-produtos" hidden style="margin-top:8px"></div>
        ${campo("f-nfe-chave", "Chave de acesso (44 dígitos)", { valor: item?.nfe_chave, extra: 'inputmode="numeric"' })}
      </div>

      ${secaoForm("sec-item", "Item", `
        ${campo("f-item", "Nome", { valor: item?.item, placeholder: "ex: PlayStation 5" })}
        <div class="field">${categoriaFieldHtml("equipamento", item?.categoria)}</div>
        ${colunas(campo("f-qtd", "Quantidade", { tipo: "number", step: "1", valor: item?.qtd ?? 1 }),
                  campo("f-valor", "Valor atual (unidade)", { tipo: "number", step: "0.01", valor: item?.valor_unit || "", placeholder: "vazio = o pago" }))}
        <div class="inv-anexo">
          <div class="inv-anexo-previa" id="f-foto-previa">${fotoAtual ? `<img src="${escapeHtml(fotoAtual)}" alt="">` : icon("camera", { size: 22, color: "var(--color-neutral-500)" })}</div>
          <div style="flex:1;min-width:0">
            <label class="btn btn-secondary" style="display:inline-flex">${icon("upload", { size: 15 })} Subir foto<input type="file" id="f-foto" accept="image/*" hidden></label>
            ${campo("f-foto-url", "ou link da imagem", { tipo: "url", valor: item?.foto_url, placeholder: "https://" })}
            <div class="inv-dica" id="f-foto-aviso"></div>
          </div>
        </div>
      `, { aberta: true })}

      ${secaoForm("sec-compra", "Compra", `
        ${colunas(campo("f-valor-compra", "Valor total pago", { tipo: "number", step: "0.01", valor: item?.valor_compra }),
                  campo("f-data-compra", "Data da compra", { tipo: "date", valor: item?.data_compra }))}
        ${campo("f-loja", "Onde comprou", { valor: item?.loja, placeholder: "ex: Amazon, Kabum" })}
        ${segCampo("f-modalidade", "Comprou como", { presencial: "Presencial", online: "Online" }, item?.modalidade)}
        <div id="f-entrega-bloco" hidden>${campo("f-data-entrega", "Entregue em", { tipo: "date", valor: item?.data_entrega, dica: "Garantia e os 7 dias de arrependimento contam da entrega." })}</div>
        ${segCampo("f-forma", "Pagou com", FORMAS, item?.forma_pagamento || (vinculo ? "cartao" : null))}
        <div id="f-vinculo-bloco" hidden>
          <div class="field"><label>Compra na fatura</label>
            <div style="display:flex;gap:8px;align-items:center">
              <button type="button" class="btn btn-secondary" id="f-vinculo" style="flex:1;justify-content:flex-start;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${vinculo ? escapeHtml(vinculo.rotulo) : "Escolher compra…"}</button>
              <button type="button" class="btn btn-icon btn-secondary" id="f-vinculo-x" title="Remover vínculo" style="${vinculo ? "" : "display:none"}">✕</button>
            </div>
            <div class="inv-dica">Liga o item à compra parcelada ou ao lançamento do cartão — mostra quanto falta pagar.</div>
          </div>
        </div>
        ${segCampo("f-origem", "Origem", ORIGENS, item?.origem)}
        ${campo("f-link", "Link do produto", { tipo: "url", valor: item?.link_url, placeholder: "https://" })}
      `, { aberta: true })}

      ${secaoForm("sec-garantia", "Garantia", `
        ${colunas(campo("f-gar-legal", "Legal (dias)", { tipo: "number", step: "1", valor: item?.garantia_legal_dias ?? 90 }),
                  campo("f-gar-fab", "Fabricante (meses)", { tipo: "number", step: "1", valor: item?.garantia_fabricante_meses ?? "" }),
                  campo("f-gar-est", "Estendida (meses)", { tipo: "number", step: "1", valor: item?.garantia_estendida_meses ?? "" }))}
        <div class="inv-dica">A do fabricante já inclui os 90 dias da lei (vale a maior); a estendida começa quando ela acaba.</div>
      `, { aberta: temAlgum(item, ["garantia_fabricante_meses", "garantia_estendida_meses"]), resumo: item?.garantia_fabricante_meses ? `${item.garantia_fabricante_meses} meses` : "90 dias" })}

      ${secaoForm("sec-seguro", `<label class="inv-check"><input type="checkbox" id="f-seg-tem" ${temSeguro ? "checked" : ""}> Tem seguro</label>`, `
        ${colunas(campo("f-seg-nome", "Seguradora", { valor: item?.seguro_nome, placeholder: "ex: Porto, Apple Care" }),
                  campo("f-seg-apolice", "Apólice", { valor: item?.seguro_apolice }))}
        ${colunas(campo("f-seg-ate", "Válido até", { tipo: "date", valor: item?.seguro_ate }),
                  campo("f-seg-valor", "Custo (R$)", { tipo: "number", step: "0.01", valor: item?.seguro_valor }))}
      `, { aberta: temSeguro })}

      ${secaoForm("sec-situacao", "Situação", `
        ${colunas(selectCampo("f-situacao", "Situação", SITUACOES, item?.situacao || "em_uso"),
                  selectCampo("f-condicao", "Condição", { "": "—", ...CONDICOES }, item?.condicao))}
        <div id="f-emprestado-bloco" hidden>${campo("f-emprestado", "Emprestado para", { valor: item?.emprestado_para })}</div>
        <div id="f-venda-bloco" hidden>${colunas(campo("f-data-venda", "Vendido em", { tipo: "date", valor: item?.data_venda }),
                                                 campo("f-valor-venda", "Valor da venda", { tipo: "number", step: "0.01", valor: item?.valor_venda }))}</div>
      `, { aberta: !!situacaoFora || !!item?.condicao, resumo: SITUACOES[item?.situacao || "em_uso"] })}

      ${secaoForm("sec-detalhes", "Mais detalhes", `
        ${colunas(campo("f-marca", "Marca", { valor: item?.marca }), campo("f-modelo", "Modelo", { valor: item?.modelo }))}
        ${campo("f-serie", "Nº de série / IMEI", { valor: item?.numero_serie })}
        ${campo("f-local", "Onde fica", { valor: item?.local, placeholder: "ex: Escritório" })}
        <div class="field"><label>Descrição</label><textarea class="input" id="f-descricao" rows="2">${escapeHtml(item?.descricao || "")}</textarea></div>
        ${campo("f-obs", "Observações", { valor: item?.obs })}
      `, { aberta: temAlgum(item, ["marca", "modelo", "numero_serie", "local", "descricao", "obs"]) })}
    </div>`,
    actionsHtml: `
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      el.querySelector(".dialog").classList.add("folha-rolavel");
      bindCategoriaField(el);
      const q = (s) => el.querySelector(s);

      // Blocos condicionais: entrega só online; fatura só cartão; "emprestado
      // para" e venda só na situação certa; seguro só com o check ligado.
      const modalidade = () => el.querySelector("input[name=f-modalidade]:checked")?.value || "";
      const radio = (nome) => el.querySelector(`input[name=${nome}]:checked`)?.value || null;
      const atualizarBlocos = () => {
        q("#f-entrega-bloco").hidden = modalidade() !== "online";
        q("#f-vinculo-bloco").hidden = radio("f-forma") !== "cartao";
        q("#f-venda-bloco").hidden = q("#f-situacao").value !== "vendido";
        q("#f-emprestado-bloco").hidden = q("#f-situacao").value !== "emprestado";
        const seg = q("#f-seg-tem").checked;
        q("#sec-seguro .inv-sec-corpo").hidden = !seg;
        if (seg) q("#sec-seguro").open = true;
      };
      el.querySelectorAll("input[name=f-modalidade], input[name=f-forma], #f-situacao, #f-seg-tem").forEach((r) => r.addEventListener("change", atualizarBlocos));
      // O check no <summary> não pode abrir/fechar a seção junto (o clique
      // subiria pro summary e desfaria o que o check acabou de fazer).
      q("#f-seg-tem").closest("label").addEventListener("click", (ev) => ev.stopPropagation());
      atualizarBlocos();

      q("#f-vinculo").addEventListener("click", () => openSeletorCompra((c) => {
        vinculo = { tipo: c.tipo, id: c.id, rotulo: rotuloVinculo(c) };
        vinculoLimpo = false;
        q("#f-vinculo").textContent = vinculo.rotulo;
        q("#f-vinculo-x").style.display = "";
        // Preenche o que a compra já sabe e o formulário ainda não.
        if (!q("#f-valor-compra").value && c.valor_total) q("#f-valor-compra").value = c.valor_total;
        if (!q("#f-data-compra").value && c.data_compra) q("#f-data-compra").value = c.data_compra;
      }));
      q("#f-vinculo-x").addEventListener("click", () => {
        vinculo = null; vinculoLimpo = true;
        q("#f-vinculo").textContent = "Escolher compra…";
        q("#f-vinculo-x").style.display = "none";
      });

      q("#f-foto").addEventListener("change", async () => {
        const f = q("#f-foto").files[0];
        if (!f) return;
        fotoArquivo = await reduzirImagem(f);
        q("#f-foto-previa").innerHTML = `<img src="${URL.createObjectURL(fotoArquivo)}" alt="">`;
      });

      // Link da foto: confere se é IMAGEM mesmo, carregando-a. O erro comum é colar
      // o link da PÁGINA do produto (HTML) — que não carrega em <img> e deixava o
      // card sem foto, sem ninguém dizer por quê. Link de página vai em "Link do
      // produto"; aqui precisa ser o endereço da imagem em si.
      let fotoUrlOk = true;
      let conferindo = null;
      const conferirFotoUrl = () => {
        const url = q("#f-foto-url").value.trim();
        const aviso = q("#f-foto-aviso");
        fotoUrlOk = true;
        aviso.textContent = "";
        if (!url) return Promise.resolve(true);
        if (!/^https?:\/\//i.test(url)) {
          fotoUrlOk = false;
          aviso.textContent = "O link precisa começar com http:// ou https://.";
          return Promise.resolve(false);
        }
        aviso.textContent = "Conferindo a imagem…";
        conferindo = new Promise((res) => {
          const img = new Image();
          const fim = (ok) => {
            if (q("#f-foto-url").value.trim() !== url) return res(true); // mudou no meio: a nova confere sozinha
            fotoUrlOk = ok;
            if (ok) {
              aviso.textContent = "";
              q("#f-foto-previa").innerHTML = `<img src="${escapeHtml(url)}" alt="">`;
            } else {
              aviso.textContent = "Esse link não é uma imagem — parece a página do produto. Abra a imagem, botão direito → \"Copiar endereço da imagem\". O link da página vai em \"Link do produto\".";
            }
            res(ok);
          };
          img.onload = () => fim(true);
          img.onerror = () => fim(false);
          img.src = url;
        });
        return conferindo;
      };
      q("#f-foto-url").addEventListener("change", conferirFotoUrl);
      if (item?.foto_url) conferirFotoUrl();

      q("#f-nfe").addEventListener("change", async () => {
        const f = q("#f-nfe").files[0];
        if (!f) return;
        if (f.size > 10 * 1024 * 1024) { toast("A nota precisa ter até 10 MB", true); q("#f-nfe").value = ""; return; }
        nfeArquivo = f;
        q("#f-nfe-nome").textContent = f.name;
        if (!/\.(pdf|xml)$/i.test(f.name) && !/pdf|xml/.test(f.type)) {
          q("#f-nfe-dica").textContent = "Imagem fica anexada; só PDF e XML são lidos.";
          return;
        }
        q("#f-nfe-dica").textContent = "Lendo a nota…";
        try {
          const lido = await lerNfe(f);
          const preencher = (produto) => {
            const n = aplicarNfe(el, lido, produto, modalidade, atualizarBlocos);
            q("#f-nfe-dica").textContent = n ? `Nota lida: ${n} ${n === 1 ? "campo preenchido" : "campos preenchidos"} (só os que estavam vazios).` : "Nota lida, mas tudo já estava preenchido.";
            // Abre as seções que ganharam conteúdo, senão o preenchimento fica invisível.
            ["sec-garantia", "sec-detalhes"].forEach((id) => { if ([...q(`#${id}`).querySelectorAll("input, textarea")].some((i) => i.value)) q(`#${id}`).open = true; });
          };
          const produtos = lido.produtos || [];
          if (produtos.length > 1) {
            // Nota com vários itens: cada um vira um cadastro, então a escolha é
            // de qual deles ESTE cadastro é.
            const sel = q("#f-nfe-produtos");
            sel.hidden = false;
            sel.innerHTML = `<div class="field"><label>Qual item desta nota é este cadastro?</label><select class="input" id="f-nfe-produto">${produtos.map((p, i) => `<option value="${i}">${escapeHtml(p.nome)} — ${fmtBRL(p.valor_total)}</option>`).join("")}</select></div>`;
            preencher(produtos[0]);
            q("#f-nfe-produto").addEventListener("change", (ev) => preencher(produtos[Number(ev.target.value)]));
          } else {
            preencher(produtos[0] || null);
          }
        } catch (err) {
          q("#f-nfe-dica").textContent = err.message;
        }
      });

      q("#btn-save").addEventListener("click", async () => {
        const num = (s) => { const v = parseFloat(q(s).value); return Number.isFinite(v) ? v : null; };
        const txt = (s) => (q(s).value || "").trim() || null;
        const seg = q("#f-seg-tem").checked;
        const payload = {
          item: (q("#f-item").value || "").trim(),
          categoria: lerCategoria(el),
          marca: txt("#f-marca"), modelo: txt("#f-modelo"), numero_serie: txt("#f-serie"),
          descricao: txt("#f-descricao"), local: txt("#f-local"),
          condicao: q("#f-condicao").value || null,
          situacao: q("#f-situacao").value || "em_uso",
          emprestado_para: q("#f-situacao").value === "emprestado" ? txt("#f-emprestado") : null,
          data_venda: q("#f-situacao").value === "vendido" ? txt("#f-data-venda") : null,
          valor_venda: q("#f-situacao").value === "vendido" ? num("#f-valor-venda") : null,
          valor_compra: num("#f-valor-compra"), data_compra: txt("#f-data-compra"),
          modalidade: modalidade() || null,
          origem: radio("f-origem"), forma_pagamento: radio("f-forma"),
          data_entrega: modalidade() === "online" ? txt("#f-data-entrega") : null,
          loja: txt("#f-loja"), link_url: txt("#f-link"),
          garantia_legal_dias: num("#f-gar-legal") ?? 90,
          garantia_fabricante_meses: num("#f-gar-fab"), garantia_estendida_meses: num("#f-gar-est"),
          qtd: num("#f-qtd") || 1,
          valor_unit: num("#f-valor") || 0,
          obs: txt("#f-obs"),
          // Check desligado = sem seguro: limpa tudo, senão "desmarcar" não
          // apagaria nada e o sino continuaria avisando a validade.
          seguro_nome: seg ? txt("#f-seg-nome") : null, seguro_apolice: seg ? txt("#f-seg-apolice") : null,
          seguro_ate: seg ? txt("#f-seg-ate") : null, seguro_valor: seg ? num("#f-seg-valor") : null,
          foto_url: txt("#f-foto-url"), nfe_chave: (txt("#f-nfe-chave") || "").replace(/\s/g, "") || null,
        };
        if (vinculo && radio("f-forma") === "cartao") { payload.compra_id = vinculo.tipo === "compra" ? vinculo.id : null; payload.lancamento_id = vinculo.tipo === "lancamento" ? vinculo.id : null; }
        else if (vinculo || vinculoLimpo || !item?.id) { payload.compra_id = null; payload.lancamento_id = null; }
        if (!payload.item) { toast("Informe o nome do item", true); q("#sec-item").open = true; q("#f-item").focus(); return; }
        // `categoria` é NOT NULL na tabela.
        if (!payload.categoria) { toast("Informe a categoria", true); q("#sec-item").open = true; return; }
        if (payload.nfe_chave && !/^\d{44}$/.test(payload.nfe_chave)) { toast("A chave da NF-e tem 44 dígitos", true); return; }
        if (payload.foto_url) {
          if (conferindo) await conferindo;
          if (!fotoUrlOk) { toast("O link da foto não é uma imagem — troque ou apague o campo", true); q("#sec-item").open = true; q("#f-foto-url").focus(); return; }
        }

        const liberar = botaoOcupado(q("#btn-save"), "Salvando…");
        try {
          let id = item?.id;
          // Sem id é cadastro novo, mesmo vindo pré-preenchido (ex.: "Guardar no Inventário" do Lançar).
          if (id) await put(`/api/equipamentos/${id}`, payload);
          else id = (await post("/api/equipamentos", payload)).id;
          // Anexos sobem DEPOIS do item existir (precisam do id); um erro aqui não
          // desfaz o cadastro — o texto já está salvo, e a foto dá pra subir de novo.
          if (fotoArquivo) await subirAnexo(id, "foto", fotoArquivo, "foto.jpg");
          if (nfeArquivo) await subirAnexo(id, "nfe", nfeArquivo, nfeArquivo.name);
          close(); toast("Salvo"); onSaved();
        } catch (err) { liberar(); toast(err.message, true); }
      });
    },
  });
}

async function lerNfe(file) {
  const fd = new FormData();
  fd.append("file", file, file.name);
  const r = await fetch("/api/inventario/ler_nfe", { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || "Não consegui ler a nota");
  return j;
}

// Preenche SÓ o que está vazio: a nota é sugestão, o que a pessoa já digitou
// vale mais. Devolve quantos campos foram preenchidos.
function aplicarNfe(el, lido, produto, modalidadeAtual, aoMudar) {
  const q = (s) => el.querySelector(s);
  let n = 0;
  const poe = (sel, valor) => {
    const inp = q(sel);
    if (!inp || valor === null || valor === undefined || valor === "" || (inp.value || "").trim()) return;
    inp.value = valor;
    n++;
  };
  poe("#f-nfe-chave", lido.chave);
  poe("#f-loja", lido.loja);
  poe("#f-data-compra", lido.data);
  if (produto) {
    poe("#f-item", produto.nome);
    poe("#f-descricao", produto.descricao);
    poe("#f-modelo", produto.modelo);
    poe("#f-marca", produto.marca);
    poe("#f-serie", produto.numero_serie);
    poe("#f-gar-fab", produto.garantia_fabricante_meses);
    if (produto.qtd && produto.qtd !== 1 && (q("#f-qtd").value === "1" || !q("#f-qtd").value)) { q("#f-qtd").value = produto.qtd; n++; }
    // Valor pago: com um produto só, o total da nota (inclui frete — foi o que
    // saiu da conta); com vários, a parte deste produto.
    poe("#f-valor-compra", (lido.produtos || []).length > 1 ? produto.valor_total : (lido.valor_total ?? produto.valor_total));
  } else {
    poe("#f-valor-compra", lido.valor_total);
  }
  // DANFE é documento fiscal brasileiro: compra nacional, salvo escolha anterior.
  const origem = el.querySelector("input[name=f-origem][value=nacional]");
  if (origem && !el.querySelector("input[name=f-origem]:checked")) { origem.checked = true; n++; }
  if (lido.online && !modalidadeAtual()) {
    el.querySelector("input[name=f-modalidade][value=online]").checked = true;
    n++;
    aoMudar();
  }
  return n;
}

async function subirAnexo(id, tipo, blob, nome) {
  const fd = new FormData();
  fd.append("tipo", tipo);
  fd.append("file", blob, nome);
  const r = await fetch(`/api/equipamentos/${id}/anexos`, { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || `Falha ao subir ${tipo}`);
  return j;
}

// Encolhe a foto pra no máximo 1280px e JPEG antes de subir: uma foto de celular
// tem 3–8 MB e o banco (que é o backup) ia crescer por foto o que cresce por ano
// de lançamentos. createImageBitmap já aplica a orientação do EXIF. Se qualquer
// passo falhar (formato que o navegador não decodifica), sobe o arquivo original.
async function reduzirImagem(file, max = 1280, qualidade = 0.82) {
  try {
    const bmp = await createImageBitmap(file);
    const escala = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * escala);
    c.height = Math.round(bmp.height * escala);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", qualidade));
    return blob || file;
  } catch {
    return file;
  }
}

// ---------------------------------------------------------------------------
// Seletor "Pago com"
// ---------------------------------------------------------------------------
function openSeletorCompra(onEscolher) {
  let timer = null;
  const { el, close } = openModal({
    title: "Pago com",
    width: "480px",
    bodyHtml: `
      <input class="input" id="sel-q" placeholder="Buscar compra ou lançamento do cartão…" autocomplete="off">
      <div id="sel-lista" style="margin-top:10px"><div class="loading-hint">Carregando…</div></div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button>`,
    onMount: (root) => {
      root.querySelector(".dialog").classList.add("folha-rolavel");
      const lista = root.querySelector("#sel-lista");
      const buscar = async () => {
        const q = root.querySelector("#sel-q").value.trim();
        let cands = [];
        try { cands = await get(`/api/inventario/compras?q=${encodeURIComponent(q)}`); }
        catch (err) { lista.innerHTML = `<div class="text-muted">${escapeHtml(err.message)}</div>`; return; }
        lista.innerHTML = cands.length ? cands.map((c, i) => `
          <div class="row" data-i="${i}" style="cursor:pointer">
            ${badgeHtml(c.item)}
            <div style="flex:1;min-width:0">
              <div style="font:600 13.5px var(--font-body);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.item)}</div>
              <div style="font-size:11.5px;color:var(--color-neutral-600)">${[c.mes, c.parcelas > 1 ? `${c.parcelas}× parcelado` : (c.tipo === "lancamento" ? "cartão" : "compra"), c.banco].filter(Boolean).map(escapeHtml).join(" · ")}</div>
            </div>
            <div class="privacy-value" style="flex:none;font:700 13.5px var(--font-heading)">${fmtBRL(c.valor_total)}</div>
          </div>`).join("") : `<div class="text-muted" style="text-align:center;padding:14px 0">Nada encontrado</div>`;
        lista.querySelectorAll("[data-i]").forEach((r) => r.addEventListener("click", () => { onEscolher(cands[Number(r.dataset.i)]); close(); }));
      };
      root.querySelector("#sel-q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(buscar, 250); });
      buscar();
      setTimeout(() => root.querySelector("#sel-q").focus(), 50);
    },
  });
  return { el, close };
}
