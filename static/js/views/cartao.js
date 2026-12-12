import { get, post, put, del, postForm } from "../api.js";
import { fmtBRL, fmtBRLHtml, escapeHtml, fmtCurto, fmtDiaMes, fmtDate } from "../format.js";
import { icon } from "../icons.js";
import { navigate } from "../router.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector } from "../months.js";
import { openModal, toast, confirmDialog, botaoOcupado } from "../ui.js";
import { emptyState } from "../empty.js";
import { getFaturaDoMes } from "../cartao-shared.js";
import { badgeHtml, brandIcon, colorFor } from "../badge-color.js";
import { agruparPorCategoriaHtml, bindGruposResumo } from "../agrupar-categoria.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { abrirNovoLancamento } from "./addLancamento.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { periodoFieldsHtml } from "./assinaturas.js";
import { anexosLancamentoHtml, bindAnexosLancamento } from "../anexos-lancamento.js";
import { EH_PJ } from "../state.js";

// Este arquivo desenha a tela "Cartão" (fatura do mês).
// Funções que tem aqui, na ordem que aparecem no arquivo:
// - renderCartao       -> roda quando a tela abre
// - shell               -> monta o esqueleto fixo da tela (cabeçalho, botões, etc)
// - loadContent         -> busca as compras do mês e desenha a lista
// - itemRow             -> monta o HTML de uma linha da lista (uma compra)
// - openEditLancamento  -> popup de editar/excluir uma compra normal
// - openEditParcela     -> popup de editar/excluir um parcelamento inteiro
// - openParceladoModal  -> popup de cadastrar uma compra parcelada nova
// - openImportFaturaPdf -> popup de importar fatura em PDF
// - openPlanoFaturaModal / cabecalhoFaturaHtml -> tela de revisão do que a fatura traz
// - openImportExtrato   -> popup de importar extrato OFX/CSV
// - openImportLocalModal / showImportLocalResults -> importar da pasta Extrato/ do computador

let items = [];
let visiveis = []; // o que o filtro deixou na tela; é neste índice que o clique resolve

// Ponto de entrada da tela: roda toda vez que o usuário clica em "Cartão" no menu.
// Monta o esqueleto da tela (shell), liga os botões nos seus cliques,
// e manda buscar/desenhar a lista de compras do mês (loadContent).
export async function renderCartao(params = {}) {
  await ensureMonthsLoaded();
  const root = document.getElementById("view-cartao");
  root.innerHTML = shell();
  bindAcoesHeader(root);
  await loadContent(root);
  // Vindo do "Importar fatura" do Dashboard. Limpa o parâmetro, senão voltar pra esta
  // rota pelo histórico reabriria o popup.
  if (params.importar) {
    history.replaceState(null, "", "#cartao");
    openImportFaturaPdf(root);
  }
}

// Monta o "esqueleto" fixo da tela (cabeçalho, os 3 botões de importar, e o
// espaço vazio #cartaoList onde a lista de compras entra depois).
// IMPORTANTE: a ordem desse texto = a ordem que aparece na tela. Pra mudar a
// ordem visual de algo aqui dentro, é só mudar a ordem das linhas abaixo.
function shell() {
  return `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>${EH_PJ ? "Cartão corporativo" : "Fatura do cartão"}</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll">
      <div id="cartaoList"></div>
    </div>
  `;
}

// Busca as compras do mês atual e desenha a lista dentro de #cartaoList.
// Roda logo que a tela abre, e de novo toda vez que o usuário troca de mês
// no seletor (veja bindMonthSelector logo abaixo).
async function loadContent(root) {
  const list = root.querySelector("#cartaoList");
  const m = currentMonth();
  if (!m) { list.innerHTML = emptyState(null, "Nenhum mês cadastrado"); return; }
  list.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  items = await getFaturaDoMes(m.id);
  const filtros = filtrosDe(items);
  const acoes = [
    { label: "Nova compra", icon: "plus", onClick: (b) => abrirNovoLancamento({ tipo: "cartao", origem: b }) },
    { label: "Compra parcelada", icon: "calendar", onClick: () => openParceladoModal(root) },
    { label: "Importar PDF", icon: "file-text", onClick: () => openImportFaturaPdf(root) },
    { label: "Importar OFX/CSV", icon: "upload", onClick: () => openImportExtrato(root) },
    { label: "Pasta Extrato", icon: "download", onClick: () => openImportLocalModal(root) },
    { label: "Revisar duplicatas", icon: "filter", onClick: () => openDuplicatas(root) },
  ];
  list.innerHTML = `
    ${monthSelectorHtml("cart")}
    ${filtros.length > 2 ? `<div class="filtros" role="group" aria-label="Filtrar a fatura">${filtros.map((f, i) => `<button type="button" data-filtro="${i}" aria-pressed="${i === 0}">${escapeHtml(f.nome)}</button>`).join("")}</div>` : ""}
    <div id="faturaCorpo"></div>
  `;
  bindMonthSelector(list, "cart", () => loadContent(root));
  const corpo = list.querySelector("#faturaCorpo");
  const pintar = (f) => {
    visiveis = items.filter(f.casa);
    corpo.innerHTML = faturaHtml(m, visiveis, acoes, f);
    bindAcoesCards(corpo, acoes);
    bindGruposResumo(corpo);
  };
  pintar(filtros[0]);
  list.querySelectorAll("[data-filtro]").forEach((b) => b.addEventListener("click", () => {
    list.querySelectorAll("[data-filtro]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
    pintar(filtros[Number(b.dataset.filtro)]);
  }));
  // Delegado: o filtro redesenha só o corpo, e o clique tem que continuar valendo.
  corpo.addEventListener("click", (e) => {
    if (e.target.closest("[data-ir-assinaturas]")) { navigate("assinaturas"); return; }
    const el = e.target.closest("[data-idx]");
    if (!el) return;
    // O índice é da lista SEM assinaturas (elas viram uma linha só, ver assinaturasNoCartaoHtml).
    const item = visiveis.filter((i) => !i.ehAssinatura)[Number(el.dataset.idx)];
    // Assinatura é editada em Assinaturas, e não pelo popup daqui: lá estão a
    // periodicidade e o vencimento, que são o que a faz se repetir sozinha e o que
    // o sino usa pra avisar. Duas portas pra mesma linha, uma delas sem metade dos
    // campos, é como se perde a metade que não aparece.
    if (item.ehAssinatura) navigate("assinaturas");
    else if (item.ehEstorno) navigate("entradas");
    else if (item.kind === "lancamento") openEditLancamento(item, () => loadContent(root));
    else openEditParcela(item, () => loadContent(root));
  });
}

// A cor vem da marca, a mesma do logo; banco sem marca cadastrada usa a cor da inicial.
export function corDoBanco(banco) {
  return brandIcon(`Banco ${banco}`)?.color || colorFor(banco);
}

// Um banco pode ter vários finais (físico e virtuais): mostra dois e conta o resto.
function finaisHtml(lista) {
  const finais = [...new Set(lista.map((i) => i.finalCartao).filter(Boolean))].sort();
  if (!finais.length) return "";
  const resto = finais.length > 2 ? ` +${finais.length - 2}` : "";
  return `<div class="cartao-sub">•••• ${finais.slice(0, 2).join(" · ")}${resto}</div>`;
}

// "Todos", um por banco e "Parcelas" (a parcela não tem banco gravado).
function filtrosDe(lista) {
  const bancos = [...new Set(lista.map((i) => i.banco).filter(Boolean))].sort();
  return [
    { nome: "Todos", casa: () => true },
    ...bancos.map((b) => ({ nome: b, banco: b, casa: (i) => i.banco === b })),
    ...(lista.some((i) => i.kind === "parcela") ? [{ nome: "Parcelas", casa: (i) => i.kind === "parcela" }] : []),
  ];
}

function faturaHtml(m, lista, acoes, filtro) {
  const total = lista.reduce((s, i) => s + i.valor, 0);
  const parcelas = lista.filter((i) => i.kind === "parcela").reduce((s, i) => s + i.valor, 0);
  // Dito à parte porque o Dashboard as mostra numa fatia própria ("Assinaturas").
  const assinaturas = lista.filter((i) => i.ehAssinatura).reduce((s, i) => s + i.valor, 0);
  // "Banco " é o que faz "Inter" casar com a marca sem pegar "internet" (ver brand-icons.js).
  const bancos = [...new Set(lista.map((i) => i.banco).filter(Boolean))].slice(0, 3);
  return `<div class="duas-col"><aside class="col-resumo"><div class="metal cartao-fisico"${filtro.banco ? ` style="--cor-banco:${corDoBanco(filtro.banco)}"` : ""}>
      <div>
        <div class="metal-tit">Fatura de ${escapeHtml(m.nome)}</div>
        <div class="cartao-nome">${filtro.nome === "Todos" ? "Todos os cartões" : escapeHtml(filtro.nome)}</div>
      </div>
      <div class="cartao-base">
        <div style="min-width:0">
          <div class="fig md privacy-value">${fmtBRLHtml(total)}</div>
          <div class="cartao-sub privacy-value">${[parcelas && `${fmtBRL(parcelas)} em parcelas`, assinaturas && `${fmtBRL(assinaturas)} em assinaturas`].filter(Boolean).join(" · ") || "sem parcelas"}</div>
        </div>
        <div class="cartao-dir">
          ${bancos.length ? `<div class="cartao-logos">${bancos.map((b) => `<span class="cartao-logo" style="--cor-logo:${corDoBanco(b)}">${escapeHtml(b)}</span>`).join("")}</div>` : ""}
          ${filtro.banco ? finaisHtml(lista) : ""}
          <div class="cartao-sub">${lista.length} ${lista.length === 1 ? "lançamento" : "lançamentos"}</div>
        </div>
      </div>
    </div>
    ${acoesCardsHtml(acoes)}
    ${ondeMaisGastouHtml(lista, total)}</aside>
    <div class="col-lista">${lista.length ? gruposHtml(lista.filter((i) => !i.ehAssinatura)) + assinaturasNoCartaoHtml(lista) : emptyState(null, "Nenhum lançamento este mês ainda")}</div></div>`;
}

// Assinatura cobrada no cartão entra no total (foi cobrada aqui), mas aparece como
// UMA linha que leva a Assinaturas — listá-las de novo item a item lia como
// duplicata da outra tela.
function assinaturasNoCartaoHtml(lista) {
  const assin = lista.filter((i) => i.ehAssinatura);
  if (!assin.length) return "";
  const soma = assin.reduce((s, i) => s + i.valor, 0);
  return `<div class="row" data-ir-assinaturas style="cursor:pointer">
    <div class="badge" style="background:var(--color-neutral-700)">${icon("repeat", { size: 18, color: "#fff" })}</div>
    <div style="flex:1;min-width:0"><div style="font:600 14px var(--font-body)">Assinaturas neste cartão</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${assin.length} ${assin.length === 1 ? "cobrança" : "cobranças"} · ver em Assinaturas</div></div>
    <div class="privacy-value" style="font:700 14px var(--font-heading);flex:none">${fmtBRL(soma)}</div>
  </div>`;
}

function ondeMaisGastouHtml(lista, total) {
  const porCat = new Map();
  for (const i of lista) {
    const c = i.categoria || "A categorizar";
    porCat.set(c, (porCat.get(c) || 0) + i.valor);
  }
  if (porCat.size < 2 || total <= 0) return "";
  const top = [...porCat].sort((a, b) => b[1] - a[1]).slice(0, 4);
  return `<div class="card elev-sm bloco">
    <div class="bloco-h" style="margin-bottom:4px"><h4>Onde mais gastou</h4></div>
    ${top.map(([c, v], i) => `<button class="cat" type="button" data-ir-grupo="${i}">
      <span class="cat-l"><span>${escapeHtml(c)}</span><b class="privacy-value">${fmtBRL(v)}</b></span>
      <span class="barra"><i style="width:${Math.max(0, (v / total) * 100).toFixed(1)}%"></i></span>
    </button>`).join("")}
  </div>`;
}

// Agrupa a fatura por categoria com subtotal — ver agrupar-categoria.js, o mesmo
// módulo que desenha as Entradas. Aqui os grupos saem do maior gasto pro menor
// (na fatura a pergunta natural é "onde gastei mais"); dentro de cada grupo a
// ordem é alfabética, igual nas Entradas.
function gruposHtml(lista) {
  return agruparPorCategoriaHtml(lista, { renderRow: itemRow, ordemDosGrupos: "valor", comFaixa: false });
}

// Monta o HTML de UMA linha da lista (uma compra ou uma parcela).
// Chamada uma vez pra cada item, dentro de gruposHtml em loadContent.
function itemRow(it, idx) {
  // Fica no bloco de vidro como as outras telas, mas o conteúdo é próprio da
  // fatura, que carrega mais informação que uma lista comum:
  //   [ícone]  descrição                    valor
  //            parcela 3/10 (destacada)     total da compra
  // A parcela volta a ter cor de destaque — é a informação que diferencia esta
  // tela — e o total da compra ganha a coluna da direita, embaixo do valor, em
  // vez de disputar a linha de baixo com o resto.
  const ehParcela = it.kind === "parcela";
  // A data da compra abre a linha de baixo ("12/ago · Alimentação · Nubank"), e não
  // a de cima: quem procura uma compra procura pelo NOME dela, e a data disputando
  // o começo da linha do título empurraria a descrição pras reticências.
  // Some quando não há data — a maioria do histórico foi importada antes de
  // lancamentos.data_compra existir, e um "—" ali seria ruído em toda linha antiga.
  //
  // Na parcela ela abre a linha do MESMO jeito ("06/ago · parcela 1/10"), e não
  // depois com um "compra em" explicando que é a data da compra original: ali sobram
  // 151px (a coluna da direita leva o "total R$ 4.800,00"), e "parcela 1/10 · compra
  // em 06/ago" mede 178 — quebrava em duas linhas, deixando só as parcelas mais
  // altas que o resto da lista. Abrindo, cabe em 114 e a data fica no mesmo lugar em
  // TODA linha da tela, que é o que dispensa o rótulo: se em toda linha o primeiro
  // campo é a data da compra, numa parcela ele não pode significar outra coisa.
  const data = fmtDiaMes(it.dataCompra);
  const sub = ehParcela
    ? `<div style="font:600 11.5px var(--font-body);color:var(--color-accent-400);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${data ? `<span style="font-weight:500;color:var(--color-neutral-600)">${data} · </span>` : ""}parcela ${it.parcelaAtual}/${it.parcelaTotal}${it.finalCartao ? ` · ••${it.finalCartao}` : ""}</div>`
    : `<div style="font-size:11.5px;color:var(--color-neutral-600);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml([data, [it.banco, it.finalCartao && `••${it.finalCartao}`].filter(Boolean).join(" "), it.categoria || "A categorizar"].filter(Boolean).join(" · "))}</div>`;
  const totalCompra = ehParcela
    ? `<div class="privacy-value" style="font-size:10.5px;color:var(--color-neutral-600);white-space:nowrap">total ${fmtBRL(it.valorTotal)}</div>`
    : it.ehAssinatura
      // Marca discreta, embaixo do valor, no lugar onde a parcela já põe o "total da
      // compra" — é a coluna que existe pra qualificar a cobrança. Diz também que
      // tocar leva pra outra tela, que é o único jeito de a linha não parecer
      // clicável-igual-às-outras e abrir coisa diferente.
      ? `<div style="font-size:10.5px;color:var(--color-neutral-600);white-space:nowrap">assinatura</div>`
      : "";
  return `<div class="row${it.banco ? " linha-banco" : ""}" data-idx="${idx}" style="cursor:pointer${it.banco ? `;--cor-banco:${corDoBanco(it.banco)}` : ""}">
    ${badgeHtml(it.descricao)}
    <div style="flex:1;min-width:0">
      <div style="font:600 14px var(--font-body);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(it.descricao)}</div>
      ${sub}
    </div>
    <div style="flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:1px">
      <div class="privacy-value" style="font:700 14px var(--font-heading)">${fmtBRL(it.valor)}</div>
      ${totalCompra}
    </div>
  </div>`;
}

// Abre o popup de "editar compra" quando clica numa linha normal da lista.
// Salvar chama a API pra atualizar o lançamento; excluir chama a API pra apagar.
function openEditLancamento(item, onSaved) {
  openModal({
    title: "Editar compra",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Descrição</label><input class="input" id="f-desc" value="${escapeHtml(item.descricao || "")}"></div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("cartao", item.categoria)}</div>
      <div class="field" style="margin-bottom:10px"><label>Valor</label><input class="input" id="f-val" type="number" step="0.01" value="${item.valor ?? ""}"></div>
      <!-- Data da compra: vem preenchida do import da fatura, e é editável pra dar
           um caminho ao que foi lançado à mão (ou importado antes da coluna existir)
           sem obrigar a reimportar o PDF. Vazio continua sendo válido — a linha só
           não mostra data. Não influencia em que mês o lançamento está: quem manda
           nisso é o month_id, e ele não muda aqui. -->
      <div class="field" style="margin-bottom:10px"><label>Data da compra (opcional)</label><input class="input" id="f-data" type="date" value="${escapeHtml(item.dataCompra || "")}"></div>
      ${anexosLancamentoHtml()}
    `,
    actionsHtml: `
      <button class="btn btn-danger" id="btn-del">Excluir</button>
      <button class="btn btn-secondary" id="btn-assinatura">${icon("repeat", { size: 16 })}Marcar como assinatura</button>
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      bindCategoriaField(el);
      bindAnexosLancamento(el, item?.id);
      el.querySelector("#btn-save").addEventListener("click", async () => {
        try {
          await put(`/api/lancamentos/${item.id}`, {
            descricao: el.querySelector("#f-desc").value.trim(),
            categoria: lerCategoria(el),
            valor: parseFloat(el.querySelector("#f-val").value) || 0,
            data_compra: el.querySelector("#f-data").value || null,
          });
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-del").addEventListener("click", async () => {
        if (!(await confirmDialog("Excluir esta compra?"))) return;
        try { await del(`/api/lancamentos/${item.id}`); close(); toast("Excluído"); onSaved(); }
        catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-assinatura").addEventListener("click", () => {
        close();
        openMarcarAssinaturaModal(item, onSaved);
      });
    },
  });
}

// Pra quando a importação da fatura em PDF não reconhece uma assinatura (o casamento é
// por palavra-chave contra uma lista fixa, ver ASSINATURAS_CONHECIDAS/classificar_assinatura
// em app.py — qualquer serviço fora dela cai aqui como compra normal). Move o lançamento de
// Cartão pra Assinaturas mudando só o `tipo` — mesma linha, mesma tabela, PUT genérico.
//
// Periodicidade é obrigatória e SEM default silencioso pra anual/bienal: _gerar_fixos_do_mes
// (app.py) copia pro mês seguinte QUALQUER assinatura com periodicidade='mensal' (que é o
// valor padrão da coluna) — se o usuário não escolhesse nada, uma compra única vendida
// como "mensal" por acidente começaria a se repetir sozinha todo mês, pra sempre. Anual/
// bienal também exigem dia+mês (e ano, no bienal) porque é isso que o sino de vencimento
// (buscar_lancamentos_vencendo) precisa pra saber quando avisar — sem isso a assinatura
// nunca apareceria lá.
function openMarcarAssinaturaModal(item, onSaved) {
  const it = { ...item, periodicidade: item.periodicidade || "mensal" };
  openModal({
    title: `Marcar como assinatura`,
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 12px">"${escapeHtml(item.descricao || "")}" sai de Cartão e passa a aparecer em Assinaturas.</p>
      <div class="field" style="margin-bottom:10px"><label>Periodicidade</label>
        <select class="input" id="f-per">
          <option value="mensal" selected>Mensal</option>
          <option value="anual">Anual</option>
          <option value="bienal">Bienal</option>
        </select>
      </div>
      ${periodoFieldsHtml(it)}
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Confirmar</button>`,
    onMount: (el, close) => {
      const perSel = el.querySelector("#f-per");
      perSel.addEventListener("change", () => {
        el.querySelector("#f-per-recorrente").style.display = perSel.value === "mensal" ? "none" : "";
        el.querySelector("#f-ano-wrap").style.display = perSel.value === "bienal" ? "" : "none";
      });
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const per = perSel.value;
        const payload = { tipo: "assinatura", periodicidade: per };
        if (per !== "mensal") {
          const mes = parseInt(el.querySelector("#f-mes-venc").value) || null;
          const dia = parseInt(el.querySelector("#f-dia-venc").value) || null;
          if (!mes || !dia) { toast("Informe o dia e o mês da cobrança", true); return; }
          payload.mes_vencimento = mes;
          payload.dia_vencimento = dia;
          payload.ano_vencimento = per === "bienal" ? (parseInt(el.querySelector("#f-ano-venc").value) || null) : null;
        }
        try {
          await put(`/api/lancamentos/${item.id}`, payload);
          close();
          toast("Movido para Assinaturas");
          onSaved();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Abre o popup de "editar compra parcelada" quando clica numa parcela da lista.
// A mudança vale pro parcelamento inteiro, não só pra essa parcela mostrada.
function openEditParcela(item, onSaved) {
  openModal({
    title: "Editar compra parcelada",
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">Alterações valem para o parcelamento inteiro, não só esta parcela.</p>
      <div class="field" style="margin-bottom:10px"><label>Item</label><input class="input" id="f-item" value="${escapeHtml(item.descricao || "")}"></div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("cartao", item.categoria)}</div>
      <div class="field" style="margin-bottom:10px"><label>Valor total da compra</label><input class="input" id="f-total" type="number" step="0.01" value="${item.valorTotal ?? ""}"></div>
      <div class="field"><label>Número de parcelas</label><input class="input" id="f-parc" type="number" min="2" value="${item.parcelaTotal ?? ""}"></div>
    `,
    actionsHtml: `
      <button class="btn btn-danger" id="btn-del">Excluir parcelamento inteiro</button>
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      bindCategoriaField(el);
      el.querySelector("#btn-save").addEventListener("click", async () => {
        try {
          await put(`/api/compras_vendas/${item.id}`, {
            item: el.querySelector("#f-item").value.trim(),
            categoria: lerCategoria(el),
            valor_unit: parseFloat(el.querySelector("#f-total").value) || 0,
            qtd: 1,
            parcelas: parseInt(el.querySelector("#f-parc").value) || 1,
          });
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-del").addEventListener("click", async () => {
        if (!(await confirmDialog("Excluir este parcelamento inteiro?"))) return;
        try { await del(`/api/compras_vendas/${item.id}`); close(); toast("Excluído"); onSaved(); }
        catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Abre o popup de cadastrar uma compra parcelada nova (botão "+ Compra parcelada").
function openParceladoModal(root) {
  openModal({
    title: "Compra parcelada",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Item</label><input class="input" id="f-item" placeholder="ex: iPhone 15"></div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("compra", "")}</div>
      <div class="field" style="margin-bottom:10px"><label>Valor total da compra</label><input class="input" id="f-total" type="number" step="0.01" placeholder="R$ 0,00"></div>
      <div class="field"><label>Número de parcelas</label><input class="input" id="f-parc" type="number" min="2" value="2"></div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-save">Salvar</button>`,
    onMount: (el, close) => {
      bindCategoriaField(el);
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const m = currentMonth();
        const payload = {
          tipo: "compra",
          item: el.querySelector("#f-item").value.trim(),
          categoria: lerCategoria(el),
          valor_unit: parseFloat(el.querySelector("#f-total").value) || 0,
          qtd: 1,
          parcelas: parseInt(el.querySelector("#f-parc").value) || 2,
          month_id: m.id,
        };
        if (!payload.item) { toast("Informe o item", true); return; }
        try { await post("/api/compras_vendas", payload); close(); toast("Salvo"); await loadContent(root); }
        catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Abre o popup de importar uma fatura em PDF (botão "Importar PDF").
function openImportFaturaPdf(root) {
  openModal({
    title: "Importar fatura em PDF",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Arquivo PDF</label><input class="input" id="f-file" type="file" accept="application/pdf"></div>
      <div class="field"><label>Senha (se o PDF for protegido)</label><input class="input" id="f-senha" type="password"></div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Analisar</button>`,
    onMount: (el, close) => {
      const btn = el.querySelector("#btn-go");
      btn.addEventListener("click", async () => {
        const file = el.querySelector("#f-file").files[0];
        if (!file) { toast("Selecione um arquivo", true); return; }
        const senha = el.querySelector("#f-senha").value;
        const fd = new FormData();
        fd.append("file", file);
        fd.append("senha", senha);
        // Ler o PDF é a única coisa lenta do app inteiro (segundos, e mais no APK),
        // então o botão vira spinner e trava a folha — ver botaoOcupado. O `liberar`
        // é chamado só no erro: no sucesso a folha já foi fechada e o nó não existe
        // mais, e devolver o rótulo antes de trocar de tela deixaria o "Analisar"
        // piscar de volta no último quadro.
        const liberar = botaoOcupado(btn, "Analisando…");
        try {
          const plano = await postForm("/api/import/fatura_pdf/preview", fd);
          close();
          openPlanoFaturaModal(root, file, senha, plano);
        } catch (e) { liberar(); toast(e.message, true); }
      });
    },
  });
}

// Prévia do import de fatura (ver /api/import/fatura_pdf/preview) — mostra tudo que
// seria gravado, separado pelo destino que cada linha vai tomar no app, e deixa
// desmarcar o que não deve entrar. Mesma ideia da prévia do relatório de
// investimentos; aqui serve pra casos como uma compra que virou parcelamento e já
// está lançada de outro jeito, ou uma linha que você prefere controlar à mão.
function openPlanoFaturaModal(root, file, senha, plano) {
  const GRUPOS = [
    ["cartao", "Compras no cartão"],
    ["assinaturas", "Assinaturas"],
    ["parceladas", "Compras parceladas"],
    ["estornos", "Estornos (entram como entrada)"],
  ];
  const linha = (it) => `
    <label class="row" style="gap:8px;cursor:pointer">
      <input type="checkbox" data-key="${escapeHtml(it.key)}" checked>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px">${escapeHtml(it.descricao)}</div>
        <div style="font-size:11px;color:var(--color-neutral-500)">
          ${escapeHtml([fmtDiaMes(it.data), it.categoria].filter(Boolean).join(" · "))}${it.parcela_total ? `<span class="privacy-value"> · parcela ${it.parcela_atual}/${it.parcela_total} · total ${fmtBRL(it.valor_total)}</span>` : ""}
        </div>
      </div>
      <div class="privacy-value" style="font-size:13px;font-weight:600">${fmtBRL(it.valor)}</div>
    </label>`;
  const corpo = GRUPOS
    .filter(([k]) => (plano[k] || []).length)
    .map(([k, titulo]) => `
      <div style="font-size:11px;text-transform:uppercase;font-weight:700;color:var(--color-neutral-500);margin:14px 0 6px">${titulo} (${plano[k].length})</div>
      ${plano[k].map(linha).join("")}`)
    .join("");

  openModal({
    title: "Revisar importação",
    width: "480px",
    bodyHtml: `
      ${cabecalhoFaturaHtml(plano.fatura)}
      ${plano.ja_importada ? `<p class="aviso-fatura">Este mesmo arquivo já foi importado em ${escapeHtml(new Date(plano.ja_importada).toLocaleDateString("pt-BR"))}. O que já está no app não entra de novo.</p>` : ""}
      <p class="text-muted" style="font-size:12.5px;margin:0 0 4px">Desmarque o que não quer gravar. Nada foi salvo ainda.</p>
      ${corpo || `<p style="margin:12px 0">Nada reconhecido nesta fatura.</p>`}
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-confirmar">Confirmar importação</button>`,
    onMount: (el, close) => {
      const btn = el.querySelector("#btn-confirmar");
      btn.addEventListener("click", async () => {
        const aceitos = [...el.querySelectorAll("[data-key]:checked")].map((c) => c.dataset.key);
        const fd = new FormData();
        // `token` é o plano que a prévia já parseou: com ele o servidor não relê o
        // PDF, e o Confirmar responde na hora em vez de repetir a análise inteira.
        // O arquivo vai JUNTO de propósito — o token vive na memória do processo, e
        // o Android mata o processo do app a qualquer momento; se ele tiver sumido,
        // o servidor cai no arquivo e a importação acontece do mesmo jeito, só mais
        // devagar. Ver _recuperar_plano_fatura em app.py.
        if (plano.token) fd.append("token", plano.token);
        fd.append("file", file);
        fd.append("senha", senha);
        fd.append("aceitos", JSON.stringify(aceitos));
        const liberar = botaoOcupado(btn, "Importando…");
        try {
          const r = await postForm("/api/import/fatura_pdf", fd);
          close();
          toast(`Importados: ${r.importados} compras, ${r.assinaturas} assinaturas, ${r.parcelados} parcelamentos${r.estornos ? `, ${r.estornos} estornos` : ""}${r.duplicados ? ` · ${r.duplicados} já existiam` : ""} · mudanças de assinatura em Assinaturas → Revisão`);
          await loadContent(root);
        } catch (e) { liberar(); toast(e.message, true); }
      });
    },
  });
}

// Diz de QUAL fatura estas linhas saíram, pelo vencimento impresso no PDF (ver
// vencimento_da_fatura em app.py).
//
// É a informação que se perde no instante seguinte: cada compra é gravada no mês em
// que foi FEITA, e uma fatura cobre parte de dois meses — a do Nubank que vence em
// 08/set traz compras de 30/jul a 30/ago, então as linhas desta tela vão se espalhar
// por julho e agosto e nada mais vai dizer que elas vieram juntas de um documento
// só. Aqui, com a lista inteira à vista, dizer isso ainda é possível — e é o que
// explica por que uma compra de julho aparece na fatura que você recebeu em
// setembro, em vez de parecer erro de importação.
//
// Sem vencimento reconhecido (emissor com outro cabeçalho) a linha simplesmente não
// aparece; o banco detectado sozinho não vale um bloco na tela.
function cabecalhoFaturaHtml(fatura) {
  if (!fatura || !fatura.vencimento) return "";
  const d = new Date(fatura.vencimento + "T00:00:00");
  if (isNaN(d)) return "";
  const mes = d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return `<div class="row" style="margin-bottom:10px">
    <div style="flex:1;min-width:0">
      <div style="font:600 13px var(--font-body)">Fatura de ${escapeHtml(mes)}${fatura.banco ? ` · ${escapeHtml(fatura.banco)}` : ""}</div>
      <div style="font-size:11px;color:var(--color-neutral-500)">vence em ${fmtDate(fatura.vencimento)} · cada compra vai pro mês em que foi feita</div>
    </div>
  </div>`;
}

// Abre o popup de importar um extrato em OFX ou CSV (botão "Importar OFX/CSV").
function openImportExtrato(root) {
  openModal({
    title: "Importar extrato (OFX/CSV)",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Arquivo OFX ou CSV</label><input class="input" id="f-file" type="file" accept=".ofx,.csv,text/csv"></div>
      <div class="field"><label>Lançamentos negativos entram como</label>
        <select class="input" id="f-tipo"><option value="cartao" selected>Cartão</option><option value="boleto">Boleto</option></select>
      </div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Importar</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const file = el.querySelector("#f-file").files[0];
        if (!file) { toast("Selecione um arquivo", true); return; }
        const fd = new FormData();
        fd.append("file", file);
        fd.append("tipo", el.querySelector("#f-tipo").value);
        try {
          const r = await postForm("/api/import/extrato", fd);
          close();
          toast(`Importados: ${r.importados} de ${r.total}${r.duplicados ? ` · ${r.duplicados} já existiam` : ""} · mudanças de assinatura em Assinaturas → Revisão`);
          await loadContent(root);
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Batch-imports directly from the Extrato/ folder already on this machine's
// disk (see GET /api/extrato/local) instead of re-uploading each statement
// one by one. Nothing is pre-checked — the same file re-imported twice would
// duplicate lançamentos (no dedup exists server-side), so selection is
// explicit and left entirely to the user.
async function openImportLocalModal(root) {
  let pastas;
  try {
    const r = await get("/api/extrato/local");
    pastas = r.pastas;
  } catch (e) { toast(e.message, true); return; }

  if (!pastas.length) {
    toast("Nenhum arquivo encontrado na pasta Extrato/", true);
    return;
  }

  openModal({
    title: "Importar da pasta Extrato",
    width: "440px",
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">Marque os arquivos que quer importar. Reimportar a mesma fatura é seguro: o que já está lançado é reconhecido e não entra de novo.</p>
      <div class="field" style="margin-bottom:10px"><label>Senha (fatura Inter / relatório da corretora)</label><input class="input" id="f-senha" type="password"></div>
      <div style="max-height:38vh;overflow-y:auto;border:1px solid var(--color-divider);padding:8px">
        ${pastas.map((p) => `
          <div style="margin-bottom:8px">
            <div style="font:700 11px var(--font-heading);text-transform:uppercase;color:var(--color-neutral-500);margin-bottom:4px">${escapeHtml(p.pasta)}</div>
            ${p.arquivos.map((a) => `
              <label style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px;cursor:pointer">
                <input type="checkbox" data-file="${escapeHtml(a.path)}">
                <span style="flex:1">${escapeHtml(a.nome)}</span>
                <span class="tag tag-neutral" style="font-size:10px">${a.tipo === "relatorio" ? "relatório" : "fatura"}</span>
              </label>
            `).join("")}
          </div>
        `).join("")}
      </div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Importar selecionados</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const selecionados = [...el.querySelectorAll("[data-file]:checked")].map((cb) => cb.dataset.file);
        if (!selecionados.length) { toast("Selecione ao menos um arquivo", true); return; }
        const btn = el.querySelector("#btn-go");
        btn.disabled = true;
        btn.textContent = "Importando…";
        try {
          const r = await post("/api/extrato/local/importar", { senha: el.querySelector("#f-senha").value, arquivos: selecionados });
          close();
          showImportLocalResults(r.resultados, root);
        } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = "Importar selecionados"; }
      });
    },
  });
}

// Mostra o popup com o resultado da importação da pasta Extrato/: o que
// importou com sucesso e o que deu erro.
function showImportLocalResults(resultados, root) {
  const ok = resultados.filter((r) => r.ok);
  const fail = resultados.filter((r) => !r.ok);
  openModal({
    title: "Resultado da importação",
    bodyHtml: `
      ${ok.length ? `<p style="font-size:13px;margin:0 0 8px"><strong>${ok.length} arquivo(s) importado(s):</strong></p>
        ${ok.map((r) => `<div style="font-size:12px;color:var(--color-neutral-500);margin-bottom:4px">${escapeHtml(r.path)} — ${r.importados ?? r.posicoes_atualizadas ?? 0} registro(s)</div>`).join("")}` : ""}
      ${fail.length ? `<p style="font-size:13px;margin:12px 0 8px;color:var(--color-negativo)"><strong>${fail.length} com erro:</strong></p>
        ${fail.map((r) => `<div style="font-size:12px;color:var(--color-negativo);margin-bottom:4px">${escapeHtml(r.path)} — ${escapeHtml(r.error)}</div>`).join("")}` : ""}
    `,
    actionsHtml: `<button class="btn btn-primary" data-close>Fechar</button>`,
    onMount: async () => { await loadContent(root); },
  });
}

// Compras que parecem lançadas duas vezes (à mão e pelo import). Só lista e deixa
// excluir uma por vez — quem decide qual é a duplicata é quem conhece a compra.
async function openDuplicatas(root) {
  const grupos = await get("/api/cartao/duplicatas");
  const linha = (it) => `<div class="row" style="gap:8px">
      <div style="flex:1;min-width:0"><div style="font:600 14px var(--font-body)">${escapeHtml(it.descricao || "")}</div>
        <div style="font-size:11.5px;color:var(--color-neutral-600)">${escapeHtml(it.detalhe)}</div></div>
      <div class="privacy-value" style="font:700 14px var(--font-heading);flex:none">${fmtBRL(it.valor)}</div>
      <button class="btn btn-ghost" data-manter="${it.fonte}:${it.id}" style="font-size:12.5px;flex:none">Manter esta</button>
      <button class="btn btn-ghost" data-excluir="${it.fonte}:${it.id}" aria-label="Excluir ${escapeHtml(it.descricao || "")}">${icon("trash", { size: 16 })}</button>
    </div>`;
  openModal({
    title: "Possíveis duplicatas",
    bodyHtml: grupos.length
      ? `<p class="text-muted" style="font-size:12.5px;margin:0 0 10px">Mesmo valor e mesmo mês. "Manter esta" junta o grupo nela: fica o nome dela, e a data e o nome da fatura vêm da outra — é isso que faz a próxima fatura reconhecer a compra. A lixeira só apaga.</p>`
        + grupos.map((g, gi) => `<div class="card elev-sm" style="margin-bottom:10px" data-grupo="${gi}">${g.map(linha).join("")}</div>`).join("")
      : emptyState(null, "Nenhuma duplicata suspeita"),
    onMount: (el, close) => {
      el.querySelectorAll("[data-manter]").forEach((b) => b.addEventListener("click", async () => {
        const [fonte, id] = b.dataset.manter.split(":");
        const grupo = grupos[Number(b.closest("[data-grupo]").dataset.grupo)];
        const apagar = grupo.filter((it) => it.fonte === fonte && it.id !== Number(id)).map((it) => it.id);
        try {
          await post("/api/cartao/duplicatas/juntar", { fonte, manter: Number(id), apagar });
          toast("Juntado"); close(); await loadContent(root); openDuplicatas(root);
        } catch (e) { toast(e.message, true); }
      }));
      el.querySelectorAll("[data-excluir]").forEach((b) => b.addEventListener("click", async () => {
        const [fonte, id] = b.dataset.excluir.split(":");
        if (!(await confirmDialog("Excluir este lançamento?"))) return;
        try {
          await del(fonte === "compra" ? `/api/compras_vendas/${id}` : `/api/lancamentos/${id}`);
          toast("Excluído"); close(); await loadContent(root); openDuplicatas(root);
        } catch (e) { toast(e.message, true); }
      }));
    },
  });
}
