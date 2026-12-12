import { get, post, put, del } from "../api.js";
import { fmtBRL, fmtBRLHtml, escapeHtml } from "../format.js";
import { navigate } from "../router.js";
import { ensureMonthsLoaded, allMonthsById, monthIndex } from "../months.js";
import { state } from "../state.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { emptyState } from "../empty.js";
import { badgeHtml } from "../badge-color.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { abrirNovoLancamento } from "./addLancamento.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { anexosLancamentoHtml, bindAnexosLancamento } from "../anexos-lancamento.js";
import { abrirRevisao, contarRevisao } from "./revisao-faturas.js";
import { curvaPath } from "../charts.js";
import { icon } from "../icons.js";

let mensais = [];
let recorrentes = [];
let canceladas = [];
let pausadas = [];
let todas = [];
let estadoPorChave = new Map();

// Mirrors marca_assinatura()/ASSINATURAS_CONHECIDAS in app.py — the raw merchant
// text on a card statement varies month to month for the same real subscription
// (e.g. "Dm*Helphbomaxcom" one month, "Dm *Helphbomaxcom" — with a space — the
// next), so deduping the monthly catalog by exact descricao text was creating
// phantom duplicate entries. Match by canonical brand instead.
const MARCAS_CONHECIDAS = [
  [["netflix"], "netflix"],
  [["spotify"], "spotify"],
  [["youtube premium", "youtubepremium", "youtube music"], "youtube"],
  [["hbomax", "helphbomax", "hbo max"], "hbomax"],
  [["disney+", "disney plus"], "disneyplus"],
  [["deezer"], "deezer"],
  [["primevideo", "prime video"], "primevideo"],
  [["globoplay"], "globoplay"],
  [["google one", "googleone"], "googleone"],
  [["icloud"], "icloud"],
  [["adobe"], "adobe"],
  [["microsoft 365", "office 365"], "microsoft365"],
  [["wix"], "wix"],
  [["xbox game pass", "gamepass"], "gamepass"],
  [["duolingo"], "duolingo"],
];

function marcaDe(descricao) {
  const texto = (descricao || "").toLowerCase();
  for (const [palavras, marca] of MARCAS_CONHECIDAS) {
    if (palavras.some((p) => texto.includes(p))) return marca;
  }
  return texto.replace(/^(dm|ebn|zp|adobe)\s*\*?\s*/, "").replace(/[^a-z0-9]/g, "");
}

// O catálogo do ano: a cobrança mais recente de cada marca mensal, as anuais e bienais
// vivas, as canceladas, e o "por mês" equivalente (anual ÷ 12, bienal ÷ 24). É a ÚNICA
// conta desse número: o card do Hoje a importa, senão as duas telas divergiam (o card
// somava as cobranças do mês, com renovação anual e duplicata inclusas).
// `pausadas` = chaves de série (descrição em minúsculas) pausadas: saem da conta e
// vão pro grupo próprio. Cancelamento AGENDADO (a última cobrança ainda não passou)
// continua contando até lá; só a cancelada de fato sai.
export function resumoAssinaturas(all, pausadas = new Set()) {
  const pausada = (l) => pausadas.has((l.descricao || "").trim().toLowerCase());
  const agora = new Date();
  const idxHoje = agora.getFullYear() * 12 + agora.getMonth() + 1;
  const jaAcabou = (l) => { const m = allMonthsById.get(l.month_id); return !m || monthIndex(m) < idxHoje; };
  const byBrand = new Map();
  for (const l of all.filter((l) => (l.periodicidade || "mensal") === "mensal")) {
    const key = marcaDe(l.descricao);
    const prev = byBrand.get(key);
    if (!prev || l.month_id > prev.month_id) byBrand.set(key, l);
  }
  // encerrado_apos marca a ÚLTIMA cobrança de uma assinatura cancelada: ela sai dos
  // totais e vai pro grupo "Canceladas", mas os meses anteriores ficam intactos.
  const series = [...byBrand.values()];
  const canceladas = series.filter((l) => l.encerrado_apos && jaAcabou(l));
  const lista = series.filter((l) => !(l.encerrado_apos && jaAcabou(l)));
  const pausadasLista = lista.filter(pausada);
  const mensais = lista.filter((l) => !pausada(l));
  const recorrentesTodas = all.filter((l) => l.periodicidade === "anual" || l.periodicidade === "bienal");
  const marcasEncerradas = new Set(recorrentesTodas.filter((l) => l.encerrado_apos && jaAcabou(l)).map((l) => marcaDe(l.descricao)));
  canceladas.push(...recorrentesTodas.filter((l) => l.encerrado_apos && jaAcabou(l)));
  const vivasRec = recorrentesTodas.filter((l) => !marcasEncerradas.has(marcaDe(l.descricao)));
  pausadasLista.push(...vivasRec.filter(pausada));
  const recorrentes = vivasRec.filter((l) => !pausada(l));
  const soma = (lst) => lst.reduce((s, l) => s + l.valor, 0);
  const anuais = soma(recorrentes.filter((l) => l.periodicidade === "anual"));
  const bienais = soma(recorrentes.filter((l) => l.periodicidade === "bienal"));
  return {
    mensais, recorrentes, canceladas, pausadas: pausadasLista,
    porMes: soma(mensais) + anuais / 12 + bienais / 24,
    porAno: soma(mensais) * 12 + anuais + bienais / 2,
  };
}

export async function renderAssinaturas() {
  await ensureMonthsLoaded();
  const root = document.getElementById("view-assinaturas");
  root.innerHTML = shell();
  bindAcoesHeader(root);
  await loadContent(root);
}

function shell() {
  return `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>Assinaturas</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"></div>
  `;
}

async function loadContent(root) {
  const scroll = root.querySelector(".scr-scroll");
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  const [meses, estados, pendentes] = await Promise.all([
    Promise.all(state.months.map((m) => get(`/api/lancamentos?month_id=${m.id}`))),
    get("/api/assinaturas/estados").catch(() => []),
    contarRevisao(),
  ]);
  const all = meses.flat().filter((l) => l.tipo === "assinatura" && !l.cancelado);
  todas = all;
  estadoPorChave = new Map(estados.map((e) => [e.chave, e]));

  const resumo = resumoAssinaturas(all, new Set(estados.filter((e) => e.estado === "pausada").map((e) => e.chave)));
  ({ mensais, recorrentes, canceladas, pausadas } = resumo);
  const { porMes, porAno } = resumo;

  const revisar = () => abrirRevisao({
    assinaturas: [...mensais, ...recorrentes],
    abrirCancelar: (item, cb) => openCancelar(item, cb || (() => loadContent(root))),
    abrirDuplicatas: () => abrirDuplicatasModal(root),
    aoFechar: () => loadContent(root),
  });
  scroll.innerHTML = `
    ${heroHtml(porMes, porAno)}
    ${resumoDoMesHtml()}
    ${pendentes ? `<button type="button" class="rv-aviso" id="rvAviso">${icon("file-text", { size: 16 })}<span><b>${pendentes} ${pendentes === 1 ? "coisa" : "coisas"} pra revisar</b><small>preço mudou, assinatura nova ou que parou de cobrar</small></span>${icon("chevron-right", { size: 16 })}</button>` : ""}
    <div class="filtros as-abas" role="group" aria-label="Mostrar">
      <button type="button" data-aba="ativas">Ativas · ${mensais.length + recorrentes.length}</button>
      ${pausadas.length ? `<button type="button" data-aba="pausadas">Pausadas · ${pausadas.length}</button>` : ""}
      ${canceladas.length ? `<button type="button" data-aba="canceladas">Canceladas · ${canceladas.length}</button>` : ""}
    </div>
    <div id="asLista"></div>
    <div class="as-rodape">
      <button type="button" class="btn btn-secondary" id="asNova">${icon("plus", { size: 16 })}Nova assinatura</button>
      <button type="button" class="btn btn-secondary" id="asRevisao">${icon("file-text", { size: 16 })}Revisão de faturas</button>
    </div>`;
  if (aba === "pausadas" && !pausadas.length || aba === "canceladas" && !canceladas.length) aba = "ativas";
  const pintar = () => {
    scroll.querySelectorAll(".as-abas [data-aba]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.aba === aba)));
    const lista = scroll.querySelector("#asLista");
    lista.innerHTML = aba === "ativas" ? listaAtivasHtml() : aba === "pausadas" ? listaPausadasHtml() : listaCanceladasHtml();
    lista.querySelectorAll("[data-id]").forEach((el) => el.addEventListener("click", () => {
      const item = [...mensais, ...recorrentes, ...canceladas, ...pausadas].find((x) => x.id === Number(el.dataset.id));
      if (item) openEdit(item, () => loadContent(root));
    }));
  };
  scroll.querySelectorAll(".as-abas [data-aba]").forEach((b) => b.addEventListener("click", () => { aba = b.dataset.aba; pintar(); }));
  scroll.querySelector("#rvAviso")?.addEventListener("click", revisar);
  scroll.querySelector("#asRevisao").addEventListener("click", revisar);
  scroll.querySelector("#asNova").addEventListener("click", (e) => abrirNovoLancamento({ tipo: "assinatura", origem: e.currentTarget }));
  pintar();
}

let aba = "ativas";
// A tela é o catálogo de hoje: o mês é o do calendário, não o escolhido em outra tela.
const mesDeHoje = () => { const d = new Date(); return [...allMonthsById.values()].find((m) => m.ano === d.getFullYear() && m.ordem === d.getMonth() + 1) || null; };
const noMes = (l) => l.valor / (l.periodicidade === "anual" ? 12 : l.periodicidade === "bienal" ? 24 : 1);
const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

// Total por mês, a barra de peso (um traço por assinatura, largura = quanto pesa no
// mês) e quem são as duas que mais pesam.
function heroHtml(porMes, porAno) {
  const vivas = [...mensais, ...recorrentes].sort((a, b) => noMes(b) - noMes(a));
  const top = vivas.slice(0, 2);
  const pct = porMes ? Math.round(top.reduce((t, l) => t + noMes(l), 0) / porMes * 100) : 0;
  return `<div class="as-hero">
    <div class="hj-num hj-num-xg privacy-value">${fmtBRLHtml(porMes)}</div>
    <div class="hj-rot">por mês · <span class="privacy-value">${fmtBRL(porAno)}</span> por ano${recorrentes.length ? " · anuais divididas por 12" : ""}</div>
    ${vivas.length ? `<div class="as-peso" aria-hidden="true">${vivas.map((l) => `<i style="flex:${noMes(l).toFixed(2)}"></i>`).join("")}</div>` : ""}
    ${top.length > 1 ? `<div class="hj-rot"><b class="as-tinta">${escapeHtml(top[0].descricao)} e ${escapeHtml(top[1].descricao)}</b> são ${pct}% do total</div>` : ""}
  </div>`;
}

// A linha deste mês de cada série mensal, e se ela já foi cobrada: veio de fatura
// (banco), foi marcada paga, ou o dia de vencimento já passou.
function situacaoDoMes() {
  const cur = mesDeHoje();
  const hoje = new Date();
  const ehMesAtual = cur && cur.ano === hoje.getFullYear() && cur.ordem === hoje.getMonth() + 1;
  return mensais.map((serie) => {
    const chave = (serie.descricao || "").trim().toLowerCase();
    const l = (cur && todas.find((x) => x.month_id === cur.id && (x.descricao || "").trim().toLowerCase() === chave)) || serie;
    // Cobrança vinda da fatura: o dia é o da compra, não o vencimento cadastrado.
    const diaCompra = l.banco && l.data_compra ? Number(l.data_compra.slice(8, 10)) : null;
    const dia = diaCompra || l.dia_vencimento || (l.data_compra ? Number(l.data_compra.slice(8, 10)) : null);
    const cobrada = !!(l.pago || (l.banco && l.month_id === cur?.id) || (ehMesAtual && dia && dia < hoje.getDate()));
    return { l, dia, cobrada, faltam: ehMesAtual && dia ? dia - hoje.getDate() : null };
  });
}

function resumoDoMesHtml() {
  const cur = mesDeHoje();
  const sit = situacaoDoMes();
  const ja = sit.filter((s) => s.cobrada).reduce((t, s) => t + s.l.valor, 0);
  const vem = sit.filter((s) => !s.cobrada).reduce((t, s) => t + s.l.valor, 0);
  const prox = sit.filter((s) => !s.cobrada && s.dia).sort((a, b) => a.dia - b.dia)[0];
  return `<div class="mv-resumo as-resumo">
    <div><span class="hj-rot">Já cobrado</span><span class="hj-num privacy-value">${fmtBRL(ja).replace("R$ ", "")}</span></div>
    <div><span class="hj-rot">Falta em ${cur ? MES_CURTO[cur.ordem - 1] : "—"}</span><span class="hj-num privacy-value">${fmtBRL(vem).replace("R$ ", "")}</span></div>
    <div><span class="hj-rot">Próxima</span><span class="hj-num">${prox ? `dia ${prox.dia}` : "—"}</span></div>
  </div>`;
}

const linha = (a, sub, valor, extra = "") => `<button type="button" class="mv-l" data-id="${a.id}">
    ${badgeHtml(a.descricao, 34)}
    <span class="mv-meio"><b>${escapeHtml(a.descricao)}</b><span>${escapeHtml(sub)}</span></span>
    <span class="mv-val privacy-value">${fmtBRL(valor)}${extra ? `<small>${extra}</small>` : ""}</span>
  </button>`;

const grupo = (titulo, total, linhas) => linhas.length
  ? `<div class="mv-dia"><b>${titulo}</b><span class="privacy-value">${total}</span></div><div class="mv-lista">${linhas.join("")}</div>` : "";

function listaAtivasHtml() {
  if (!mensais.length && !recorrentes.length) return emptyState(null, "Nenhuma assinatura cadastrada ainda");
  const cur = mesDeHoje();
  const sit = situacaoDoMes();
  const fim = (l) => { if (!l.encerrado_apos) return ""; const m = allMonthsById.get(l.month_id); return m ? ` · termina após ${MES_CURTO[m.ordem - 1]}` : ""; };
  const subVem = (s) => [s.dia ? `dia ${s.dia}` : null, s.faltam === 0 ? "hoje" : s.faltam === 1 ? "amanhã" : s.faltam > 1 && s.faltam <= 7 ? `em ${s.faltam} dias` : null, s.l.banco].filter(Boolean).join(" · ") + fim(s.l);
  const subJa = (s) => [s.dia ? `dia ${s.dia}` : null, s.l.banco, s.l.pago ? "pago" : "cobrada"].filter(Boolean).join(" · ") + fim(s.l);
  const vem = sit.filter((s) => !s.cobrada).sort((a, b) => (a.dia || 99) - (b.dia || 99));
  const ja = sit.filter((s) => s.cobrada).sort((a, b) => (b.dia || 0) - (a.dia || 0));
  const soma = (lst) => fmtBRL(lst.reduce((t, s) => t + s.l.valor, 0));
  const anuais = recorrentes.filter((l) => l.periodicidade === "anual");
  const bienais = recorrentes.filter((l) => l.periodicidade === "bienal");
  const rec = (l) => linha(l, renovacaoDe(l) || "sem data de renovação", l.valor, `≈ ${fmtBRL(noMes(l))}/mês`);
  const mesNome = cur ? cur.nome.toLowerCase() : "este mês";
  return grupo(`Ainda vão cobrar em ${mesNome}`, soma(vem), vem.map((s) => linha(s.l, subVem(s), s.l.valor)))
    + grupo("Já cobradas", soma(ja), ja.map((s) => linha(s.l, subJa(s), s.l.valor)))
    + grupo("Anuais", `${fmtBRL(anuais.reduce((t, l) => t + l.valor, 0))}/ano`, anuais.map(rec))
    + grupo("Bienais", `${fmtBRL(bienais.reduce((t, l) => t + l.valor, 0))} a cada 2 anos`, bienais.map(rec));
}

function listaCanceladasHtml() {
  const quando = (a) => {
    const e = estadoPorChave.get((a.descricao || "").trim().toLowerCase());
    if (e?.cancelado_em) return `cancelada em ${new Date(e.cancelado_em + "T00:00").toLocaleDateString("pt-BR")}`;
    const m = allMonthsById.get(a.month_id);
    return m ? `última cobrança em ${m.nome.toLowerCase()}/${m.ano}` : "cancelada";
  };
  const menos = canceladas.reduce((t, l) => t + noMes(l), 0);
  return grupo("Canceladas", `${fmtBRL(menos)}/mês a menos`, canceladas.map((a) => linha(a, quando(a), a.valor, "reativar")));
}

function listaPausadasHtml() {
  const desde = (a) => {
    const e = estadoPorChave.get((a.descricao || "").trim().toLowerCase());
    return `pausada${e?.atualizado_em ? ` desde ${new Date(e.atualizado_em).toLocaleDateString("pt-BR")}` : ""} · fora da conta`;
  };
  const fora = pausadas.reduce((t, l) => t + noMes(l), 0);
  return grupo("Pausadas", `${fmtBRL(fora)}/mês fora da conta`, pausadas.map((a) => linha(a, desde(a), a.valor, "reativar")));
}

// Quando a próxima cobrança cai — só faz sentido pra anual/bienal (a mensal é todo
// mês). Os três campos são independentes e podem vir vazios em registro antigo, por
// isso cada combinação tem seu texto em vez de assumir que os três existem:
// bienal guarda o ANO explícito (a cobrança pula um ano, não dá pra inferir);
// anual guarda só dia+mês, porque repete todo ano.
function renovacaoDe(a) {
  const per = a.periodicidade;
  if (per !== "anual" && per !== "bienal") return "";
  const mes = a.mes_vencimento ? MESES[a.mes_vencimento - 1] : null;
  if (!mes) return "sem data de renovação";
  const quando = a.dia_vencimento ? `${a.dia_vencimento} de ${mes}` : mes;
  return per === "bienal" && a.ano_vencimento
    ? `renova ${quando} de ${a.ano_vencimento}`
    : `renova ${quando}`;
}




const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

export function periodoFieldsHtml(item) {
  const per = item.periodicidade || "mensal";
  return `
    <div id="f-per-recorrente" style="display:${per === "mensal" ? "none" : ""}">
      <div style="display:flex;gap:8px;margin-bottom:10px">
        <div class="field" style="flex:1"><label>Mês da cobrança</label>
          <select class="input" id="f-mes-venc">
            ${MESES.map((nome, i) => `<option value="${i + 1}" ${item.mes_vencimento === i + 1 ? "selected" : ""}>${nome}</option>`).join("")}
          </select>
        </div>
        <div class="field" style="flex:1"><label>Dia</label><input class="input" id="f-dia-venc" type="number" min="1" max="31" value="${item.dia_vencimento ?? ""}"></div>
      </div>
      <div id="f-ano-wrap" class="field" style="margin-bottom:10px;display:${per === "bienal" ? "" : "none"}">
        <label>Ano da próxima cobrança</label><input class="input" id="f-ano-venc" type="number" value="${item.ano_vencimento ?? new Date().getFullYear()}">
      </div>
    </div>`;
}

export function openEdit(item, onSaved) {
  openModal({
    title: "Editar assinatura",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Nome</label><input class="input" id="f-desc" value="${escapeHtml(item.descricao || "")}"></div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("assinatura", item.categoria)}</div>
      <div class="field" style="margin-bottom:10px"><label>Valor</label><input class="input" id="f-val" type="number" step="0.01" value="${item.valor ?? ""}"></div>
      <div class="field" style="margin-bottom:10px"><label>Periodicidade</label>
        <select class="input" id="f-per">
          <option value="mensal" ${item.periodicidade === "mensal" || !item.periodicidade ? "selected" : ""}>Mensal</option>
          <option value="anual" ${item.periodicidade === "anual" ? "selected" : ""}>Anual</option>
          <option value="bienal" ${item.periodicidade === "bienal" ? "selected" : ""}>Bienal</option>
        </select>
      </div>
      ${periodoFieldsHtml(item)}
      <div class="field" style="margin-bottom:10px"><label>Histórico de preço</label><div id="f-hist" class="ph"><div class="loading-hint">Carregando…</div></div></div>
      <div class="field" style="margin-bottom:10px"><label>Meses em que foi cobrada${(item.periodicidade || "mensal") !== "mensal" && item.mes_vencimento ? ` · <span style="color:var(--color-accent-500)">●</span> renova em ${MESES[item.mes_vencimento - 1]}` : ""}</label><div id="f-cal"></div></div>
      ${anexosLancamentoHtml()}
    `,
    actionsHtml: `
      <button class="btn btn-danger" id="btn-del">Excluir</button>
      ${item.encerrado_apos || pausadaChave(item)
        ? `<button class="btn btn-secondary" id="btn-reativar">Reativar</button>`
        : `<button class="btn btn-secondary" id="btn-pausar">Pausar</button><button class="btn btn-secondary" id="btn-cancelar">Cancelar assinatura</button>`}
      <button class="btn btn-secondary" data-close>Fechar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>
    `,
    onMount: (el, close) => {
      bindCategoriaField(el);
      bindAnexosLancamento(el, item?.id);
      let mudouCalendario = false;
      const cal = el.querySelector("#f-cal");
      if (cal) calendarioDaSerie(cal, item, () => { mudouCalendario = true; });
      el.querySelector("[data-close]")?.addEventListener("click", () => { if (mudouCalendario) onSaved(); });
      historicoPreco(el.querySelector("#f-hist"), item);
      el.querySelector("#btn-cancelar")?.addEventListener("click", () => { close(); openCancelar(item, onSaved); });
      el.querySelector("#btn-pausar")?.addEventListener("click", async () => {
        try { await post("/api/assinaturas/estado", { lancamento_id: item.id, estado: "pausada" }); close(); toast("Pausada: fora da conta até reativar"); onSaved(); }
        catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-reativar")?.addEventListener("click", async () => {
        try {
          if (item.encerrado_apos) await put(`/api/lancamentos/${item.id}`, { encerrado_apos: 0 });
          await post("/api/assinaturas/estado", { lancamento_id: item.id, estado: "ativa" });
          close(); toast("Reativada"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      const perSel = el.querySelector("#f-per");
      perSel.addEventListener("change", () => {
        el.querySelector("#f-per-recorrente").style.display = perSel.value === "mensal" ? "none" : "";
        el.querySelector("#f-ano-wrap").style.display = perSel.value === "bienal" ? "" : "none";
      });
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const per = perSel.value;
        const payload = {
          descricao: el.querySelector("#f-desc").value.trim(),
          categoria: lerCategoria(el),
          valor: parseFloat(el.querySelector("#f-val").value) || 0,
          periodicidade: per,
        };
        if (per !== "mensal") {
          payload.mes_vencimento = parseInt(el.querySelector("#f-mes-venc").value) || null;
          payload.dia_vencimento = parseInt(el.querySelector("#f-dia-venc").value) || null;
          payload.ano_vencimento = per === "bienal" ? (parseInt(el.querySelector("#f-ano-venc").value) || null) : null;
        }
        try {
          // Nome novo vale pra série inteira: renomear só esta linha faria o mês
          // seguinte ser gerado com o nome antigo, como outra assinatura.
          if (payload.descricao && payload.descricao !== item.descricao) {
            await put(`/api/lancamentos/serie/${item.id}`, { descricao: payload.descricao });
          }
          await put(`/api/lancamentos/${item.id}`, payload);
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-del").addEventListener("click", async () => {
        if (!(await confirmDialog("Excluir esta assinatura?"))) return;
        try { await del(`/api/lancamentos/${item.id}`); close(); toast("Excluído"); onSaved(); }
        catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Corta a assinatura a partir de um mês: ela some dos gastos dali em diante e os
// meses anteriores ficam como estão (DELETE /api/lancamentos/fixo/<id>?a_partir=).
// Só oferece meses DEPOIS da primeira cobrança conhecida — cortar antes dela
// apagaria o histórico inteiro, e pra isso existe o Excluir.
function openCancelar(item, onSaved) {
  const marca = marcaDe(item.descricao);
  const primeira = Math.min(...todas.filter((l) => marcaDe(l.descricao) === marca)
    .map((l) => monthIndex(allMonthsById.get(l.month_id))));
  const hoje = new Date();
  const proximo = hoje.getFullYear() * 12 + hoje.getMonth() + 2;
  const opcoes = [...allMonthsById.values()].filter((m) => monthIndex(m) > primeira)
    .sort((a, b) => monthIndex(a) - monthIndex(b));
  if (!opcoes.length) { toast("Sem mês depois da primeira cobrança — use Excluir", true); return; }
  const padrao = opcoes.find((m) => monthIndex(m) >= proximo) || opcoes[opcoes.length - 1];
  const ultimaDe = (corteId) => {
    const i = opcoes.findIndex((m) => String(m.id) === String(corteId));
    const ant = i > 0 ? opcoes[i - 1] : [...allMonthsById.values()].find((m) => monthIndex(m) === monthIndex(opcoes[i]) - 1);
    return ant ? `${ant.nome}/${ant.ano}` : "—";
  };
  const hojeIso = new Date().toISOString().slice(0, 10);
  openModal({
    title: "Cancelar assinatura",
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">${escapeHtml(item.descricao)} continua contando até a última cobrança e sai dos gastos depois dela. O histórico fica.</p>
      <div class="field" style="margin-bottom:10px"><label>Cancelei em</label><input class="input" type="date" id="f-cancelado-em" value="${hojeIso}"></div>
      <div class="field" style="margin-bottom:4px"><label>Primeiro mês sem cobrança</label>
        <select class="input" id="f-corte">
          ${opcoes.map((m) => `<option value="${m.id}" ${m === padrao ? "selected" : ""}>${m.nome}/${m.ano}</option>`).join("")}
        </select>
      </div>
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">Última cobrança esperada: <b id="f-ultima">${ultimaDe(padrao.id)}</b></p>
      <div class="field" style="margin-bottom:10px"><label>Posso usar até (opcional)</label><input class="input" type="date" id="f-uso-ate"></div>
      <div class="field"><label>Observação (opcional)</label><input class="input" id="f-obs" maxlength="200" placeholder="ex: troquei pelo plano família"></div>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Voltar</button><button class="btn btn-danger" id="btn-go">Cancelar assinatura</button>`,
    onMount: (el, close) => {
      const corte = el.querySelector("#f-corte");
      corte.addEventListener("change", () => { el.querySelector("#f-ultima").textContent = ultimaDe(corte.value); });
      el.querySelector("#btn-go").addEventListener("click", async () => {
        try {
          await post("/api/assinaturas/estado", {
            lancamento_id: item.id, estado: "cancelada",
            cancelado_em: el.querySelector("#f-cancelado-em").value || null,
            uso_ate: el.querySelector("#f-uso-ate").value || null,
            observacao: el.querySelector("#f-obs").value,
          });
          await del(`/api/lancamentos/fixo/${item.id}?a_partir=${corte.value}`);
          close(); toast(`Cancelada · última cobrança ${ultimaDe(corte.value)}`); onSaved();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Server-side detection (GET /api/lancamentos/assinaturas_duplicadas) — same
// month + same canonical brand + same periodicidade counted more than once.
// Nothing is removed without the user reviewing and confirming here.
async function abrirDuplicatasModal(root) {
  let grupos;
  try {
    const r = await get("/api/lancamentos/assinaturas_duplicadas");
    grupos = r.grupos;
  } catch (e) { toast(e.message, true); return; }

  if (!grupos.length) {
    toast("Nenhuma duplicata encontrada");
    return;
  }

  openModal({
    title: `${grupos.length} possível(is) duplicata(s)`,
    width: "460px",
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">A opção mantida por padrão já vem marcada (prioriza quem tem banco identificado). Desmarque o que quiser manter, ou marque mais itens pra remover.</p>
      <div style="max-height:50vh;overflow-y:auto">
        ${grupos.map((g, gi) => `
          <div style="margin-bottom:14px;border-bottom:1px solid var(--color-divider);padding-bottom:10px">
            <div style="font:700 12px var(--font-heading);margin-bottom:6px">${escapeHtml(g.mes)} · ${escapeHtml(g.marca)} <span class="text-muted" style="font-weight:400">(${g.periodicidade})</span></div>
            ${g.itens.map((it) => `
              <label style="display:flex;align-items:center;gap:8px;padding:3px 0;font-size:13px;cursor:pointer">
                <input type="checkbox" data-remove="${it.id}" data-group="${gi}" ${it.id !== g.manter_id ? "checked" : ""}>
                <span style="flex:1">${escapeHtml(it.descricao)}${it.banco ? ` <span class="tag tag-neutral" style="font-size:9px">${escapeHtml(it.banco)}</span>` : ""}</span>
                <span class="privacy-value">${fmtBRL(it.valor)}</span>
              </label>
            `).join("")}
          </div>
        `).join("")}
      </div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Remover selecionadas</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const ids = [...el.querySelectorAll("[data-remove]:checked")].map((cb) => Number(cb.dataset.remove));
        if (!ids.length) { toast("Nada selecionado", true); return; }
        if (!(await confirmDialog(`Remover ${ids.length} lançamento(s) duplicado(s)?`))) return;
        try {
          await Promise.all(ids.map((id) => del(`/api/lancamentos/${id}`)));
          close(); toast(`${ids.length} removido(s)`); await loadContent(root);
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Grade de 12 meses de um ano: aceso = houve cobrança. Tocar liga/desliga aquele mês
// (POST /api/lancamentos/serie/<id>/mes/<month_id>); as setas trocam o ano.
async function calendarioDaSerie(el, item, aoMudar) {
  const MES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  const meses = [...allMonthsById.values()];
  const anos = [...new Set(meses.map((m) => m.ano))].sort();
  let ano = allMonthsById.get(item.month_id)?.ano || anos[anos.length - 1];
  let ligados = new Set();
  // Anual/bienal: o mês da renovação ganha um ponto, cobrado ou não (bienal só no
  // ano da cobrança, contado pela paridade do ano gravado).
  const per = item.periodicidade || "mensal";
  const renova = (m) => per !== "mensal" && m.ordem === item.mes_vencimento
    && (per !== "bienal" || !item.ano_vencimento || (m.ano - item.ano_vencimento) % 2 === 0);
  const carregar = async () => {
    const hist = await get(`/api/lancamentos/historico?id=${item.id}`);
    ligados = new Set(hist.filter((l) => !l.cancelado).map((l) => l.month_id));
  };
  const pintar = () => {
    const doAno = meses.filter((m) => m.ano === ano).sort((a, b) => a.ordem - b.ordem);
    const qtd = doAno.filter((m) => ligados.has(m.id)).length;
    el.innerHTML = `<div class="mes-cal">
        <div class="mes-cal-topo">
          <button type="button" class="btn btn-ghost" data-ano="-1" aria-label="Ano anterior" ${ano <= anos[0] ? "disabled" : ""}>‹</button>
          <b>${ano}</b><span class="text-muted">${qtd} ${qtd === 1 ? "mês" : "meses"}</span>
          <button type="button" class="btn btn-ghost" data-ano="1" aria-label="Próximo ano" ${ano >= anos[anos.length - 1] ? "disabled" : ""}>›</button>
        </div>
        <div class="mes-grid">${doAno.map((m) => `<button type="button" data-mes="${m.id}" aria-pressed="${ligados.has(m.id)}"${renova(m) ? ` data-renova title="Mês da renovação"` : ""}>${MES[m.ordem - 1]}</button>`).join("")}</div>
      </div>`;
  };
  el.addEventListener("click", async (e) => {
    const a = e.target.closest("[data-ano]");
    if (a) { ano += Number(a.dataset.ano); pintar(); return; }
    const b = e.target.closest("[data-mes]");
    if (!b) return;
    const id = Number(b.dataset.mes);
    const ativo = !ligados.has(id);
    b.disabled = true;
    try {
      await post(`/api/lancamentos/serie/${item.id}/mes/${id}`, { ativo });
      if (ativo) ligados.add(id); else ligados.delete(id);
      aoMudar();
    } catch (err) { toast(err.message, true); }
    pintar();
  });
  el.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  await carregar();
  pintar();
}

function pausadaChave(item) {
  return estadoPorChave.get((item.descricao || "").trim().toLowerCase())?.estado === "pausada";
}

// Histórico de preço da série: gráfico, os números de resumo e a lista mês a mês.
// "Cobrado" veio de fatura ou foi marcado pago; o resto é previsão.
async function historicoPreco(el, item) {
  let h;
  try { h = await get(`/api/assinaturas/historico/${item.id}`); } catch (e) { el.textContent = e.message; return; }
  if (!h.pontos.length) { el.textContent = "Sem histórico."; return; }
  const vals = h.pontos.map((p) => p.valor);
  const min = Math.min(...vals), max = Math.max(...vals), w = 300, ht = 70, pad = 8;
  const xy = h.pontos.map((p, i) => [+(pad + (h.pontos.length === 1 ? (w - 2 * pad) / 2 : i * (w - 2 * pad) / (h.pontos.length - 1))).toFixed(1),
    +(ht - pad - (max === min ? (ht - 2 * pad) / 2 : (p.valor - min) / (max - min) * (ht - 2 * pad))).toFixed(1)]);
  const pontos = xy.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="3" class="${h.pontos[i].cobrado ? "ph-cobrado" : "ph-previsto"}"/>`).join("");
  const stat = (rot, v, extra = "") => `<div><small>${rot}</small><b class="privacy-value ${extra}">${v}</b></div>`;
  const variacao = h.variacao == null ? "—" : `${h.variacao >= 0 ? "+" : ""}${(h.variacao * 100).toFixed(1).replace(".", ",")}%`;
  el.innerHTML = `
    <svg viewBox="0 0 ${w} ${ht}" class="ph-graf" aria-hidden="true">${xy.length > 1 ? `<path d="${curvaPath(xy)}"/>` : ""}${pontos}</svg>
    <div class="ph-stats">
      ${stat("Atual", fmtBRL(h.atual))}${stat("Anterior", h.anterior != null ? fmtBRL(h.anterior) : "—")}
      ${stat("Maior", fmtBRL(h.maior))}${stat("Menor", fmtBRL(h.menor))}
      ${stat("Variação", variacao, h.variacao > 0 ? "neg" : h.variacao < 0 ? "pos" : "")}
    </div>
    ${h.valor_recorrente != null ? `<p class="ph-nota">Os próximos meses usam <b class="privacy-value">${fmtBRL(h.valor_recorrente)}</b> até você revisar o preço novo.</p>` : ""}
    <details class="ph-lista"><summary>Mês a mês (${h.pontos.length})</summary>
      ${[...h.pontos].reverse().map((p) => `<div><span>${escapeHtml(p.mes)}</span><span class="ph-tag ${p.cobrado ? "ph-tag-c" : ""}">${p.cobrado ? `cobrado${p.banco ? ` · ${escapeHtml(p.banco)}` : ""}` : p.futuro ? "previsto" : "lançado"}</span><b class="privacy-value">${fmtBRL(p.valor)}</b></div>`).join("")}
    </details>`;
}
