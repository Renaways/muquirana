import { get, post, put, del } from "../api.js";
import { fmtBRL, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { navigate } from "../router.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector } from "../months.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { emptyState } from "../empty.js";
import { brandIcon, badgeHtml } from "../badge-color.js";
import { agruparPorCategoriaHtml, bindGruposResumo } from "../agrupar-categoria.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { abrirNovoLancamento } from "./addLancamento.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { anexosLancamentoHtml, bindAnexosLancamento } from "../anexos-lancamento.js";
import { EH_PJ } from "../state.js";
import { openNota } from "./notas.js";
import { ehTransferencia, tituloTransferencias } from "../transferencias.js";

let items = [];

export async function renderEntradas() {
  await ensureMonthsLoaded();
  const root = document.getElementById("view-entradas");
  root.innerHTML = shell();
  bindAcoesHeader(root);
  await loadContent(root);
}

function shell() {
  return `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>${EH_PJ ? "Faturamento" : "Entradas"}</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"></div>
  `;
}

async function loadContent(root) {
  const scroll = root.querySelector(".scr-scroll");
  const m = currentMonth();
  if (!m) { scroll.innerHTML = emptyState(null, "Nenhum mês cadastrado"); return; }
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  const all = await get(`/api/lancamentos?month_id=${m.id}`);
  items = all.filter((l) => l.tipo === "entrada");
  // Em PJ a linha de faturamento pode ser uma nota: quem a edita é a nota, que é a
  // dona do lançamento (editar só a entrada faria os dois divergirem).
  const notas = EH_PJ ? await get("/api/notas") : [];
  const notaDe = new Map(notas.map((n) => [n.lancamento_id, n]));
  const normais = items.filter((i) => !ehTransferencia(i));
  const transf = items.filter(ehTransferencia);
  const total = normais.reduce((s, i) => s + (i.cancelado ? 0 : i.valor), 0);
  const acoes = [
    EH_PJ && { label: "Nova nota", icon: "file-text", onClick: (b) => openNota(null, () => loadContent(root), b) },
    { label: EH_PJ ? "Faturamento sem nota" : "Nova entrada", icon: "plus", onClick: (b) => abrirNovoLancamento({ tipo: "entrada", origem: b }) },
  ];
  scroll.innerHTML = `
    ${monthSelectorHtml("entr")}
    <div class="card elev-sm resumo-lateral" style="margin-bottom:16px"><div class="card-kicker">Total do mês</div><div class="privacy-value" style="font:800 28px var(--font-heading);color:var(--color-positivo)">${fmtBRL(total)}</div></div>
    ${acoesCardsHtml(acoes)}
    ${normais.length
      ? agruparPorCategoriaHtml(normais, { renderRow: itemRow, corDoTitulo: "var(--color-positivo)" })
      : emptyState(null, "Nenhuma receita lançada ainda", `<button class="btn btn-ghost" style="padding:2px 6px" id="btnAddEmpty">Adicionar receita</button>`)}
    ${transf.length ? tituloTransferencias() + transf.map(itemRow).join("") : ""}
    ${EH_PJ && !items.length && notas.length ? `<p class="text-muted" style="font-size:12.5px;text-align:center;margin:8px 0 0">A nota entra no mês em que foi recebida (ou no do serviço, sem data de recebimento). A última (${escapeHtml(notas[0].numero ? `NF ${notas[0].numero}` : "sem número")}) está em ${mesDaNota(notas[0])}.</p>` : ""}
  `;
  bindMonthSelector(scroll, "entr", () => loadContent(root));
  bindAcoesCards(scroll, acoes);
  bindGruposResumo(scroll);
  scroll.querySelectorAll("[data-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const nota = notaDe.get(Number(el.dataset.id));
      if (nota) { openNota(nota, () => loadContent(root)); return; }
      const item = items.find((i) => i.id === Number(el.dataset.id));
      openEdit(item, () => loadContent(root));
    });
  });
  scroll.querySelector("#btnAddEmpty")?.addEventListener("click", (e) => abrirNovoLancamento({ tipo: "entrada", origem: e.currentTarget }));
}

function mesDaNota(n) {
  const [a, m] = ((n.data_recebimento || "").slice(0, 7) || n.competencia || n.data.slice(0, 7)).split("-");
  return `${m}/${a}`;
}

function itemRow(e) {
  // Most entradas are salary/freelance (no brand), but some (PayPal, Mercado
  // Pago, marketplace payouts...) do match a real logo — fall back to the
  // generic income icon otherwise.
  const matched = brandIcon(e.descricao) ? e.descricao : brandIcon(e.categoria) ? e.categoria : null;
  const badge = matched
    ? badgeHtml(matched)
    : `<div class="badge" style="background:var(--color-neutral-700)">${icon("arrow-down-circle", { size: 18, color: "#fff" })}</div>`;
  return `<div class="row" data-id="${e.id}" style="cursor:pointer">
    ${badge}
    <div style="flex:1"><div style="font:600 14px var(--font-body)">${escapeHtml(e.descricao)}</div><div style="font-size:11.5px;color:var(--color-neutral-600)">${escapeHtml(e.categoria || "Receita")}</div></div>
    <div class="privacy-value" style="font:700 14px var(--font-heading);color:var(--color-positivo)">${fmtBRL(e.valor)}</div>
  </div>`;
}

function openEdit(item, onSaved) {
  openModal({
    title: item ? "Editar entrada" : "Nova entrada",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Descrição</label><input class="input" id="f-desc" value="${escapeHtml(item?.descricao || "")}"></div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("entrada", item?.categoria)}</div>
      <div class="field" style="margin-bottom:10px"><label>Valor</label><input class="input" id="f-val" type="number" step="0.01" value="${item?.valor ?? ""}"></div>
      ${item ? anexosLancamentoHtml() : ""}
    `,
    actionsHtml: `
      ${item ? `<button class="btn btn-danger" id="btn-del">Excluir</button>` : ""}
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      bindCategoriaField(el);
      bindAnexosLancamento(el, item?.id);
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const payload = {
          descricao: el.querySelector("#f-desc").value.trim(),
          categoria: lerCategoria(el),
          valor: parseFloat(el.querySelector("#f-val").value) || 0,
        };
        if (!payload.descricao) { toast("Informe a descrição", true); return; }
        try {
          if (item) await put(`/api/lancamentos/${item.id}`, payload);
          else await post("/api/lancamentos", { ...payload, month_id: currentMonth().id, tipo: "entrada" });
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      if (item) {
        el.querySelector("#btn-del").addEventListener("click", async () => {
          if (!(await confirmDialog("Excluir esta entrada?"))) return;
          try { await del(`/api/lancamentos/${item.id}`); close(); toast("Excluído"); onSaved(); }
          catch (e) { toast(e.message, true); }
        });
      }
    },
  });
}
