import { get, post } from "../api.js";
import { enviarAnexos } from "../anexos-lancamento.js";
import { toast, openModal } from "../ui.js";
import { navigate } from "../router.js";
import { EH_PJ } from "../state.js";
import { ensureMonthsLoaded, currentMonth, allMonthsById, monthIndex } from "../months.js";
import { openAtivoModal } from "./investimentos.js";
import { openEquipModal } from "./inventario.js";
import { FORMAS_PAGAMENTO } from "../pagamento-formas.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { escapeHtml, fmtBRL } from "../format.js";
import { icon } from "../icons.js";
import { celebrar } from "../motion.js";

// Lançar (redesenho dez/2026): um formulário que se lê de cima pra baixo — tipo,
// valor, um atalho pros recentes e os detalhes em linhas rotuladas. O que vai pro
// servidor é exatamente o que ia antes; só a forma de pedir mudou.
const TYPES = EH_PJ ? [
  { key: "entrada", label: "Faturamento", titulo: "Novo faturamento", verbo: "Lançar faturamento" },
  { key: "boleto", label: "Despesa", titulo: "Nova despesa", verbo: "Salvar despesa" },
  { key: "assinatura", label: "Assinatura", titulo: "Nova assinatura", verbo: "Salvar assinatura" },
  { key: "cartao", label: "Cartão", titulo: "Nova compra no cartão", verbo: "Lançar compra" },
] : [
  { key: "entrada", label: "Entrada", titulo: "Nova entrada", verbo: "Lançar entrada" },
  { key: "cartao", label: "Saída", titulo: "Nova saída", verbo: "Lançar saída" },
  { key: "boleto", label: "Conta", titulo: "Nova conta a pagar", verbo: "Salvar conta" },
  { key: "assinatura", label: "Assinatura", titulo: "Nova assinatura", verbo: "Salvar assinatura" },
];

const BACK_VIEW = { entrada: "entradas", cartao: "cartao", assinatura: "assinaturas", boleto: "pagamentos" };
const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const PLACEHOLDER = { entrada: "Ex.: Salário", cartao: "Ex.: Mercado", boleto: "Ex.: Aluguel", assinatura: "Ex.: Netflix" };

let selected = "entrada";
let fecharFolha = null;
let recentes = null; // lançamentos deste mês e do anterior, buscados uma vez por folha

// Folha flutuante em vez de tela cheia: ao fechar você continua onde estava.
// `origem` é o botão que abriu: a folha se expande a partir dele.
export async function abrirNovoLancamento({ tipo, origem } = {}) {
  await ensureMonthsLoaded();
  // Investimento tem formulário próprio (tipo, taxa, cotação); a folha só levaria a ele.
  if (tipo === "investimento" && !EH_PJ) return openAtivoModal(null, () => navigate("investimentos"));
  selected = TYPES.some((t) => t.key === tipo) ? tipo : (EH_PJ ? "entrada" : "cartao");
  recentes = null;
  const { close } = openModal({
    title: titulo(),
    bodyHtml: `<div id="lancCorpo" class="ln"></div>`,
    origem,
    onMount: (el, close) => {
      fecharFolha = close;
      renderBody(el.querySelector("#lancCorpo"));
    },
  });
  fecharFolha = close;
}

const tipoAtual = () => TYPES.find((t) => t.key === selected);
const titulo = () => tipoAtual().titulo;

// "1.234,56", "58,9" e "58.90" — o teclado numérico do celular manda vírgula ou
// ponto conforme a região, e as duas leituras precisam dar o mesmo número.
export function lerValor(txt) {
  const t = String(txt || "").trim().replace(/\s|R\$/g, "");
  if (!t) return 0;
  const n = t.includes(",") ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

function linha(rotulo, controle, { para } = {}) {
  return `<div class="ln-campo">${para ? `<label for="${para}">${rotulo}</label>` : `<span>${rotulo}</span>`}${controle}</div>`;
}

function camposDoTipo(tipo) {
  const desc = linha(tipo === "boleto" || tipo === "assinatura" ? "Nome" : "Descrição",
    `<input id="f-desc" autocomplete="off" placeholder="${PLACEHOLDER[tipo]}">`, { para: "f-desc" });
  const cat = `<div class="ln-campo ln-campo-cat">${categoriaFieldHtml(tipo, "")}</div>`;
  if (tipo === "boleto") {
    return desc + cat
      + linha("Vence dia", `<input id="f-dia" type="number" min="1" max="31" inputmode="numeric" placeholder="1 a 31">`, { para: "f-dia" })
      + linha("Repete", `<select id="f-recorrencia"><option value="mensal">Todo mês</option><option value="unico">Só este mês</option></select>`, { para: "f-recorrencia" })
      + linha("Forma", `<select id="f-forma">${FORMAS_PAGAMENTO.map((f) => `<option value="${f}">${f}</option>`).join("")}</select>`, { para: "f-forma" });
  }
  if (tipo === "assinatura") {
    return desc + cat
      + linha("Cobrança", `<select id="f-per"><option value="mensal">Mensal</option><option value="anual">Anual</option><option value="bienal">Bienal</option></select>`, { para: "f-per" })
      + `<div id="f-per-recorrente" hidden>
          ${linha("Mês", `<select id="f-mes-venc">${MESES.map((nome, i) => `<option value="${i + 1}">${nome}</option>`).join("")}</select>`, { para: "f-mes-venc" })}
          ${linha("Dia", `<input id="f-dia-venc" type="number" min="1" max="31" inputmode="numeric" placeholder="1 a 31">`, { para: "f-dia-venc" })}
          <div id="f-ano-wrap" hidden>${linha("Próxima em", `<input id="f-ano-venc" type="number" inputmode="numeric" value="${new Date().getFullYear()}">`, { para: "f-ano-venc" })}</div>
        </div>`;
  }
  let extra = "";
  if (tipo === "cartao" && !EH_PJ) {
    extra = `<button type="button" class="ln-campo ln-sw" id="f-inv" role="switch" aria-checked="false">
      <span>Guardar no Inventário<em>é um bem: vira item ligado a esta compra</em></span><i class="ln-sw-i"></i></button>`;
  }
  return desc + cat + extra;
}

function renderBody(corpo) {
  const t = tipoAtual();
  corpo.innerHTML = `
    <div class="ln-tipo" role="group" aria-label="O que é" style="--n:${TYPES.length}">
      ${TYPES.map((x) => `<button type="button" data-type="${x.key}" aria-pressed="${x.key === selected}">${x.label}</button>`).join("")}
    </div>
    <label class="ln-valor">
      <span class="ln-rot">Valor</span>
      <span class="ln-valor-linha"><span>R$</span><input id="f-val" inputmode="decimal" autocomplete="off" placeholder="0,00"></span>
    </label>
    <div id="ln-recentes"></div>
    <div class="ln-campos">
      ${camposDoTipo(selected)}
      <label class="ln-campo ln-arquivo"><span>Recibo / nota</span><b id="f-recibo-nome">opcional</b>${icon("paperclip", { size: 15 })}
        <input id="f-recibo" type="file" multiple accept=".pdf,.xml,image/*" hidden></label>
    </div>
    <button class="btn btn-primary btn-block ln-salvar" type="button" id="btnSalvar" disabled>Digite o valor</button>
    ${EH_PJ ? "" : `<button class="ln-invest" type="button" id="btnInvest">${icon("trending-up", { size: 15 })}Investimento? Abrir o formulário de aporte</button>`}
  `;
  const titEl = corpo.closest(".dialog")?.querySelector(".dialog-title, h3, h2");
  if (titEl) titEl.textContent = t.titulo;
  corpo.querySelectorAll("[data-type]").forEach((el) => el.addEventListener("click", () => {
    if (el.dataset.type === selected) return;
    const valor = corpo.querySelector("#f-val").value;
    selected = el.dataset.type;
    renderBody(corpo);
    corpo.querySelector("#f-val").value = valor; // trocar de tipo não apaga o que já foi digitado
    atualizarSalvar(corpo);
  }));
  bindForm(corpo);
  pintarRecentes(corpo);
}

function atualizarSalvar(corpo) {
  const v = lerValor(corpo.querySelector("#f-val").value);
  const b = corpo.querySelector("#btnSalvar");
  b.disabled = !v;
  b.textContent = v ? `${tipoAtual().verbo} de ${fmtBRL(v)}` : "Digite o valor";
}

// Os recentes saem do que já foi lançado (este mês e o anterior), do mesmo tipo e
// sem repetir descrição: tocar preenche valor, descrição e categoria.
async function pintarRecentes(corpo) {
  if (!recentes) {
    const m = currentMonth();
    const ant = [...allMonthsById.values()].find((x) => monthIndex(x) === monthIndex(m) - 1);
    const ids = [m.id, ant?.id].filter(Boolean);
    recentes = Promise.all(ids.map((id) => get(`/api/lancamentos?month_id=${id}`).catch(() => []))).then((l) => l.flat());
  }
  const todos = await recentes;
  const alvo = corpo.querySelector("#ln-recentes");
  if (!alvo || !alvo.isConnected) return;
  const vistos = new Set();
  const lista = todos.filter((l) => l.tipo === selected && !l.cancelado && l.valor > 0)
    .sort((a, b) => b.id - a.id)
    .filter((l) => { const k = (l.descricao || "").toLowerCase(); if (!k || vistos.has(k)) return false; vistos.add(k); return true; })
    .slice(0, 6);
  if (!lista.length) { alvo.innerHTML = ""; return; }
  alvo.innerHTML = `<div class="ln-rot ln-rot-recentes">Repetir um recente</div>
    <div class="ln-recentes">${lista.map((l, i) => `<button type="button" data-r="${i}">${escapeHtml(l.descricao)}<span class="privacy-value">${fmtBRL(l.valor)}</span></button>`).join("")}</div>`;
  alvo.querySelectorAll("[data-r]").forEach((b) => b.addEventListener("click", () => {
    const l = lista[Number(b.dataset.r)];
    corpo.querySelector("#f-val").value = l.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    corpo.querySelector("#f-desc").value = l.descricao;
    const sel = corpo.querySelector("[data-categoria-select]");
    if (sel && l.categoria && [...sel.options].some((o) => o.value === l.categoria)) sel.value = l.categoria;
    if (selected === "boleto" && l.dia_vencimento) corpo.querySelector("#f-dia").value = l.dia_vencimento;
    atualizarSalvar(corpo);
  }));
}

function bindForm(corpo) {
  bindCategoriaField(corpo);
  const val = corpo.querySelector("#f-val");
  val.addEventListener("input", () => { val.value = val.value.replace(/[^\d.,]/g, ""); atualizarSalvar(corpo); });
  corpo.querySelector("#btnInvest")?.addEventListener("click", () => {
    // Fecha esta folha antes: duas folhas empilhadas borrariam um backdrop sobre o outro.
    fecharFolha?.();
    openAtivoModal(null, () => navigate("investimentos"));
  });
  const inv = corpo.querySelector("#f-inv");
  inv?.addEventListener("click", () => inv.setAttribute("aria-checked", String(inv.getAttribute("aria-checked") !== "true")));
  const recibo = corpo.querySelector("#f-recibo");
  recibo.addEventListener("change", () => {
    const n = recibo.files.length;
    corpo.querySelector("#f-recibo-nome").textContent = n ? (n === 1 ? recibo.files[0].name : `${n} arquivos`) : "opcional";
  });
  if (selected === "assinatura") {
    const perSel = corpo.querySelector("#f-per");
    perSel.addEventListener("change", () => {
      corpo.querySelector("#f-per-recorrente").hidden = perSel.value === "mensal";
      corpo.querySelector("#f-ano-wrap").hidden = perSel.value !== "bienal";
    });
  }
  corpo.querySelector("#btnSalvar").addEventListener("click", () => salvar(corpo));
}

async function salvar(corpo) {
  const q = (s) => corpo.querySelector(s);
  const descricao = q("#f-desc").value.trim();
  const categoria = lerCategoria(corpo);
  const valor = lerValor(q("#f-val").value);
  if (!valor) { toast("Informe o valor", true); q("#f-val").focus(); return; }
  if (!descricao) { toast("Informe a descrição", true); q("#f-desc").focus(); return; }
  const m = currentMonth();
  const tipo = selected;
  const payload = { month_id: m.id, tipo, descricao, categoria, valor };
  if (tipo === "assinatura") {
    const per = q("#f-per").value;
    payload.periodicidade = per;
    if (per !== "mensal") {
      payload.mes_vencimento = parseInt(q("#f-mes-venc").value) || null;
      payload.dia_vencimento = parseInt(q("#f-dia-venc").value) || null;
      payload.ano_vencimento = per === "bienal" ? (parseInt(q("#f-ano-venc").value) || null) : null;
    }
  }
  if (tipo === "boleto") {
    payload.dia_vencimento = parseInt(q("#f-dia").value) || null;
    payload.forma_pagamento = q("#f-forma").value;
    // "Só este mês" não pode ser replicado por gerar_fixos_do_mes: quem corta a
    // repetição é encerrado_apos; `pontual` sozinho é só a etiqueta visual.
    const unico = q("#f-recorrencia").value === "unico";
    payload.pontual = unico ? 1 : 0;
    payload.encerrado_apos = unico ? 1 : 0;
  }
  const guardar = q("#f-inv")?.getAttribute("aria-checked") === "true";
  const botao = q("#btnSalvar");
  botao.disabled = true;
  try {
    const { id } = await post("/api/lancamentos", payload);
    const recibos = [...(q("#f-recibo")?.files || [])];
    let msg = "Salvo";
    // Erro no anexo não desfaz o lançamento, que já foi salvo.
    if (recibos.length) {
      try { await enviarAnexos(id, recibos); } catch (e) { msg = `Salvo, mas o recibo falhou: ${e.message}`; }
    }
    toast(msg, msg !== "Salvo");
    if (tipo === "entrada") celebrar();
    fecharFolha?.();
    if (guardar) {
      // O item nasce ligado a esta compra; o formulário do Inventário pede o resto
      // (nota fiscal, foto, garantia) e é ele quem grava.
      const hoje = new Date();
      const iso = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}-${String(hoje.getDate()).padStart(2, "0")}`;
      openEquipModal({
        item: descricao, valor_compra: valor, data_compra: iso, forma_pagamento: "cartao",
        compra: { tipo: "lancamento", id, item: descricao, valor_total: valor, mes: m.nome, parcelas: 1 },
      }, () => navigate("inventario"));
      return;
    }
    navigate(BACK_VIEW[tipo] || "dashboard");
  } catch (e) {
    botao.disabled = false;
    toast(e.message, true);
  }
}
