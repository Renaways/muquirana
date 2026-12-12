import { get, post, put, del } from "../api.js";
import { fmtBRL, escapeHtml } from "../format.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { emptyState } from "../empty.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";

// Tela "Câmbio": a tabela de moedas (cotação em R$), que morava no rodapé da
// antiga tela "Patrimônio". Ganhou tela própria quando aquela virou o
// Inventário — moeda não é item de casa. Funções, na ordem do arquivo:
// - renderCambio     -> roda quando a tela abre
// - loadContent      -> busca e desenha a lista
// - cambioRow        -> HTML de uma linha
// - atualizarCambio  -> ação do menu do cabeçalho (cotação de fora)
// - openCambioModal  -> popup de criar/editar/excluir

let cambio = [];

export async function renderCambio() {
  const root = document.getElementById("view-cambio");
  root.innerHTML = `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>Câmbio</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"></div>
  `;
  bindAcoesHeader(root);
  await loadContent(root);
}

async function loadContent(root) {
  const scroll = root.querySelector(".scr-scroll");
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  cambio = await get("/api/cambio");
  const acoes = [{ label: "Nova moeda", icon: "plus", onClick: (b) => openCambioModal(null, () => loadContent(root), b) }, { label: "Atualizar cotações", icon: "download", onClick: () => atualizarCambio(root) }];
  scroll.innerHTML = (cambio.length ? conversorHtml() : "") + acoesCardsHtml(acoes) + (cambio.length
    ? `<div class="secao-titulo">Cotações</div>` + cambio.map(cambioRow).join("")
    : emptyState("coins", "Nenhuma moeda cadastrada ainda",
        `<button class="btn btn-ghost" style="padding:2px 6px" id="btnAddEmpty">Adicionar moeda</button>`));
  bindAcoesCards(scroll, acoes);
  if (cambio.length) bindConversor(scroll);
  scroll.querySelector("#btnAddEmpty")?.addEventListener("click", (e) => openCambioModal(null, () => loadContent(root), e.currentTarget));
  scroll.querySelectorAll("[data-cambio]").forEach((el) => {
    el.addEventListener("click", () => {
      const c = cambio.find((x) => x.id === Number(el.dataset.cambio));
      openCambioModal(c, () => loadContent(root));
    });
  });
}

// Calculadora: valor numa moeda, resultado na outra, ao vivo, pelas cotações da
// lista (todas em R$, então qualquer par passa pelo real). O par escolhido é
// preferência do navegador.
const PREF = "cambio.conversor";
function conversorHtml() {
  const pref = JSON.parse(localStorage.getItem(PREF) || "{}");
  const siglas = ["BRL", ...cambio.map((c) => c.sigla)];
  const de = siglas.includes(pref.de) ? pref.de : (siglas.includes("USD") ? "USD" : siglas[1]);
  const para = siglas.includes(pref.para) && pref.para !== de ? pref.para : "BRL";
  const opts = (sel) => siglas.map((s) => `<option value="${escapeHtml(s)}" ${s === sel ? "selected" : ""}>${escapeHtml(s)}</option>`).join("");
  return `<div class="card elev-sm conversor">
    <div class="card-kicker">Converter</div>
    <div class="conv-linha">
      <input class="input" id="cv-valor" type="number" inputmode="decimal" step="0.01" value="${pref.valor ?? 100}" aria-label="Valor">
      <select class="input" id="cv-de" aria-label="De">${opts(de)}</select>
    </div>
    <button type="button" class="btn btn-ghost conv-trocar" id="cv-trocar" aria-label="Inverter moedas">⇅</button>
    <div class="conv-linha">
      <div class="fig md privacy-value" id="cv-resultado" aria-live="polite"></div>
      <select class="input" id="cv-para" aria-label="Para">${opts(para)}</select>
    </div>
    <div class="text-muted privacy-value" id="cv-taxa" style="font-size:12px;margin-top:6px"></div>
  </div>`;
}

function bindConversor(el) {
  const brl = (sigla) => (sigla === "BRL" ? 1 : cambio.find((c) => c.sigla === sigla)?.valor_brl || 0);
  const v = el.querySelector("#cv-valor"), de = el.querySelector("#cv-de"), para = el.querySelector("#cv-para");
  const fmt = (n, sigla) => sigla === "BRL" ? fmtBRL(n)
    : `${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${escapeHtml(sigla)}`;
  const calc = () => {
    const valor = parseFloat(v.value) || 0;
    const taxa = brl(para.value) ? brl(de.value) / brl(para.value) : 0;
    el.querySelector("#cv-resultado").innerHTML = fmt(valor * taxa, para.value);
    el.querySelector("#cv-taxa").textContent = `1 ${de.value} = ${taxa.toLocaleString("pt-BR", { maximumFractionDigits: 4 })} ${para.value}`;
    localStorage.setItem(PREF, JSON.stringify({ de: de.value, para: para.value, valor }));
  };
  el.querySelector("#cv-trocar").addEventListener("click", () => { [de.value, para.value] = [para.value, de.value]; calc(); });
  [v, de, para].forEach((x) => x.addEventListener("input", calc));
  calc();
}

function cambioRow(c) {
  return `<div class="row" data-cambio="${c.id}" style="cursor:pointer">
    <div class="badge" style="background:var(--color-accent-600)">${escapeHtml(c.sigla)}</div>
    <div style="flex:1"><div style="font:600 14px var(--font-body)">${escapeHtml(c.nome)}</div><div class="privacy-value" style="font-size:11px;color:var(--color-neutral-600)">1 ${escapeHtml(c.sigla)} = ${fmtBRL(c.valor_brl)}</div></div>
  </div>`;
}

async function atualizarCambio(root) {
  toast("Atualizando cotações…");
  try {
    const r = await post("/api/cambio/atualizar");
    const ok = r.resultados.filter((x) => x.ok).length;
    toast(`Câmbio atualizado: ${ok}/${r.resultados.length}`);
    await loadContent(root);
  } catch (e) { toast(e.message, true); }
}

function openCambioModal(item, onSaved, origem) {
  openModal({
    title: item ? "Editar moeda" : "Nova moeda",
    origem,
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Sigla</label><input class="input" id="f-sigla" value="${escapeHtml(item?.sigla || "")}" placeholder="ex: USD" ${item ? "disabled" : ""}></div>
      <div class="field" style="margin-bottom:10px"><label>Nome</label><input class="input" id="f-nome" value="${escapeHtml(item?.nome || "")}" placeholder="ex: Dólar americano"></div>
      <div class="field"><label>Cotação atual (R$ por unidade)</label><input class="input" id="f-valor" type="number" step="0.0001" value="${item?.valor_brl ?? ""}"></div>
    `,
    actionsHtml: `
      ${item ? `<button class="btn btn-danger" id="btn-del">Excluir</button>` : ""}
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const payload = {
          sigla: el.querySelector("#f-sigla").value.trim().toUpperCase(),
          nome: el.querySelector("#f-nome").value.trim(),
          valor_brl: parseFloat(el.querySelector("#f-valor").value) || 0,
        };
        if (!payload.sigla || !payload.nome) { toast("Informe sigla e nome", true); return; }
        try {
          if (item) await put(`/api/cambio/${item.id}`, payload);
          else await post("/api/cambio", payload);
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      if (item) {
        el.querySelector("#btn-del").addEventListener("click", async () => {
          if (!(await confirmDialog("Excluir esta moeda?"))) return;
          try { await del(`/api/cambio/${item.id}`); close(); toast("Excluído"); onSaved(); }
          catch (e) { toast(e.message, true); }
        });
      }
    },
  });
}
