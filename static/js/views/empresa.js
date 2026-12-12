import { get, post, postForm, del } from "../api.js";
import { fmtBRL, fmtBRLHtml, fmtDate, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { navigate } from "../router.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector } from "../months.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { emptyState } from "../empty.js";
import { state } from "../state.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";

// Contas da empresa (PJ):
// - bloco Empresa (no Dashboard): o CNPJ e o que a Receita diz dele (BrasilAPI,
//   consultado pelo servidor) + "Pagar salário", que grava a saída aqui e a
//   entrada no PF;
// - tela Salário: o lucro disponível do mês e o que já foi pago pra PF;
// - tela DAS MEI: o ano mês a mês — pagar marca a guia e lança a despesa;
// - tela DASN-SIMEI: faturamento x limite do MEI e o recibo da declaração, por ano.

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const PGMEI = "https://www8.receita.fazenda.gov.br/SimplesNacional/Aplicacoes/ATSPO/pgmei.app/Identificacao";
const DASN = "https://www8.receita.fazenda.gov.br/SimplesNacional/Aplicacoes/ATSPO/dasnsimei.app/Identificacao";

const COR_STATUS = {
  pago: "var(--color-positivo)", entregue: "var(--color-positivo)",
  atrasado: "var(--color-negativo)", atrasada: "var(--color-negativo)",
  pendente: "#e0a030", futuro: "var(--color-neutral-500)", em_andamento: "var(--color-neutral-500)",
};
const ROTULO_STATUS = {
  pago: "pago", entregue: "entregue", atrasado: "atrasado", atrasada: "atrasada",
  pendente: "a pagar", futuro: "ainda não venceu", em_andamento: "ano em andamento",
};

function cnpjFmt(c) {
  const d = String(c || "").replace(/\D/g, "");
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : d;
}

// O bloco da empresa (CNPJ + Transferir pra PF) mora no Dashboard em PJ; DAS MEI
// e DASN-SIMEI são telas próprias no menu. O ano do DAS vai no hash (?ano=2026).

export function empresaHtml(empresa) {
  return `
    ${cnpjHtml(empresa)}
    <button class="row" id="btnTransf" type="button" style="cursor:pointer;width:100%;text-align:left;margin:12px 0">
      <div class="badge" style="background:#2c7a73">${icon("repeat", { size: 18, color: "#fff" })}</div>
      <div style="flex:1"><div style="font:600 14px var(--font-body)">Pagar salário</div>
        <div style="font-size:11.5px;color:var(--color-neutral-600)">Pró-labore ou lucros: sai daqui e entra no PF</div></div>
      ${icon("chevron-right", { size: 16, color: "var(--color-neutral-500)" })}
    </button>`;
}

export function bindEmpresa(el, recarregar) {
  bindCnpj(el, recarregar);
  el.querySelector("#btnTransf").addEventListener("click", () => openTransferirPf(recarregar));
}

// Anos dos seletores: do ano em que a empresa abriu (consulta do CNPJ ou recibo da
// DASN) até `ate`. Sem abertura conhecida, os últimos 4 anos. O ano escolhido
// entra sempre, mesmo fora da faixa (veio de um link antigo).
export function opcoesDeAno(abertura, selecionado, ate = new Date().getFullYear()) {
  const desde = abertura ? Number(String(abertura).slice(0, 4)) : new Date().getFullYear() - 3;
  const anos = new Set([selecionado]);
  for (let a = ate; a >= desde; a--) anos.add(a);
  return [...anos].sort((x, y) => y - x).map((a) => `<option ${a === selecionado ? "selected" : ""}>${a}</option>`).join("");
}

function moldura(root, titulo) {
  root.innerHTML = `
    <div class="scr-header"><div><div class="scr-kicker">EMPRESA</div><h3>${titulo}</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"><div class="loading-hint">Carregando…</div></div>`;
  bindAcoesHeader(root);
  return root.querySelector(".scr-scroll");
}

export async function renderDas(params = {}) {
  const root = document.getElementById("view-das");
  const ano = Number(params.ano) || new Date().getFullYear();
  const alvo = moldura(root, "DAS MEI");
  const [das, empresa] = await Promise.all([get(`/api/das?ano=${ano}`), get("/api/empresa")]);
  const pagos = das.filter((d) => d.status === "pago");
  alvo.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
      <select class="input" id="f-ano" style="width:auto">
        ${opcoesDeAno(empresa.abertura, ano, new Date().getFullYear() + 1)}
      </select>
      <span style="flex:1;font-size:12.5px;color:var(--color-neutral-600)">${pagos.length}/${das.length} pagos · <span class="privacy-value">${fmtBRL(pagos.reduce((s, d) => s + (d.valor || 0), 0))}</span></span>
      <a href="${PGMEI}" target="_blank" rel="noopener" style="font-size:12.5px">Emitir guia ↗</a>
    </div>
    ${das.map(dasRow).join("")}`;
  alvo.querySelector("#f-ano").addEventListener("change", (e) => navigate("das", { ano: e.target.value }));
  alvo.querySelectorAll("[data-das]").forEach((el) => el.addEventListener("click", () =>
    openDas(das.find((d) => d.competencia === el.dataset.das), () => renderDas({ ano }))));
}

export async function renderDasn() {
  const root = document.getElementById("view-dasn");
  const alvo = moldura(root, "DASN-SIMEI");
  const dasn = await get("/api/dasn");
  alvo.innerHTML = `
    <p class="text-muted" style="font-size:12px;margin:0 0 8px">Entregue até 31 de maio do ano seguinte. <a href="${DASN}" target="_blank" rel="noopener">Fazer a declaração ↗</a></p>
    <label class="btn btn-secondary" style="display:inline-flex;cursor:pointer;margin-bottom:10px">${icon("upload", { size: 16 })}Importar recibo da DASN (PDF)
      <input type="file" id="f-dasn-import" accept=".pdf" hidden>
    </label>
    ${dasn.map(dasnRow).join("")}`;
  alvo.querySelector("#f-dasn-import").addEventListener("change", (e) => importarDasn(e.target, renderDasn));
  alvo.querySelectorAll("[data-dasn]").forEach((el) => el.addEventListener("click", () =>
    openDasn(dasn.find((d) => d.ano === Number(el.dataset.dasn)), renderDasn)));
}

// ---- CNPJ ----

function cnpjHtml({ cnpj, dados, consultado_em: quando }) {
  const formulario = `<div class="card">
      <div class="field"><label>CNPJ</label><input class="input" id="f-cnpj" inputmode="numeric" placeholder="00.000.000/0000-00" value="${escapeHtml(cnpjFmt(cnpj))}"></div>
      <button class="btn btn-primary btn-block" id="btnConsultar" style="justify-content:center;margin-top:10px">Consultar na Receita</button>
    </div>`;
  if (!cnpj || !dados?.razao_social) return formulario;
  const ativa = (dados.descricao_situacao_cadastral || "").toUpperCase() === "ATIVA";
  const mei = dados.opcao_pelo_mei === true ? "Sim" : dados.opcao_pelo_mei === false ? "Não" : "—";
  const end = [dados.logradouro, dados.numero, dados.bairro, dados.municipio && `${dados.municipio}/${dados.uf}`].filter(Boolean).join(", ");
  const linha = (rotulo, valor) => valor ? `<div style="display:flex;gap:10px;padding:5px 0;font-size:13px">
      <span style="color:var(--color-neutral-600);flex:none;width:110px">${rotulo}</span><span style="flex:1">${escapeHtml(String(valor))}</span></div>` : "";
  return `<div class="card" id="cardCnpj">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <div style="flex:1;min-width:0">
          <div style="font:700 15px var(--font-heading)">${escapeHtml(dados.nome_fantasia || dados.razao_social)}</div>
          <div style="font-size:12px;color:var(--color-neutral-600)">${cnpjFmt(cnpj)}</div>
        </div>
        <span style="flex:none;padding:3px 9px;border-radius:999px;font:700 11px var(--font-heading);color:#fff;background:${ativa ? "#2e9e5b" : "#c0392b"}">${escapeHtml(dados.descricao_situacao_cadastral || "?")}</span>
      </div>
      <div style="margin-top:10px">
        ${linha("Razão social", dados.razao_social)}
        ${linha("MEI", mei)}
        ${linha("Aberta em", fmtDate(dados.data_inicio_atividade))}
        ${linha("Atividade", dados.cnae_fiscal_descricao)}
        ${linha("Endereço", end)}
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px">
        <span style="flex:1;font-size:11px;color:var(--color-neutral-500)">${quando ? `Consultado em ${fmtDate(quando.slice(0, 10))}` : ""}</span>
        <button class="btn btn-secondary" id="btnTrocar">Trocar</button>
        <button class="btn btn-secondary" id="btnAtualizar">Atualizar</button>
      </div>
    </div>`;
}

function bindCnpj(scroll, recarregar) {
  const consultar = async (cnpj, btn) => {
    btn.disabled = true;
    try { await post("/api/empresa/consultar", { cnpj }); toast("Dados do CNPJ atualizados"); recarregar(); }
    catch (e) { toast(e.message, true); btn.disabled = false; }
  };
  const btnConsultar = scroll.querySelector("#btnConsultar");
  btnConsultar?.addEventListener("click", () => consultar(scroll.querySelector("#f-cnpj").value, btnConsultar));
  const btnAtualizar = scroll.querySelector("#btnAtualizar");
  btnAtualizar?.addEventListener("click", async () => {
    const { cnpj } = await get("/api/empresa");
    consultar(cnpj, btnAtualizar);
  });
  scroll.querySelector("#btnTrocar")?.addEventListener("click", () => {
    scroll.querySelector("#cardCnpj").outerHTML = cnpjHtml({});
    const b = scroll.querySelector("#btnConsultar");
    b.addEventListener("click", () => consultar(scroll.querySelector("#f-cnpj").value, b));
  });
}

// ---- Salário (transferência pra PF) ----

// O lucro que ainda dá pra tirar do mês: entrou − despesas − o que já foi pago.
// `saidas` do /api/dashboard já inclui as retiradas, por isso entradas − saidas.
function lucroDoMes(row) {
  const entrou = row?.entradas || 0, retirado = row?.retiradas_pf || 0;
  const despesas = Math.round(((row?.saidas || 0) - retirado) * 100) / 100;
  return { entrou, despesas, retirado, disponivel: Math.round((entrou - despesas - retirado) * 100) / 100 };
}

const ehRetirada = (l) => l.tipo === "boleto" && (l.descricao || "").endsWith(" → PF");

// Régua do salário: o que sobra da média de faturamento depois do custo fixo do mês
// (/api/pj/custo_fixo). É estimativa — o mês real pode faturar mais ou menos.
export function reguaSalarioHtml(cf) {
  if (!cf) return "";
  const sobra = Math.max(cf.sobra, 0);
  const partes = [
    ["Assinaturas", cf.total_assinaturas, "var(--dado-assinaturas, var(--color-accent-3))"],
    ["Contas fixas", cf.total_contas, "var(--dado-contas, var(--color-negativo))"],
    ["DAS", cf.das?.por_mes || 0, "var(--dado-cartao, var(--color-accent-2))"],
    ["Dá pra tirar", sobra, "var(--dado-sobra, var(--color-positivo))"],
  ].filter(([, v]) => v > 0);
  const linha = (rot, v) => `<div class="at-linha"><span>${rot}</span><b class="privacy-value">${v}</b></div>`;
  return `<div class="card elev-sm bloco">
    <div class="bloco-h"><h4>Quanto dá pra tirar por mês</h4><span style="font-size:12.5px;color:var(--color-neutral-400)">${cf.meses_media ? `média de ${cf.meses_media} ${cf.meses_media === 1 ? "mês" : "meses"}` : "sem faturamento ainda"}</span></div>
    <div class="fig md privacy-value" style="color:${cf.sobra >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"}">${fmtBRLHtml(sobra)}</div>
    ${partes.length ? `<div class="pilulas" style="margin-top:12px">${partes.map(([, v, c]) => `<i style="flex:${v} 0 0;background:${c}"></i>`).join("")}</div>
    <div class="leg">${partes.map(([n, v, c]) => `<div><i style="background:${c}"></i>${n}<b class="privacy-value">${fmtBRL(v)}</b></div>`).join("")}</div>` : ""}
    <div class="at-pe" style="margin-top:12px">
      ${linha("Faturamento médio", fmtBRL(cf.faturamento_medio))}
      ${linha("− Custo fixo mensal", fmtBRL(cf.total))}
    </div>
  </div>`;
}

// O custo fixo item a item: é o que se corta quando a régua aperta.
function custoFixoHtml(cf) {
  if (!cf) return "";
  const item = (x) => `<div class="at-linha"><span>${escapeHtml(x.descricao)}${x.periodicidade !== "mensal" ? ` <small class="privacy-value" style="color:var(--color-neutral-500)">${fmtBRL(x.valor)}/${x.periodicidade === "anual" ? "ano" : "2 anos"}</small>` : ""}</span><b class="privacy-value">${fmtBRL(x.por_mes)}</b></div>`;
  const grupo = (titulo, itens, total) => itens.length ? `<div class="tile-rot" style="margin:12px 0 4px;display:flex;justify-content:space-between"><span>${titulo}</span><span class="privacy-value">${fmtBRL(total)}</span></div>${itens.map(item).join("")}` : "";
  return `<div class="card elev-sm bloco">
    <div class="bloco-h"><h4>Custo fixo por mês</h4><b class="privacy-value">${fmtBRL(cf.total)}</b></div>
    ${grupo("Assinaturas", cf.assinaturas, cf.total_assinaturas)}
    ${grupo("Contas fixas", cf.contas, cf.total_contas)}
    ${cf.das ? grupo("Imposto", [cf.das], cf.das.por_mes) : ""}
    ${!cf.total ? `<p class="text-muted" style="font-size:12.5px;margin:6px 0 0">Nenhuma assinatura ou conta fixa lançada.</p>` : ""}
  </div>`;
}

export async function renderSalario() {
  await ensureMonthsLoaded();
  const root = document.getElementById("view-salario");
  const alvo = moldura(root, "Salário");
  const m = currentMonth();
  const [lancs, dash, cf] = await Promise.all([get(`/api/lancamentos?month_id=${m.id}`), get(`/api/dashboard?ano=${m.ano}`),
    get(`/api/pj/custo_fixo?month_id=${m.id}`).catch(() => null)]);
  const l = lucroDoMes(dash.meses.find((r) => r.month_id === m.id));
  const pagos = lancs.filter(ehRetirada);
  const acoes = [{ label: "Pagar salário", icon: "wallet", onClick: () => openTransferirPf(renderSalario) }];
  alvo.innerHTML = `
    ${monthSelectorHtml("sal")}
    ${acoesCardsHtml(acoes)}
    <div class="duas-col"><div class="col-lista">
    <div class="hero">
      <div class="hero-rot">Lucro disponível em ${escapeHtml(m.nome)}</div>
      <div class="fig privacy-value" style="color:${l.disponivel >= 0 ? "var(--color-text)" : "var(--color-negativo)"}">${fmtBRLHtml(l.disponivel)}</div>
      <div class="chip privacy-value">Entrou ${fmtBRL(l.entrou)} − despesas ${fmtBRL(l.despesas)} − já pago ${fmtBRL(l.retirado)}</div>
    </div>
    ${reguaSalarioHtml(cf)}
    <div class="secao-titulo">Pagos em ${escapeHtml(m.nome)}</div>
    ${pagos.length ? pagos.map(retiradaRow).join("") : emptyState("wallet", `Nenhum pagamento em ${m.nome}`)}
    </div><aside class="col-resumo">${custoFixoHtml(cf)}</aside></div>`;
  bindAcoesCards(alvo, acoes);
  bindMonthSelector(alvo, "sal", renderSalario);
  alvo.querySelectorAll("[data-retirada]").forEach((el) => el.addEventListener("click", async () => {
    if (!(await confirmDialog("Desfazer este pagamento? Ele sai daqui e das Entradas do PF."))) return;
    try {
      const r = await del(`/api/pj/transferir_pf/${el.dataset.retirada}`);
      toast(r.pf === "removido" ? "Desfeito aqui e no PF" : "Desfeito aqui — a entrada no PF não foi achada (mudou de valor ou nome?)", r.pf !== "removido");
      renderSalario();
    } catch (e) { toast(e.message, true); }
  }));
}

function retiradaRow(l) {
  return `<div class="row" data-retirada="${l.id}" style="cursor:pointer">
    <div class="badge" style="background:#2c7a73">${icon("wallet", { size: 18, color: "#fff" })}</div>
    <div style="flex:1;min-width:0">
      <div style="font:600 14px var(--font-body)">${escapeHtml(l.descricao.slice(0, -" → PF".length))}</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${escapeHtml(l.categoria || "")} · entrou no PF</div>
    </div>
    <div class="privacy-value" style="font:700 14px var(--font-heading);flex:none">${fmtBRL(l.valor)}</div>
  </div>`;
}

// Grava os dois lados de uma vez (saída paga aqui, entrada no PF) — ver
// /api/pj/transferir_pf. O mês vai como ano+ordem: os ids de months são de cada banco.
export async function openTransferirPf(onSaved) {
  await ensureMonthsLoaded();
  const dash = await get(`/api/dashboard?ano=${state.year}`);
  const mesAberto = currentMonth()?.ordem ?? new Date().getMonth() + 1;
  openModal({
    title: "Pagar salário",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Tipo</label>
        <select class="input" id="f-tc"><option>Distribuição de lucros</option><option>Pró-labore</option><option>Reembolso</option></select>
      </div>
      <div class="field" style="margin-bottom:10px"><label>Mês</label>
        <select class="input" id="f-tm">
          ${state.months.map((m) => `<option value="${m.ordem}" ${m.ordem === mesAberto ? "selected" : ""}>${m.nome}/${m.ano}</option>`).join("")}
        </select>
      </div>
      <div class="field" style="margin-bottom:4px"><label>Valor</label><input class="input" id="f-tv" type="number" step="0.01" inputmode="decimal"></div>
      <div class="privacy-value" id="f-lucro" style="font-size:12px;color:var(--color-neutral-400);margin-bottom:10px"></div>
      <div class="field"><label>Descrição (opcional)</label><input class="input" id="f-td"></div>
      <p class="text-muted" style="font-size:12px;margin:10px 0 0">Já entra nas Entradas do PF, no mesmo mês. Aqui fica em Salário, fora das Despesas.</p>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Pagar</button>`,
    onMount: (el, close) => {
      // Sugere o lucro do mês escolhido; depois que a pessoa digita, o valor é dela.
      const valor = el.querySelector("#f-tv");
      let digitado = false;
      valor.addEventListener("input", () => { digitado = true; });
      const sugerir = () => {
        const l = lucroDoMes(dash.meses.find((r) => r.ordem === Number(el.querySelector("#f-tm").value)));
        el.querySelector("#f-lucro").textContent = `Entrou ${fmtBRL(l.entrou)} − despesas ${fmtBRL(l.despesas)} − já pago ${fmtBRL(l.retirado)} = ${fmtBRL(l.disponivel)}`;
        if (!digitado) valor.value = l.disponivel > 0 ? l.disponivel.toFixed(2) : "";
      };
      el.querySelector("#f-tm").addEventListener("change", sugerir);
      sugerir();
      el.querySelector("#btn-go").addEventListener("click", async () => {
        try {
          await post("/api/pj/transferir_pf", {
            valor: parseFloat(el.querySelector("#f-tv").value) || 0,
            categoria: el.querySelector("#f-tc").value,
            ano: state.year,
            ordem: Number(el.querySelector("#f-tm").value),
            descricao: el.querySelector("#f-td").value,
          });
          close(); toast("Pago — já está nas Entradas do PF"); onSaved?.();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// ---- DAS MEI ----

function etiqueta(status) {
  return `<span style="font-size:11.5px;font-weight:600;color:${COR_STATUS[status]}">${ROTULO_STATUS[status]}</span>`;
}

function dasRow(d) {
  const sub = d.status === "pago"
    ? `pago em ${fmtDate(d.data_pagamento)}${d.tem_arquivo ? " · comprovante" : ""}`
    : `vence ${fmtDate(d.vencimento)}`;
  return `<div class="row" data-das="${d.competencia}" style="cursor:pointer">
    <div style="flex:1;min-width:0">
      <div style="font:600 14px var(--font-body)">${MESES[d.mes - 1]}</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${sub}</div>
    </div>
    <div style="text-align:right;flex:none">
      ${d.valor ? `<div class="privacy-value" style="font:700 14px var(--font-heading)">${fmtBRL(d.valor)}</div>` : ""}
      ${etiqueta(d.status)}
    </div>
  </div>`;
}

function openDas(d, onSaved) {
  const [a, m] = d.competencia.split("-");
  openModal({
    title: `DAS ${m}/${a}`,
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">Vence em ${fmtDate(d.vencimento)}. Com a data de pagamento preenchida, a guia conta como paga e entra em Despesas.</p>
      <div class="field" style="margin-bottom:10px"><label>Valor</label><input class="input" id="f-val" type="number" step="0.01" inputmode="decimal" value="${d.valor ?? d.valor_sugerido ?? ""}"></div>
      <div class="field" style="margin-bottom:10px"><label>Pago em (vazio = não pago)</label><input class="input" id="f-pago" type="date" value="${d.data_pagamento || ""}"></div>
      <div class="field"><label>Guia / comprovante</label>
        ${d.tem_arquivo ? `<div style="margin-bottom:6px"><a href="/api/pj/arquivo/das/${d.id}?download=1">${escapeHtml(d.arquivo_nome)}</a></div>` : ""}
        <input class="input" id="f-arq" type="file" accept=".pdf,image/*">
      </div>`,
    actionsHtml: `
      ${d.status !== "pago" ? `<button class="btn btn-secondary" id="btn-hoje">Paguei hoje</button>` : ""}
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>`,
    onMount: (el, close) => {
      const salvar = async () => {
        const fd = new FormData();
        fd.append("valor", el.querySelector("#f-val").value);
        fd.append("data_pagamento", el.querySelector("#f-pago").value);
        const arq = el.querySelector("#f-arq").files[0];
        if (arq) fd.append("file", arq);
        try { await postForm(`/api/das/${d.competencia}`, fd); close(); toast("DAS salvo"); onSaved(); }
        catch (e) { toast(e.message, true); }
      };
      el.querySelector("#btn-save").addEventListener("click", salvar);
      el.querySelector("#btn-hoje")?.addEventListener("click", () => {
        el.querySelector("#f-pago").value = new Date().toISOString().slice(0, 10);
        salvar();
      });
    },
  });
}

// ---- DASN-SIMEI ----

// O que vale na barra: o DECLARADO quando existe (é o número oficial do ano, e anos
// antigos não têm nada lançado no app); senão o maior entre entradas e notas
// lançadas — o que já se sabe do ano em curso.
function dasnRow(d) {
  const declarado = d.faturamento_declarado != null;
  const valor = declarado ? d.faturamento_declarado : Math.max(d.entradas, d.notas);
  const rotulo = declarado ? "Declarado" : "Lançado no app";
  const pct = d.limite ? Math.min(100, (valor / d.limite) * 100) : 0;
  const cor = pct >= 100 ? "var(--color-negativo)" : pct >= 80 ? "#e0a030" : "var(--color-positivo)";
  return `<div class="row" data-dasn="${d.ano}" style="cursor:pointer;flex-wrap:wrap">
    <div style="flex:1;min-width:0">
      <div style="font:600 14px var(--font-body)">${d.ano}</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${d.status === "entregue" ? `entregue em ${fmtDate(d.data_entrega)}${d.tem_arquivo ? " · recibo" : ""}` : `prazo ${fmtDate(d.prazo)}`}</div>
    </div>
    <div style="text-align:right;flex:none">${etiqueta(d.status)}</div>
    <div style="flex-basis:100%;margin-top:6px">
      <div style="height:5px;border-radius:3px;background:rgba(127,127,127,.25);overflow:hidden"><div style="height:100%;width:${pct}%;background:${cor}"></div></div>
      <div style="font-size:11px;color:var(--color-neutral-600);margin-top:3px">
        ${!declarado && !valor
          ? `Nada lançado em ${d.ano} — importe o recibo ou lance o faturamento`
          : `${rotulo} <span class="privacy-value">${fmtBRL(valor)}</span> de <span class="privacy-value">${fmtBRL(d.limite)}</span> (limite MEI)`}
      </div>
    </div>
  </div>`;
}

// O recibo diz de que ano é, então importar não pergunta o ano: lê, mostra o que
// leu e grava naquele ano (com o PDF), marcando os DAS que ele lista como pagos.
// A data de cada pagamento não está no recibo e entra como o vencimento.
async function importarDasn(input, onSaved) {
  const f = input.files[0];
  input.value = "";
  if (!f) return;
  const fd = new FormData();
  fd.append("file", f);
  try {
    const lido = await postForm("/api/dasn/ler", fd);
    const das = lido.das || [];
    const ok = await confirmDialog(
      `Recibo da DASN-SIMEI ${lido.ano}${lido.retificadora ? " (retificadora)" : ""}: entregue em ${fmtDate(lido.data_entrega)}, ` +
      `receita bruta de ${fmtBRL(lido.faturamento_declarado ?? 0)}.` +
      (das.length ? ` Também marca ${das.length} DAS como pagos (${fmtBRL(das.reduce((s, d) => s + d.valor_pago, 0))}), com a data do vencimento — o recibo não traz o dia do pagamento. DAS já marcado à mão fica como está.` : "") +
      ` Salvar em ${lido.ano}?`);
    if (!ok) return;
    const r = await postForm("/api/dasn/importar", fd);
    toast(`DASN ${r.ano} salva${r.das_marcados ? ` · ${r.das_marcados} DAS marcados como pagos` : ""}`);
    onSaved();
  } catch (e) { toast(e.message, true); }
}

function openDasn(d, onSaved) {
  openModal({
    title: `DASN-SIMEI ${d.ano}`,
    bodyHtml: `
      <div class="stat-grid" style="margin-bottom:12px">
        <div><div class="stat-label">Entradas no ano</div><div class="stat-value privacy-value">${fmtBRL(d.entradas)}</div></div>
        <div><div class="stat-label">Notas emitidas</div><div class="stat-value privacy-value">${fmtBRL(d.notas)}</div></div>
      </div>
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">Na declaração vai a receita bruta do ano inteiro, com ou sem nota. Prazo: ${fmtDate(d.prazo)}.</p>
      <div class="field" style="margin-bottom:10px"><label>Faturamento declarado</label><input class="input" id="f-fat" type="number" step="0.01" inputmode="decimal" value="${d.faturamento_declarado ?? d.entradas ?? ""}"></div>
      <div class="field" style="margin-bottom:10px"><label>Entregue em (vazio = não entregue)</label><input class="input" id="f-ent" type="date" value="${d.data_entrega || ""}"></div>
      <div class="field"><label>Recibo / certificado da declaração</label>
        ${d.tem_arquivo ? `<div style="margin-bottom:6px"><a href="/api/pj/arquivo/dasn/${d.id}?download=1">${escapeHtml(d.arquivo_nome)}</a></div>` : ""}
        <input class="input" id="f-arq" type="file" accept=".pdf,image/*">
      </div>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-save">Salvar</button>`,
    onMount: (el, close) => {
      // Anexar o recibo aqui também preenche entrega e faturamento a partir dele.
      el.querySelector("#f-arq").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (!f || !/\.pdf$/i.test(f.name)) return;
        const fd = new FormData();
        fd.append("file", f);
        try {
          const lido = await postForm("/api/dasn/ler", fd);
          if (lido.ano !== d.ano) { toast(`Esse recibo é de ${lido.ano}, não de ${d.ano}`, true); return; }
          if (lido.data_entrega) el.querySelector("#f-ent").value = lido.data_entrega;
          if (lido.faturamento_declarado != null) el.querySelector("#f-fat").value = lido.faturamento_declarado;
          toast("Preenchido a partir do recibo");
        } catch (err) { toast(err.message, true); }
      });
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const fd = new FormData();
        fd.append("faturamento_declarado", el.querySelector("#f-fat").value);
        fd.append("data_entrega", el.querySelector("#f-ent").value);
        const arq = el.querySelector("#f-arq").files[0];
        if (arq) fd.append("file", arq);
        try { await postForm(`/api/dasn/${d.ano}`, fd); close(); toast("Declaração salva"); onSaved(); }
        catch (e) { toast(e.message, true); }
      });
    },
  });
}
