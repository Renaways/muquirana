import { ehTransferencia, tituloTransferencias } from "../transferencias.js";
import { get, post, put, del } from "../api.js";
import { fmtBRL, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { navigate } from "../router.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector } from "../months.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { emptyState } from "../empty.js";
import { FORMAS_PAGAMENTO, FORMA_PADRAO } from "../pagamento-formas.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { abrirNovoLancamento } from "./addLancamento.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { anexosLancamentoHtml, bindAnexosLancamento } from "../anexos-lancamento.js";
import { EH_PJ } from "../state.js";
import { badgeHtml } from "../badge-color.js";
import { openEdit as openEditAssinatura } from "./assinaturas.js";

let items = [];

export async function renderPagamentos() {
  await ensureMonthsLoaded();
  const root = document.getElementById("view-pagamentos");
  root.innerHTML = shell();
  bindAcoesHeader(root);
  await loadContent(root);
}

function shell() {
  return `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>${EH_PJ ? "Despesas" : "Pagamentos"}</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"></div>
  `;
}

function statusOf(item, month) {
  if (item.cancelado) return { key: "cancelado", label: "pulado", tagClass: "tag-strike" };
  if (item.pago) return { key: "pago", label: "pago", tagClass: "tag-neutral" };
  if (item.dia_vencimento && month) {
    const due = new Date(month.ano, month.ordem - 1, item.dia_vencimento);
    if (due < new Date(new Date().toDateString())) return { key: "atrasado", label: "atrasado", tagClass: "tag-accent" };
  }
  return { key: "pendente", label: "pendente", tagClass: "tag-outline" };
}

export function dueLabel(item, month) {
  if (!item.dia_vencimento) return "sem vencimento definido";
  if (item.pago) return `vencia dia ${item.dia_vencimento}`;
  const due = new Date(month.ano, month.ordem - 1, item.dia_vencimento);
  const dias = Math.round((due - new Date(new Date().toDateString())) / 86400000);
  if (dias === 0) return "vence hoje";
  if (dias > 0) return `vence em ${dias} dia${dias === 1 ? "" : "s"}`;
  return `venceu há ${Math.abs(dias)} dia${Math.abs(dias) === 1 ? "" : "s"}`;
}

async function loadContent(root) {
  const scroll = root.querySelector(".scr-scroll");
  const m = currentMonth();
  if (!m) { scroll.innerHTML = emptyState(null, "Nenhum mês cadastrado"); return; }
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  const all = await get(`/api/lancamentos?month_id=${m.id}`);
  // Em PJ assinatura é só mais um custo do mês, e a retirada pra PF não é despesa:
  // tem tela própria (Salário, empresa.js). A regra " → PF" é a de /api/dashboard.
  items = EH_PJ
    ? all.filter((l) => (l.tipo === "boleto" && !l.descricao.endsWith(" → PF")) || (l.tipo === "assinatura" && !l.cancelado))
    : all.filter((l) => l.tipo === "boleto");
  const normais = items.filter((i) => !ehTransferencia(i));
  const transf = items.filter(ehTransferencia);
  const acoes = [
    { label: EH_PJ ? "Nova despesa" : "Novo pagamento", icon: "plus", onClick: (b) => abrirNovoLancamento({ tipo: "boleto", origem: b }) },
    EH_PJ && { label: "Nova assinatura", icon: "repeat", onClick: (b) => abrirNovoLancamento({ tipo: "assinatura", origem: b }) },
  ];
  scroll.innerHTML = `
    ${monthSelectorHtml("pag")}
    ${acoesCardsHtml(acoes)}
    ${normais.length ? resumoHtml(normais, m) : ""}
    ${!normais.length ? emptyState(null, EH_PJ ? "Nenhuma despesa lançada ainda" : "Nenhum pagamento lançado ainda")
      : secoes(normais, m)}
    ${transf.length ? tituloTransferencias() + transf.map((i) => itemRow(i, m)).join("") : ""}
  `;
  bindMonthSelector(scroll, "pag", () => loadContent(root));
  bindAcoesCards(scroll, acoes);
  scroll.querySelectorAll("[data-id]").forEach((el) => {
    el.addEventListener("click", (e) => {
      const item = items.find((i) => i.id === Number(el.dataset.id));
      if (item.tipo === "assinatura") { openEditAssinatura(item, () => loadContent(root)); return; }
      if (e.target.closest("[data-toggle]")) { togglePago(item, root); return; }
      openEdit(item, m, () => loadContent(root));
    });
  });
}

// Quanto o mês custa e quanto ainda falta pagar — a pergunta que esta tela responde.
function resumoHtml(lista, m) {
  const validos = lista.filter((i) => !i.cancelado);
  const soma = (f) => validos.filter(f).reduce((s, i) => s + i.valor, 0);
  const total = soma(() => true);
  const pago = soma((i) => i.pago);
  const atrasado = soma((i) => statusOf(i, m).key === "atrasado");
  return `<div class="card elev-sm resumo-lateral" style="margin-bottom:16px">
    <div class="card-kicker">Total do mês</div>
    <div class="privacy-value" style="font:800 28px var(--font-heading)">${fmtBRL(total)}</div>
    <div class="at-pe">
      <div class="at-linha"><span>Pago</span><b class="privacy-value">${fmtBRL(pago)}</b></div>
      <div class="at-linha"><span>Falta pagar</span><b class="privacy-value">${fmtBRL(total - pago)}</b></div>
      ${atrasado ? `<div class="at-linha"><span>Atrasado</span><b class="privacy-value" style="color:var(--color-negativo)">${fmtBRL(atrasado)}</b></div>` : ""}
    </div>
  </div>`;
}

// DAS é único por linha (cada competência é um boleto), mas é o custo fixo por excelência.
function secoes(lista, m) {
  const ehFixo = (i) => i.tipo === "assinatura" || !i.pontual || i.descricao.startsWith("DAS MEI ");
  const secao = (titulo, doGrupo) => {
    if (!doGrupo.length) return "";
    const total = doGrupo.filter((i) => !i.cancelado).reduce((s, i) => s + i.valor, 0);
    return `<div class="secao-titulo" style="display:flex;justify-content:space-between;gap:8px">${titulo}<span class="privacy-value">${fmtBRL(total)}</span></div>
      ${doGrupo.map((i) => (i.tipo === "assinatura" ? assinaturaRow(i) : itemRow(i, m))).join("")}`;
  };
  return EH_PJ
    ? secao("Custos fixos", lista.filter(ehFixo)) + secao("Avulsas", lista.filter((i) => !ehFixo(i)))
    : secao("Contas do mês", lista.filter(ehFixo)) + secao("Avulsos", lista.filter((i) => !ehFixo(i)));
}

function assinaturaRow(a) {
  return `<div class="row" data-id="${a.id}" style="cursor:pointer">
    ${badgeHtml(a.descricao)}
    <div style="flex:1;min-width:0"><div style="font:600 14px var(--font-body)">${escapeHtml(a.descricao)}</div><div style="font-size:11.5px;color:var(--color-neutral-600)">assinatura · ${escapeHtml(a.periodicidade || "mensal")}${a.banco ? ` · no cartão ${escapeHtml(a.banco)}` : ""}</div></div>
    <div class="privacy-value" style="font:700 14px var(--font-heading);flex:none">${fmtBRL(a.valor)}</div>
  </div>`;
}

function itemRow(p, month) {
  const st = statusOf(p, month);
  const forma = p.forma_pagamento || FORMA_PADRAO;
  const recorrencia = p.pontual ? "só este mês" : "todo mês";
  return `<div class="row" data-id="${p.id}" style="cursor:pointer">
    <div class="badge" style="background:var(--color-neutral-700)">${icon("building", { size: 18, color: "#fff" })}</div>
    <div style="flex:1"><div style="font:600 14px var(--font-body)">${escapeHtml(p.descricao)}</div><div style="font-size:11.5px;color:var(--color-neutral-600)">${dueLabel(p, month)} · ${escapeHtml(forma)} · ${recorrencia}</div></div>
    <div style="text-align:right;flex:none">
      <div class="privacy-value" style="font:700 14px var(--font-heading)">${fmtBRL(p.valor)}</div>
      <span class="tag ${st.tagClass}" data-toggle style="margin-top:3px;cursor:pointer">${st.label}</span>
    </div>
  </div>`;
}

// Conta de todo mês: apagar a linha do mês corrente não adianta, a geração
// automática a recria ao abrir o app. Por isso as três saídas são explícitas.
function openExcluirFixo(item, month, onSaved) {
  const chave = (i) => i.descricao.trim().toLowerCase();
  // "Apagar" só quando não volta: há outra linha com o mesmo nome no mês (duplicata),
  // ou o mês já passou (a geração nunca preenche mês passado).
  const hoje = new Date();
  const passado = month.ano * 12 + month.ordem < hoje.getFullYear() * 12 + hoje.getMonth() + 1;
  const duplicada = items.some((i) => i.id !== item.id && i.tipo === item.tipo && chave(i) === chave(item));
  const podeApagar = passado || duplicada;
  const opcao = (id, titulo, sub, perigo = false) => `<button class="row" id="${id}" style="width:100%;text-align:left;cursor:pointer;background:none;border:0">
      <div style="flex:1"><div style="font:600 14px var(--font-body)${perigo ? ";color:var(--color-negativo)" : ""}">${titulo}</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${sub}</div></div></button>`;
  openModal({
    title: `Excluir “${escapeHtml(item.descricao)}”`,
    bodyHtml: `
      ${item.cancelado
        ? opcao("x-voltar", `Voltar a cobrar em ${escapeHtml(month.nome)}`, "desfaz o “pulado” deste mês")
        : opcao("x-pular", `Pular só ${escapeHtml(month.nome)}`, "fica marcado como pulado, sai do total e não volta; os outros meses continuam")}
      ${opcao("x-parar", `Parar de pagar a partir de ${escapeHtml(month.nome)}`, "apaga este mês e os próximos; os meses anteriores ficam como estão", true)}
      ${podeApagar ? opcao("x-apagar", "Apagar esta linha", duplicada ? "é uma cópia: sobra a outra linha com o mesmo nome neste mês" : "lançada por engano; só este mês", true) : ""}`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button>`,
    onMount: (el, close) => {
      const acao = (id, fn, msg) => el.querySelector(id)?.addEventListener("click", async () => {
        try { await fn(); close(); toast(msg); onSaved(); } catch (e) { toast(e.message, true); }
      });
      acao("#x-pular", () => put(`/api/lancamentos/${item.id}`, { cancelado: 1 }), `${month.nome} pulado`);
      acao("#x-voltar", () => put(`/api/lancamentos/${item.id}`, { cancelado: 0 }), "Cobrança de volta");
      acao("#x-parar", () => del(`/api/lancamentos/fixo/${item.id}`), "Conta encerrada");
      acao("#x-apagar", () => del(`/api/lancamentos/${item.id}`), "Apagado");
    },
  });
}

async function togglePago(item, root) {
  try {
    await put(`/api/lancamentos/${item.id}`, { pago: item.pago ? 0 : 1 });
    toast(item.pago ? "Marcado como pendente" : "Marcado como pago");
    await loadContent(root);
  } catch (e) { toast(e.message, true); }
}

function openEdit(item, month, onSaved) {
  openModal({
    title: "Editar pagamento",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Descrição</label><input class="input" id="f-desc" value="${escapeHtml(item.descricao || "")}"></div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("boleto", item.categoria)}</div>
      <div class="field" style="margin-bottom:10px"><label>Valor</label><input class="input" id="f-val" type="number" step="0.01" value="${item.valor ?? ""}"></div>
      <div class="field" style="margin-bottom:10px"><label>Dia de vencimento</label><input class="input" id="f-dia" type="number" min="1" max="31" value="${item.dia_vencimento ?? ""}"></div>
      <div style="display:flex;gap:8px">
        <div class="field" style="flex:1"><label>Repete</label>
          <select class="input" id="f-recorrencia">
            <option value="mensal" ${item.pontual ? "" : "selected"}>Todo mês</option>
            <option value="unico" ${item.pontual ? "selected" : ""}>Só este mês</option>
          </select>
        </div>
        <div class="field" style="flex:1"><label>Forma</label>
          <select class="input" id="f-forma">
            ${FORMAS_PAGAMENTO.map((f) => `<option value="${f}" ${(item.forma_pagamento || FORMA_PADRAO) === f ? "selected" : ""}>${f}</option>`).join("")}
          </select>
        </div>
      </div>
      <div style="margin-top:10px">${anexosLancamentoHtml()}</div>
    `,
    actionsHtml: `
      <button class="btn btn-danger" id="btn-del">Excluir</button>
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      bindCategoriaField(el);
      bindAnexosLancamento(el, item?.id);
      el.querySelector("#btn-save").addEventListener("click", async () => {
        try {
          // Mesma regra da criação (ver addLancamento.js): "único" precisa de
          // encerrado_apos=1 pra gerar_fixos_do_mes parar de replicar; voltar pra
          // "mensal" tem que zerar os dois, senão a série ficaria travada.
          const unico = el.querySelector("#f-recorrencia").value === "unico";
          const descricao = el.querySelector("#f-desc").value.trim();
          // Conta de todo mês é reconhecida pelo nome (gerar_fixos_do_mes): renomear só
          // esta linha deixava o nome antigo vivo nos meses de antes, gerando as duas.
          if (!item.pontual && descricao && descricao !== item.descricao) {
            await put(`/api/lancamentos/serie/${item.id}`, { descricao });
          }
          await put(`/api/lancamentos/${item.id}`, {
            descricao,
            categoria: lerCategoria(el),
            valor: parseFloat(el.querySelector("#f-val").value) || 0,
            dia_vencimento: parseInt(el.querySelector("#f-dia").value) || null,
            forma_pagamento: el.querySelector("#f-forma").value,
            pontual: unico ? 1 : 0,
            encerrado_apos: unico ? 1 : 0,
          });
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-del").addEventListener("click", async () => {
        if (item.pontual) {
          if (!(await confirmDialog("Excluir este pagamento?"))) return;
          try { await del(`/api/lancamentos/${item.id}`); close(); toast("Excluído"); onSaved(); }
          catch (e) { toast(e.message, true); }
          return;
        }
        close();
        openExcluirFixo(item, month, onSaved);
      });
    },
  });
}
