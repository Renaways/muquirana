import { get, post, put, del, postForm } from "../api.js";
import { fmtBRL, fmtBRLHtml, fmtPct, fmtDate, escapeHtml, fmtCurto } from "../format.js";
import { icon } from "../icons.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector } from "../months.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { emptyState } from "../empty.js";
import { donut, linePoints, toPolylineStr, toAreaStr, curvaPath } from "../charts.js";
import { state } from "../state.js";
import { groupColor } from "../groups.js";
import { grupoOf, rendimentoMensalDe, valorizacaoMensalDe, valorExibidoInfo, valorizacaoInfo, computeTotals, irInfo } from "../investimentos-calc.js";
import { monthIndex } from "../months.js";
import { categoriaFieldHtml, bindCategoriaField, lerCategoria } from "../categorias.js";
import { abrirNovoLancamento } from "./addLancamento.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";

let ativos = []; // computed ativo_mensal rows for the current month
let grupoSel = null; // grupo aberto na carteira; sobrevive a salvar um ativo e a trocar de mês
// Agrupar a carteira por tipo (CDI, IPCA, FII…) ou por instituição (corretora/banco).
// Preferência do navegador, como o jeito de olhar do Inventário.
let agrupar = localStorage.getItem("investimentos.agrupar") === "instituicao" ? "instituicao" : "tipo";
const instituicaoDe = (a) => (a.instituicao || "").trim() || "Sem instituição";

export async function renderInvestimentos() {
  await ensureMonthsLoaded();
  const root = document.getElementById("view-investimentos");
  root.innerHTML = shell();
  bindAcoesHeader(root);
  await loadContent(root);
}

function shell() {
  return `
    <div class="scr-header">
      <div><div class="scr-kicker">MUQUIRANA</div><h3>Patrimônio</h3></div>
      ${acoesHeaderHtml()}
    </div>
    <div class="scr-scroll"></div>
  `;
}

async function loadContent(root) {
  const scroll = root.querySelector(".scr-scroll");
  const m = currentMonth();
  if (!m) { scroll.innerHTML = emptyState(null, "Nenhum mês cadastrado"); return; }
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  ativos = await get(`/api/ativo_mensal?month_id=${m.id}&status=Ativo`);

  const { totalInvestido, totalRendimento, totalValorizacao, segments } = computeTotals(ativos);
  const [evolucao, apuracao] = await Promise.all([
    getPatrimonioEvolucao(m),
    get(`/api/ativos/apuracao_rv?ano=${m.ano}`).catch(() => null),
  ]);
  const apuracaoMes = apuracao?.meses?.find((x) => x.month_id === m.id) || null;

  const acoes = [
    { label: "Novo ativo", icon: "plus", onClick: () => openAtivoModal(null, () => loadContent(root)) },
    { label: "Atualizar cotações", icon: "download", onClick: () => atualizarCotacoes(root, currentMonth()) },
    { label: "Atualizar final do mês", icon: "edit", onClick: () => abrirAtualizarFinalDoMes(root) },
    { label: "Importar relatório", icon: "file-text", onClick: () => openImportRelatorio(root) },
  ];
  scroll.innerHTML = `
    ${monthSelectorHtml("inv")}
    ${heroHtml(totalInvestido, totalRendimento, totalValorizacao, ativos.length)}
    <div id="ptGraf" class="pt-graf"></div>
    ${esteMesHtml(ativos, m)}
    ${acoesCardsHtml(acoes)}
    ${apuracaoCard(apuracaoMes)}
    ${ativos.length ? `<div class="secao-titulo">Carteira</div><div id="carteira"></div>` : emptyState("trending-up", "Nenhum ativo cadastrado ainda")}
    <div class="secao-titulo">Análises</div>
    ${carrosselGraficos([composicaoCard(segments), evolucaoPatrimonioCard(evolucao), rendimentoBarsCard(ativos)])}
  `;
  bindMonthSelector(scroll, "inv", () => loadContent(root));
  pintarGrafico(scroll.querySelector("#ptGraf"), m);
  bindCarrossel(scroll);
  bindAcoesCards(scroll, acoes);
  const carteira = scroll.querySelector("#carteira");
  if (carteira) {
    pintarCarteira(carteira);
    // Delegado: trocar de grupo redesenha a carteira, e o clique tem que continuar valendo.
    carteira.addEventListener("click", (e) => {
      const ag = e.target.closest("[data-agrupar]");
      if (ag) {
        agrupar = ag.dataset.agrupar;
        localStorage.setItem("investimentos.agrupar", agrupar);
        grupoSel = null;
        pintarCarteira(carteira);
        return;
      }
      // Ações direto no card, sem abrir a ficha do ativo primeiro.
      const acao = e.target.closest("[data-acao]");
      if (acao) {
        e.stopPropagation();
        const a = ativos.find((x) => x.ativo_id === Number(acao.dataset.ativo));
        const recarregar = () => loadContent(root);
        if (acao.dataset.acao === "aporte") openAporteModal(a, recarregar);
        else if (acao.dataset.acao === "vender") openVenderModal(a, recarregar);
        else if (acao.dataset.acao === "ajustar") openAjustarSaldo(a, recarregar);
        else openResgateModal(a, recarregar);
        return;
      }
      const g = e.target.closest("[data-grupo]");
      if (g) {
        grupoSel = g.dataset.grupo;
        pintarCarteira(carteira);
        // Os ativos nascem abaixo dos cards de grupo, muitas vezes fora da tela: sem
        // rolar, o toque pareceria só mudar o contorno.
        carteira.querySelector("#carteiraAtivos").scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      const el = e.target.closest("[data-id]");
      if (el) openAtivoModal(ativos.find((x) => x.ativo_id === Number(el.dataset.id)), () => loadContent(root));
    });
    carteira.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-id]") && !e.target.closest("[data-acao]")) { e.preventDefault(); e.target.click(); }
    });
  }
}

// Topo do protótipo (Patrimônio): o total grande e as três linhas que o explicam.
function heroHtml(total, renda, valorizacao, qtd) {
  const sinal = (v) => `${v >= 0 ? "+" : "−"}${fmtBRL(Math.abs(v))}`;
  const cor = (v) => (v >= 0 ? "pos" : "neg");
  return `<div class="pt-hero">
    <div class="hj-rot">Total investido · ${qtd} ${qtd === 1 ? "ativo" : "ativos"}</div>
    <div class="hj-num hj-num-xg privacy-value">${fmtBRLHtml(total)}</div>
    <div class="pt-linhas">
      <div>Renda no mês<b class="${cor(renda)} privacy-value">${sinal(renda)}</b></div>
      <div>Rendeu<b>${fmtPct(total ? renda / total : 0)}</b></div>
    </div>
  </div>`;
}

// "Este mês" separado pelo que cada classe faz: renda fixa rende juros e provisiona
// IR (tabela regressiva, pela data de cada aplicação), fundo varia a cota já líquida,
// renda variável paga provento e oscila de preço. Somar tudo num número só escondia
// isso. As contas por ativo vêm prontas do servidor (compute_ativo_mensal); aqui só soma.
function esteMesHtml(lista, m) {
  const sinal = (v) => `${v >= 0 ? "+" : "−"}${fmtBRL(Math.abs(v))}`;
  const cor = (v) => (v >= 0 ? "pos" : "neg");
  const soma = (l, f) => l.reduce((t, a) => t + (f(a) || 0), 0);
  const rf = lista.filter((a) => a.tipo === "renda_fixa");
  const fundos = lista.filter((a) => a.tipo === "fundo");
  const rv = lista.filter((a) => a.tipo === "renda_variavel");
  const blocos = [];

  if (rf.length) {
    const bruto = soma(rf, (a) => a.rend_bruto);
    const ir = soma(rf, (a) => a.imposto);
    const liquido = soma(rf, (a) => a.rend_liquido);
    const isentos = rf.filter((a) => !a.aliquota_ir).length;
    const estimada = rf.some((a) => a.aliquota_estimada);
    // Quando o IR cai: a próxima virada da tabela regressiva de cada ativo, a mais próxima primeiro.
    const degraus = rf.filter((a) => a.ir_proximo_degrau).map((a) => ({ a, ...a.ir_proximo_degrau }))
      .sort((x, y) => x.data.localeCompare(y.data)).slice(0, 4);
    blocos.push(`<div class="pt-mes-sec">
      <div class="pt-mes-l"><span><b>Renda fixa</b><small>${rf.length} ${rf.length === 1 ? "ativo" : "ativos"}${isentos ? ` · ${isentos} isento${isentos > 1 ? "s" : ""}` : ""}</small></span><b class="${cor(liquido)} privacy-value">${sinal(liquido)}</b></div>
      <div class="pt-mes-conta">
        <span>Rendeu bruto</span><b class="privacy-value">${fmtBRL(bruto)}</b>
        <span>IR provisionado${bruto > 0 ? ` (${fmtPct(ir / bruto, 1)}${estimada ? "*" : ""})` : ""}</span><b class="neg privacy-value">−${fmtBRL(ir)}</b>
        <span>Líquido</span><b class="privacy-value">${fmtBRL(liquido)}</b>
      </div>
      ${degraus.length ? `<div class="pt-ir">
        <div class="hj-rot">Quando o IR cai</div>
        ${degraus.map((d) => `<div class="pt-ir-l"><span class="pt-ir-data">${fmtDate(d.data)}</span><span class="pt-ir-nome">${escapeHtml(d.a.nome)}</span><span>${fmtPct(d.a.aliquota_ir, 1)} → <b>${fmtPct(d.aliquota, 1)}</b></span></div>`).join("")}
      </div>` : ""}
      ${estimada ? `<div class="hj-rot pt-nota">* sem a data de aplicação de algum ativo, o prazo conta do primeiro mês lançado (o IR sai igual ou maior que o devido).</div>` : ""}
    </div>`);
  }
  if (fundos.length) {
    const liq = soma(fundos, (a) => a.rendimento_liquido_mes);
    blocos.push(`<div class="pt-mes-sec"><div class="pt-mes-l"><span><b>Fundos</b><small>variação da cota, já líquida</small></span><b class="${cor(liq)} privacy-value">${sinal(liq)}</b></div></div>`);
  }
  if (rv.length) {
    const val = soma(rv, (a) => a.valorizacao_mes);
    const prov = soma(rv, (a) => a.dividendos);
    blocos.push(`<div class="pt-mes-sec">
      <div class="pt-mes-l"><span><b>Renda variável</b><small>${rv.length} ${rv.length === 1 ? "ativo" : "ativos"}</small></span></div>
      <div class="pt-mes-conta">
        <span>Valorização <small>(não realizada)</small></span><b class="${cor(val)} privacy-value">${sinal(val)}</b>
        <span>Proventos</span><b class="pos privacy-value">${sinal(prov)}</b>
      </div>
    </div>`);
  }
  if (!blocos.length) return "";
  const renda = soma(lista, rendimentoMensalDe);
  return `<div class="hj-bloco pt-mes">
    <div class="hj-bloco-h"><h4>${escapeHtml(m.nome)}</h4><span class="hj-rot">renda no mês <b class="${cor(renda)} privacy-value">${sinal(renda)}</b></span></div>
    ${blocos.join("")}
  </div>`;
}

// Menu de instituição: as que a carteira já usa primeiro, depois as mais comuns, e
// "Outra…" abre o campo de texto. Um campo livre com sugestões (datalist) no celular
// virava digitar de novo "Banco Inter" e ganhar um "Inter" de grupo separado.
const INSTITUICOES_COMUNS = ["Banco Inter", "Nubank", "XP Investimentos", "BTG Pactual", "Rico", "Clear", "NuInvest",
  "Itaú", "Bradesco", "Banco do Brasil", "Caixa", "Santander", "C6 Bank", "Mercado Pago", "PicPay", "PagBank",
  "Tesouro Direto", "Toro", "Órama", "Warren", "Sofisa Direto", "Banco Pan", "Avenue", "Genial"];

function instituicaoSelectHtml(atual) {
  const usadas = [...new Set(ativos.map((x) => (x.instituicao || "").trim()).filter(Boolean))].sort((x, y) => x.localeCompare(y, "pt-BR"));
  const comuns = INSTITUICOES_COMUNS.filter((i) => !usadas.some((u) => u.toLowerCase() === i.toLowerCase()));
  const v = (atual || "").trim();
  const conhecida = !v || usadas.includes(v) || comuns.includes(v);
  const opt = (i) => `<option value="${escapeHtml(i)}" ${i === v ? "selected" : ""}>${escapeHtml(i)}</option>`;
  return `<select class="input" id="f-inst-sel" onchange="const o=this.value==='__outra';const t=this.nextElementSibling;t.hidden=!o;if(o)t.focus()">
      <option value="" ${!v ? "selected" : ""}>Escolher…</option>
      ${usadas.length ? `<optgroup label="Na sua carteira">${usadas.map(opt).join("")}</optgroup>` : ""}
      <optgroup label="Outras">${comuns.map(opt).join("")}</optgroup>
      <option value="__outra" ${conhecida ? "" : "selected"}>Outra…</option>
    </select>
    <input class="input" id="f-inst" value="${conhecida ? "" : escapeHtml(v)}" placeholder="Nome da instituição" style="margin-top:8px" ${conhecida ? "hidden" : ""}>`;
}

function instituicaoEscolhida(el) {
  const sel = el.querySelector("#f-inst-sel").value;
  return (sel === "__outra" ? el.querySelector("#f-inst").value.trim() : sel) || null;
}

const PERIODOS = [["3", "3M"], ["6", "6M"], ["12", "12M"], ["ano", ""], ["tudo", "Tudo"]];
let periodo = localStorage.getItem("patrimonio.periodo") || "12";

// Total investido mês a mês, do /api/dashboard (a mesma soma do Início), até o mês aberto.
async function pintarGrafico(el, m) {
  if (!el) return;
  const anos = (state.years || [m.ano]).filter((a) => a <= m.ano);
  const dash = await Promise.all(anos.map((a) => get(`/api/dashboard?ano=${a}`).catch(() => ({ meses: [] }))));
  const fim = monthIndex(m);
  let serie = dash.flatMap((d, i) => d.meses.map((r) => ({ idx: anos[i] * 12 + r.ordem, ano: anos[i], v: r.total_investido || 0 })))
    .filter((p) => p.idx <= fim).sort((a, b) => a.idx - b.idx);
  const primeiro = serie.findIndex((p) => p.v > 0);
  serie = primeiro < 0 ? [] : serie.slice(primeiro);
  const desenhar = () => {
    const corte = periodo === "tudo" ? serie : periodo === "ano" ? serie.filter((p) => p.ano === m.ano) : serie.slice(-Number(periodo));
    const vals = corte.map((p) => p.v);
    let svg = `<div class="pt-vazio hj-rot">Sem histórico suficiente ainda</div>`;
    if (vals.length > 1) {
      const W = 350, H = 150, min = Math.min(...vals), span = (Math.max(...vals) - min) || 1;
      const pts = vals.map((v, i) => [(i / (vals.length - 1)) * W, 12 + (1 - (v - min) / span) * (H - 30)]);
      const d = curvaPath(pts);
      const ult = pts[pts.length - 1];
      svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="ptArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--dado-sobra, var(--color-positivo))" stop-opacity=".18"/><stop offset="1" stop-color="var(--dado-sobra, var(--color-positivo))" stop-opacity="0"/></linearGradient></defs>
        <path d="M0 40H${W}M0 85H${W}M0 130H${W}" stroke="var(--fio-forte, rgba(255,255,255,.12))" stroke-dasharray="2 4" vector-effect="non-scaling-stroke"/>
        <path d="${d} L${W} ${H} L0 ${H} Z" fill="url(#ptArea)"/>
        <path d="${d}" fill="none" stroke="var(--dado-sobra, var(--color-positivo))" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        <circle cx="${Math.min(ult[0], W - 4)}" cy="${ult[1]}" r="4" fill="var(--dado-sobra, var(--color-positivo))" stroke="var(--color-bg)" stroke-width="2"/>
      </svg>`;
    }
    el.innerHTML = `${svg}<div class="pt-periodos" role="group" aria-label="Período">
      ${PERIODOS.map(([k, r]) => `<button type="button" data-p="${k}" aria-pressed="${k === periodo}">${r || m.ano}</button>`).join("")}</div>`;
  };
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-p]");
    if (!b) return;
    periodo = b.dataset.p;
    localStorage.setItem("patrimonio.periodo", periodo);
    desenhar();
  });
  desenhar();
}

// Um grupo aberto por vez, o maior por padrão: a carteira tem dezenas de ativos, e os
// cards de grupo já mostram a composição inteira sem abrir nenhum.
function pintarCarteira(el) {
  const grupos = new Map();
  for (const a of ativos) {
    const g = agrupar === "instituicao" ? instituicaoDe(a) : subgrupoOf(a);
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(a);
  }
  const ordenados = [...grupos.entries()]
    .map(([nome, items]) => ({ nome, items, total: items.reduce((s, a) => s + (valorExibidoInfo(a).valor || 0), 0) }))
    .sort((a, b) => b.total - a.total);
  const geral = ordenados.reduce((s, g) => s + g.total, 0) || 1;
  const sel = ordenados.find((g) => g.nome === grupoSel) || ordenados[0];
  // Instituição não tem cor própria: um ciclo da paleta de dado, só pra separar as faixas.
  const CICLO = ["var(--dado-cartao)", "var(--color-atencao)", "var(--color-accent-3)", "var(--dado-assinaturas)", "var(--dado-contas)", "var(--txt-3)"];
  const corDe = (g, i) => agrupar === "instituicao" ? CICLO[i % CICLO.length] : groupColor(grupoOf(g.items[0]));
  el.innerHTML = `<div class="hj-bloco pt-onde">
    <div class="hj-bloco-h"><h4>Onde está</h4>
      <button type="button" class="pt-troca" data-agrupar="${agrupar === "tipo" ? "instituicao" : "tipo"}">${agrupar === "tipo" ? "Por instituição" : "Por tipo"}</button></div>
    <div class="pt-aloc" aria-hidden="true">${ordenados.map((g, i) => `<i style="flex:${g.total} 0 0;background:${corDe(g, i)}"></i>`).join("")}</div>
    ${ordenados.map((g, i) => {
      // Mesma conta do "Renda no mês" do topo, só que do grupo.
      const renda = g.items.reduce((s, a) => s + (rendimentoMensalDe(a) || 0), 0);
      const taxa = g.total ? renda / g.total : 0;
      return `<button class="pt-classe" type="button" data-grupo="${escapeHtml(g.nome)}" aria-pressed="${g === sel}">
        <i style="background:${corDe(g, i)}"></i><b>${escapeHtml(g.nome)}</b><span class="v privacy-value">${fmtBRL(g.total)}</span>
        <span class="s">${g.items.length} ${g.items.length === 1 ? "ativo" : "ativos"} · ${fmtPct(g.total / geral, 1)}</span>
        <span class="r ${taxa >= 0 ? "pos" : "neg"}">${taxa > 0 ? "+" : ""}${fmtPct(taxa)}</span>
      </button>`;
    }).join("")}
  </div>
    <div class="at-titulo" id="carteiraAtivos">${escapeHtml(sel.nome)}<span class="privacy-value">${fmtBRL(sel.total)}</span></div>
    <div class="at-grid">${sel.items.map(ativoCard).join("")}</div>`;
}

function composicaoCard(segs) {
  if (!segs.length) return "";
  // gap de 3: sem folga, dois grupos de cor próxima encostam e leem como fatia
  // única. A legenda traz o valor inteiro, não só o percentual: "34%" sozinho não
  // responde "quanto", e não trunca porque tem a largura do card.
  const total = segs.reduce((acc, x) => acc + x.valor, 0);
  const donutSegs = donut(segs, 46, 60, 60, 4);
  return `<div class="card elev-sm" style="margin-bottom:16px">
    <div class="card-kicker">Composição da carteira</div>
    <div class="rosca">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        ${donutSegs.map((s) => `<circle cx="60" cy="60" r="46" fill="none" stroke="${s.color}" stroke-width="20" stroke-dasharray="${s.dasharray}" stroke-dashoffset="${s.dashoffset}" transform="rotate(-90 60 60)"></circle>`).join("")}
      </svg>
      <div class="rosca-c"><span class="fig privacy-value">${fmtBRLHtml(total)}</span>${segs.length} ${segs.length === 1 ? "grupo" : "grupos"}</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:9px">
      ${segs.map((s) => `<div style="display:flex;align-items:center;gap:8px;font-size:13px">
        <span style="width:9px;height:9px;flex:none;border-radius:50%;background:${s.color}"></span>
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(s.name)}</span>
        <span class="privacy-value" style="font-weight:600;font-variant-numeric:tabular-nums">${fmtBRL(s.valor)}</span>
        <span style="min-width:46px;text-align:right;color:var(--color-neutral-400);font-variant-numeric:tabular-nums">${fmtPct(s.pct / 100, 1)}</span>
      </div>`).join("")}
    </div>
  </div>`;
}

// Os três gráficos lado a lado, um por vez, deslizando na horizontal. Empilhados
// eles ocupavam três telas de rolagem antes de chegar na lista de ativos, que é
// o conteúdo principal. O scroll-snap do CSS faz o encaixe; o JS só acende o
// ponto correspondente (ver bindCarrossel).
function carrosselGraficos(cards) {
  const slides = cards.filter(Boolean);
  if (slides.length <= 1) return slides.join("");
  return `<div class="carrossel" id="carrosselGraficos">
      ${slides.map((html) => `<div class="carrossel-slide">${html}</div>`).join("")}
    </div>
    <div class="carrossel-pontos" id="carrosselPontos">
      ${slides.map((_, i) => `<span class="ponto${i === 0 ? " ativo" : ""}"></span>`).join("")}
    </div>`;
}

function bindCarrossel(raiz) {
  const car = raiz.querySelector("#carrosselGraficos");
  if (!car) return;
  const pontos = raiz.querySelectorAll("#carrosselPontos .ponto");
  car.addEventListener("scroll", () => {
    const i = Math.round(car.scrollLeft / car.clientWidth);
    pontos.forEach((p, k) => p.classList.toggle("ativo", k === i));
  }, { passive: true });
}

// Last 12 months' total_investido (fallback-aware, via computeTotals) — a
// separate teal line chart from Dashboard's orange saldo chart, on purpose:
// orange = cash flow, teal = investments/patrimony (see groups.js).
async function getPatrimonioEvolucao(m) {
  const todos = await get("/api/months");
  const idxAtual = monthIndex(m);
  const meses = todos
    .map((mm) => ({ ...mm, idx: monthIndex(mm) }))
    .filter((mm) => mm.idx <= idxAtual)
    .sort((a, b) => a.idx - b.idx)
    .slice(-12);
  const listas = await Promise.all(meses.map((mm) => get(`/api/ativo_mensal?month_id=${mm.id}&status=Ativo`)));
  return meses.map((mm, i) => ({ mes: mm.nome, ano: mm.ano, totalInvestido: computeTotals(listas[i]).totalInvestido }));
}

function evolucaoPatrimonioCard(pontos) {
  if (pontos.length < 2) {
    return `<div class="card elev-sm" style="margin-bottom:16px"><div class="card-kicker">Evolução do patrimônio investido</div>${emptyState("trending-up", "Sem histórico suficiente ainda")}</div>`;
  }
  const values = pontos.map((p) => p.totalInvestido);
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 1);
  const pts = linePoints(values, min, max, 300, 118, 8);
  const area = toAreaStr(pts, 300, 8, 118);
  const line = toPolylineStr(pts);
  const last = pts[pts.length - 1];
  const first = pontos[0], lastP = pontos[pontos.length - 1];
  return `<div class="card elev-sm" style="margin-bottom:16px">
    <div class="card-kicker">Evolução do patrimônio investido</div>
    <svg viewBox="0 0 300 118" width="100%" height="128" style="overflow:visible;margin-top:6px">
      <defs><linearGradient id="patrimonioFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--color-accent-2-400)" stop-opacity="0.35"></stop>
        <stop offset="100%" stop-color="var(--color-accent-2-400)" stop-opacity="0"></stop>
      </linearGradient></defs>
      <line x1="8" y1="30" x2="292" y2="30" stroke="var(--color-divider)" stroke-width="1" stroke-dasharray="2 3"></line>
      <line x1="8" y1="66" x2="292" y2="66" stroke="var(--color-divider)" stroke-width="1" stroke-dasharray="2 3"></line>
      <line x1="8" y1="102" x2="292" y2="102" stroke="var(--color-divider)" stroke-width="1"></line>
      <polygon points="${area}" fill="url(#patrimonioFill)"></polygon>
      <polyline pathLength="1" points="${line}" fill="none" stroke="var(--color-accent-2-400)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
      ${pts.slice(0, -1).map((p) => `<circle cx="${p.x}" cy="${p.y}" r="2.5" fill="var(--color-accent-2-400)"></circle>`).join("")}
      <circle cx="${last.x}" cy="${last.y}" r="4.5" fill="var(--color-accent-2-400)" stroke="var(--color-neutral-900)" stroke-width="2"></circle>
    </svg>
    <div class="privacy-value" style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--color-neutral-600);margin-top:2px">
      <span class="privacy-value">${first.mes.slice(0, 3)}/${String(first.ano).slice(2)} · ${fmtBRL(first.totalInvestido)}</span>
      <span class="privacy-value">${lastP.mes.slice(0, 3)}/${String(lastP.ano).slice(2)} · ${fmtBRL(lastP.totalInvestido)}</span>
    </div>
  </div>`;
}

// Apuração do IR de renda variável do mês — só aparece em mês com venda. É o
// preenchimento do DARF 6015: por cesta (ações/ETF/BDR a 15%, FII a 20%) o resultado
// das vendas, o prejuízo acumulado que abateu, a base e o IR; embaixo, o DARF do mês
// (ou "abaixo de R$ 10, acumula") e o vencimento. Vem pronto de /api/ativos/apuracao_rv.
function apuracaoCard(ap) {
  if (!ap) return "";
  const pct = (v) => `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 0 })}%`;
  const nomes = { comum: "Ações / ETF / BDR", fii: "FII" };
  const cestas = Object.entries(ap.cestas).map(([k, c]) => {
    const linhas = [];
    linhas.push(`vendas ${fmtBRL(c.vendas)}${c.isento_acoes && c.lucro_isento ? ` · lucro isento ${fmtBRL(c.lucro_isento)} (ações até R$ 20 mil no mês)` : ""}`);
    linhas.push(`resultado ${c.resultado >= 0 ? "+" : "−"}${fmtBRL(Math.abs(c.resultado))}${c.compensado ? ` − prejuízo anterior ${fmtBRL(c.compensado)}` : ""}${c.base ? ` = base ${fmtBRL(c.base)}` : ""}`);
    if (c.prejuizo_a_compensar) linhas.push(`prejuízo a compensar: ${fmtBRL(c.prejuizo_a_compensar)}`);
    return `<div style="padding:6px 0;border-top:1px solid var(--color-divider)">
      <div style="display:flex;justify-content:space-between;gap:8px">
        <span style="font-size:12.5px;font-weight:600">${nomes[k] || k}</span>
        <span class="privacy-value" style="font-size:12.5px;font-weight:700;color:${c.ir ? "var(--color-negativo)" : "var(--color-neutral-600)"}">IR ${fmtBRL(c.ir)} <span style="font-weight:400;color:var(--color-neutral-500)">(${pct(c.aliquota)})</span></span>
      </div>
      <div class="privacy-value" style="font-size:10.5px;color:var(--color-neutral-600)">${linhas.join("<br>")}</div>
    </div>`;
  }).join("");
  const darf = ap.darf
    ? `DARF <span class="privacy-value"><b>${fmtBRL(ap.darf)}</b></span>${ap.darf_acumulado_de_antes ? ` (inclui <span class="privacy-value">${fmtBRL(ap.darf_acumulado_de_antes)}</span> de meses anteriores)` : ""}${ap.irrf_abatido ? ` · já descontado <span class="privacy-value">${fmtBRL(ap.irrf_abatido)}</span> de IRRF retido` : ""} · vence em ${fmtDate(ap.vencimento)}`
    : (ap.darf_adiado ? `IR de <span class="privacy-value">${fmtBRL(ap.darf_adiado)}</span> abaixo de R$ 10 — acumula pro próximo mês com venda, sem DARF agora` : "Nada a recolher neste mês");
  return `<div class="card elev-sm apuracao" style="margin-bottom:16px">
    <div class="card-kicker">Apuração de IR — renda variável (${escapeHtml(ap.mes)})</div>
    ${cestas}
    <div style="font-size:11.5px;margin-top:8px;padding-top:8px;border-top:1px solid var(--color-divider)">${darf}</div>
  </div>`;
}

function rendimentoBarsCard(list) {
  const withRend = list.map((a) => ({ nome: a.nome, valor: rendimentoMensalDe(a) })).filter((a) => a.valor);
  if (!withRend.length) return "";
  const top = withRend.sort((a, b) => b.valor - a.valor).slice(0, 4);
  const max = Math.max(...top.map((a) => Math.abs(a.valor)), 1);
  // A área de plotagem (116px) é o que tem altura fixa, não a coluna inteira: é
  // ela que faz as quatro barras dividirem a mesma linha de base. 116 = barra mais
  // alta (90+6) + o valor escrito em cima (~13px) + o gap de 6px entre os dois.
  // O nome do ativo fica FORA dela, embaixo. Antes o nome ficava dentro de um
  // container de 110px junto com a barra — que já era menor que o conteúdo mesmo
  // com nome de uma linha —, então nome longo ("LCA IPCA 360 DIAS 1 (01-02-27) +")
  // quebrava em três linhas e vazava pra fora do card. Daí também o limite de duas
  // linhas: com 4 colunas em tela de celular, cada nome tem ~70px de largura, e
  // sem teto qualquer ativo de nome comprido volta a empurrar o card. O nome
  // completo continua acessível no title.
  // O kicker vive DENTRO do card, como nos outros dois gráficos. Fora dele, este
  // slide somava kicker + card e estourava a altura do trilho do carrossel, que é
  // definida pelo slide mais alto.
  return `<div class="card elev-sm" style="margin-bottom:16px">
    <div class="card-kicker">Rendimento por ativo no mês</div>
    <div style="display:flex;align-items:flex-end;gap:14px;margin-top:4px">
      ${top.map((a) => {
        const h = Math.round((Math.abs(a.valor) / max) * 90) + 6;
        return `<div style="flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:6px">
          <div style="width:100%;height:116px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px">
            <span class="privacy-value" style="font-size:10.5px;font-weight:700">${fmtBRL(a.valor)}</span>
            <div style="width:100%;background:${a.valor >= 0 ? "var(--color-positivo-forte)" : "var(--color-negativo)"};height:${h}px"></div>
          </div>
          <span title="${escapeHtml(a.nome)}" style="font-size:9.5px;line-height:1.25;color:var(--color-neutral-600);text-align:center;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden">${escapeHtml(a.nome)}</span>
        </div>`;
      }).join("")}
    </div>
  </div>`;
}

// Gross-up de LCI/LCA: "≈ 108,1% CDI em CDB" — a taxa que um CDB precisaria pagar
// pra render o mesmo líquido, já com a alíquota do prazo do papel. Vem pronto do
// backend (cdb_equivalente, na mesma unidade do percentual) pra tela não refazer a
// tabela regressiva. Só aparece em isento: num CDB a comparação é com ele mesmo.
function grossUpDe(a) {
  if (a.tipo !== "renda_fixa" || a.cdb_equivalente == null) return "";
  const idx = (a.indexador || "").toUpperCase();
  // Uma casa decimal: é uma comparação, não a taxa contratada — "121,25%" só
  // sugere uma precisão que a alíquota do prazo não tem.
  const pct = (a.cdb_equivalente * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  if (idx === "CDI") return `≈ ${pct}% CDI em CDB`;
  if (idx === "IPCA") return `≈ IPCA+${pct}% em CDB`;
  return `≈ ${pct}% a.a. em CDB`;
}

// Dividend yield dos últimos 12 meses (proventos ÷ posição atual), só renda variável
// que já pagou algo — ETF sem provento não ganha um "DY 0%" que não diz nada.
function dyDe(a) {
  if (a.tipo !== "renda_variavel" || !a.dy_12m) return "";
  return `DY 12m ${fmtPct(a.dy_12m)}`;
}

function tagDe(a) {
  if (a.tipo === "renda_fixa") {
    const idx = (a.indexador || "").toUpperCase();
    // pctParaCampo em vez de arredondar pra inteiro: um CDB a 102,5% do CDI aparecia
    // como "103% CDI" na lista mas 102,5 no formulário de edição, que é o mesmo dado.
    if (idx === "CDI") return `${pctParaCampo(a.percentual || 0)}% CDI`;
    if (idx === "IPCA") return `IPCA+${pctParaCampo(a.percentual || 0)}%`;
    return a.categoria || "Renda fixa";
  }
  if (a.tipo === "fundo") return a.categoria || "Fundo";
  return a.tipo_rv || "Ações";
}

// Renda variável quebrada por tipo (Ação, FII, BDR, ETF) em vez de um bloco único —
// misturar ação e FII num "Renda Variável" só escondia a composição real da carteira.
// Os demais tipos seguem o agrupamento de sempre (grupoOf: CDI/IPCA/Tesouro/Fundos/Outros),
// que é o mesmo usado pelo donut e pelo dashboard.
function subgrupoOf(a) {
  if (a.tipo === "renda_variavel") return a.tipo_rv || "Renda Variável";
  return grupoOf(a);
}

// `ativos.percentual` é guardado como FRAÇÃO (1.10 = 110% do CDI, 0.067 = IPCA+6,7%)
// porque é assim que compute_ativo_mensal usa a taxa direto na conta, no backend.
// Os formulários, porém, falam em porcentagem — que é como a taxa aparece no
// contrato e na própria tela ("110% CDI", "IPCA+6,7%"). A conversão fica só nesta
// fronteira: o banco continua com fração, o usuário digita e lê porcentagem.
// O arredondamento evita o lixo de ponto flutuante de 1.10 * 100 = 110.00000000000001.
function pctParaCampo(fracao) {
  if (fracao === null || fracao === undefined || fracao === "") return "";
  return Math.round(fracao * 100 * 10000) / 10000;
}

function campoParaPct(valor) {
  const n = parseFloat(valor);
  return Number.isFinite(n) ? n / 100 : 0;
}

// Mês sem fechamento informado: o valor mostrado é o saldo de abertura, mais o que
// entrou/saiu por Aporte/Resgate dentro do mês. Dizer só "início do mês" depois de um
// aporte fazia o número não bater com nenhuma das duas coisas que a pessoa conhece —
// nem o saldo de agosto, nem o que ela acabou de investir.
function etiquetaAberto(a) {
  if (a.aportes_mes && a.saques_mes) return "início do mês ± movimentos";
  if (a.aportes_mes) return "início do mês + aporte";
  if (a.saques_mes) return "início do mês − saque";
  return "início do mês";
}

// "bruto R$ 393,15 · IR 20% R$ 78,63" — a linha que explica o líquido em destaque.
// O asterisco na alíquota é o "estimada" de irInfo(): sem data de aplicação
// cadastrada o prazo é um piso, e o jeito de tirar o asterisco é preencher a data.
function linhaIr(a) {
  const ir = irInfo(a);
  const partes = [];
  if (ir) {
    const pct = `${(ir.aliquota * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%${ir.estimada ? "*" : ""}`;
    partes.push(`bruto ${fmtBRL(ir.bruto)} · IR ${pct} ${fmtBRL(ir.imposto)}`);
  }
  // "rendeu 100,9% do CDI": só em mês medido e indexado ao CDI (pct_cdi_mes vem
  // null nos outros) — é a conferência de que o contratado foi entregue.
  if (a.pct_cdi_mes != null) partes.push(`${(a.pct_cdi_mes * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% do CDI`);
  if (!partes.length) return "";
  return `<div class="privacy-value" style="font-size:10px;color:var(--color-neutral-500)">${partes.join(" · ")}</div>`;
}

function ativoCard(a) {
  const cor = groupColor(grupoOf(a));
  const corDe = (v) => (v >= 0 ? "var(--color-positivo)" : "var(--color-negativo)");
  const sinal = (v) => (v >= 0 ? "+" : "");
  const rend = rendimentoMensalDe(a);
  const vc = valorizacaoInfo(a);
  // Renda variável mostra duas valorizações: a acumulada desde a compra (vc, com
  // percentual) e a DO MÊS (valMes), que é a parcela deste ativo na "Valorização" do
  // topo — sem ela o total não fecha com nada da lista.
  const valMes = valorizacaoMensalDe(a);
  const vencimento = a.data_vencimento ? `vence ${fmtDate(a.data_vencimento)}` : "";
  const { valor, fallback } = valorExibidoInfo(a);
  const nota = [agrupar === "tipo" && a.instituicao, grossUpDe(a), dyDe(a)].filter(Boolean).join(" · ");
  const linha = (rot, html, c) => `<div class="at-linha"><span>${rot}</span><b class="privacy-value" style="font-size:13px;color:${c}">${html}</b></div>`;
  const linhas = [
    vc ? linha("Desde a compra", `${sinal(vc.lp)}${fmtBRL(vc.lp)} (${sinal(vc.rentab)}${fmtPct(vc.rentab)})`, corDe(vc.lp)) : "",
    valMes ? linha("Valorização no mês", `${valMes >= 0 ? "▲" : "▼"} ${fmtBRL(Math.abs(valMes))}`, corDe(valMes)) : "",
    rend ? linha(a.tipo === "renda_variavel" ? "Proventos no mês" : a.rend_aproximado ? "Rendeu (aprox., líquido)" : "Rendeu (líquido)", `${sinal(rend)}${fmtBRL(rend)}`, corDe(rend)) : "",
  ].join("");
  return `<div class="card elev-sm at-card" data-id="${a.ativo_id}" role="button" tabindex="0">
    <div class="at-topo"><span class="grp-nome"><i style="background:${cor}"></i>${escapeHtml(tagDe(a))}</span><span class="tile-nota">${escapeHtml(vencimento)}</span></div>
    <div class="at-nome">${escapeHtml(a.nome)}</div>
    <div class="fig at-val privacy-value">${fmtBRLHtml(valor)}</div>
    ${fallback ? `<div class="tile-nota">${etiquetaAberto(a)}</div>` : ""}
    ${nota ? `<div class="tile-nota">${escapeHtml(nota)}</div>` : ""}
    ${linhas || linhaIr(a) ? `<div class="at-pe">${linhas}${linhaIr(a)}</div>` : ""}
    <div class="at-acoes">
      <button type="button" class="btn btn-secondary" data-acao="aporte" data-ativo="${a.ativo_id}">${icon("plus", { size: 14 })}Aporte</button>
      ${a.tipo === "renda_variavel"
        ? `<button type="button" class="btn btn-secondary" data-acao="vender" data-ativo="${a.ativo_id}">${icon("arrow-down-circle", { size: 14 })}Vender</button>`
        : `<button type="button" class="btn btn-secondary" data-acao="resgate" data-ativo="${a.ativo_id}">${icon("arrow-down-circle", { size: 14 })}Resgate</button>
           <button type="button" class="btn btn-secondary" data-acao="ajustar" data-ativo="${a.ativo_id}" aria-label="Ajustar saldo de ${escapeHtml(a.nome)}">${icon("edit", { size: 14 })}Saldo</button>`}
    </div>
  </div>`;
}

async function atualizarCotacoes(root, m) {
  toast("Buscando cotações…");
  try {
    const r = await post("/api/ativos/atualizar_cotacoes", { month_id: m.id });
    const ok = r.resultados.filter((x) => x.ok).length;
    const fail = r.resultados.length - ok;
    toast(`Cotações atualizadas: ${ok} ok${fail ? `, ${fail} com erro` : ""}`);
    await loadContent(root);
  } catch (e) { toast(e.message, true); }
}

// Abre, um de cada vez, o modal de editar investimento de todo ativo de renda fixa/fundo
// cujo valor do mês corrente ainda é "estimado" (rolado do mês anterior, sem confirmação —
// mesmo bit que a lista usa pra mostrar a etiqueta "início do mês", ver valorExibidoInfo).
// Renda variável fica de fora: ela não tem um campo de "valor final do mês" pra preencher,
// o saldo dela é qtd×cotação.
//
// Não há callback de "cancelou" no openModal — só de salvou. Em vez de mudar a assinatura
// só por causa deste fluxo, observa a remoção do próprio backdrop do DOM: dispara com
// "Salvar" OU "Cancelar" OU ✕/Esc/clique fora, então cancelar um ativo só pula pro próximo
// em vez de travar o resto da fila.
async function abrirAtualizarFinalDoMes(root) {
  const m = currentMonth();
  if (!m) { toast("Nenhum mês selecionado", true); return; }
  let lista;
  try {
    lista = await get(`/api/ativo_mensal?month_id=${m.id}&status=Ativo`);
  } catch (e) { toast(e.message, true); return; }
  const pendentes = lista.filter((a) => a.tipo !== "renda_variavel" && a.valor_estimado);
  if (!pendentes.length) { toast("Nenhum ativo com o final do mês pendente"); return; }

  let i = 0;
  toast(`${pendentes.length} ativo${pendentes.length > 1 ? "s" : ""} pendente${pendentes.length > 1 ? "s" : ""} — abrindo um de cada vez`);
  const abrirProximo = () => {
    if (i >= pendentes.length) { loadContent(root); return; }
    const ativo = pendentes[i++];
    const { el } = openAtivoModal(ativo, () => {});
    const obs = new MutationObserver(() => {
      if (!document.body.contains(el)) { obs.disconnect(); abrirProximo(); }
    });
    obs.observe(document.body, { childList: true });
  };
  abrirProximo();
}

function openImportRelatorio(root) {
  openModal({
    title: "Importar relatório consolidado (PDF)",
    bodyHtml: `
      <div class="field" style="margin-bottom:10px"><label>Arquivo PDF</label><input class="input" id="f-file" type="file" accept="application/pdf"></div>
      <div class="field"><label>Senha do PDF</label><input class="input" id="f-senha" type="password"></div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Analisar</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const file = el.querySelector("#f-file").files[0];
        const senha = el.querySelector("#f-senha").value;
        if (!file) { toast("Selecione um arquivo", true); return; }
        if (!senha) { toast("Informe a senha do PDF", true); return; }
        const fd = new FormData();
        fd.append("file", file);
        fd.append("senha", senha);
        try {
          const plano = await postForm("/api/import/relatorio_pdf/preview", fd);
          close();
          openPlanoImportModal(root, file, senha, plano);
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Prévia do que o relatório vai gravar (ver /api/import/relatorio_pdf/preview) — deixa
// desmarcar posições/dividendos antes de aplicar. Existe porque a corretora às vezes
// consolida vários aportes numa linha só (ex: "LCA IPCA 360 DIAS" somando depósitos
// com taxas diferentes) que você já rastreia em ativos separados — sem isso o import
// criaria um ativo novo duplicado pra essa linha.
function openPlanoImportModal(root, file, senha, plano) {
  const posRow = (p) => `
    <label class="row" style="gap:8px;cursor:pointer">
      <input type="checkbox" data-pos-key="${escapeHtml(p.key)}" checked>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px">${escapeHtml(p.nome)}</div>
        <div style="font-size:11px;color:var(--color-neutral-500)">${p.sera_criado ? "cria ativo novo" : "atualiza ativo existente"}</div>
      </div>
      <div class="privacy-value" style="font-size:13px;font-weight:600">${fmtBRL(p.saldo_bruto)}</div>
    </label>`;
  const divRow = (d) => `
    <label class="row" style="gap:8px;cursor:pointer">
      <input type="checkbox" data-div-key="${escapeHtml(d.key)}" checked>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px">${escapeHtml(d.ticker)}</div>
        ${!d.ativo_id ? `<div style="font-size:11px;color:var(--color-neutral-500)">sem ativo correspondente</div>` : ""}
      </div>
      <div class="privacy-value" style="font-size:13px;font-weight:600">${fmtBRL(d.valor)}</div>
    </label>`;
  openModal({
    title: `Importar ${String(plano.mes).padStart(2, "0")}/${plano.ano}`,
    width: "480px",
    bodyHtml: `
      <p class="text-muted" style="font-size:12.5px;margin:0 0 12px">Desmarque o que não quer gravar. Nada foi salvo ainda.</p>
      ${plano.posicoes.length ? `<div style="font-size:11px;text-transform:uppercase;font-weight:700;color:var(--color-neutral-500);margin-bottom:6px">Posições (${plano.posicoes.length})</div>${plano.posicoes.map(posRow).join("")}` : ""}
      ${plano.dividendos.length ? `<div style="font-size:11px;text-transform:uppercase;font-weight:700;color:var(--color-neutral-500);margin:14px 0 6px">Dividendos (${plano.dividendos.length})</div>${plano.dividendos.map(divRow).join("")}` : ""}
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-confirmar-import">Confirmar importação</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-confirmar-import").addEventListener("click", async () => {
        const aceitosPosicoes = [...el.querySelectorAll("[data-pos-key]:checked")].map((c) => c.dataset.posKey);
        const aceitosDividendos = [...el.querySelectorAll("[data-div-key]:checked")].map((c) => c.dataset.divKey);
        const fd = new FormData();
        fd.append("file", file);
        fd.append("senha", senha);
        fd.append("aceitos_posicoes", JSON.stringify(aceitosPosicoes));
        fd.append("aceitos_dividendos", JSON.stringify(aceitosDividendos));
        try {
          const r = await postForm("/api/import/relatorio_pdf", fd);
          close();
          toast(`Posições atualizadas: ${r.posicoes_atualizadas ?? "ok"}`);
          if (r.ativos_para_revisar?.length) openRevisaoAtivosModal(r.ativos_para_revisar, () => loadContent(root));
          else await loadContent(root);
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// O relatório consolidado só traz o saldo de cada posição — a taxa contratada
// (ex: "110% do CDI", "IPCA+6%") não aparece em lugar nenhum do PDF, então todo
// ativo de renda fixa criado automaticamente pelo import entra com percentual=0
// (rendimento zerado até alguém preencher). Em vez de deixar isso só marcado
// como "revisão pendente" no cadastro pra alguém notar depois, pede aqui, na
// hora, pros ativos que acabaram de ser criados nessa importação.
function openRevisaoAtivosModal(ativosParaRevisar, onDone) {
  const linhaHtml = (a, i) => `
    <div class="field" style="margin-bottom:14px;padding-bottom:14px;${i > 0 ? "border-top:1px solid var(--color-neutral-800);padding-top:14px" : ""}">
      <label style="font-weight:600">${escapeHtml(a.nome)}</label>
      <div style="display:flex;gap:8px;margin-top:6px">
        <input class="input" style="flex:1" data-rev-cat value="${escapeHtml(a.categoria || "")}" placeholder="Categoria (ex: CDB, LCI)">
        <select class="input" style="flex:1" data-rev-idx>
          <option value="CDI" ${a.indexador === "CDI" ? "selected" : ""}>CDI</option>
          <option value="IPCA" ${a.indexador === "IPCA" ? "selected" : ""}>IPCA</option>
          <option value="PRE" ${!a.indexador || a.indexador === "PRE" ? "selected" : ""}>Prefixado</option>
        </select>
        <input class="input" style="flex:1" type="number" step="0.1" data-rev-pct placeholder="ex: 110 = 110% CDI">
      </div>
    </div>`;
  openModal({
    title: `Revisar ${ativosParaRevisar.length} ativo${ativosParaRevisar.length > 1 ? "s" : ""} novo${ativosParaRevisar.length > 1 ? "s" : ""}`,
    width: "560px",
    bodyHtml: `
      <p class="text-muted" style="font-size:12.5px;margin:0 0 14px">
        O relatório não traz a taxa contratada — preencha o indexador e o percentual de cada ativo pra o rendimento ser calculado certo (retroativo, em todos os meses).
      </p>
      ${ativosParaRevisar.map(linhaHtml).join("")}
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close id="btn-pular">Pular</button><button class="btn btn-primary" id="btn-salvar-revisao">Salvar</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-pular").addEventListener("click", () => onDone?.());
      el.querySelector("#btn-salvar-revisao").addEventListener("click", async () => {
        const linhas = el.querySelectorAll("[data-rev-idx]");
        try {
          await Promise.all(ativosParaRevisar.map((a, i) => {
            const bloco = linhas[i].closest(".field");
            const categoria = bloco.querySelector("[data-rev-cat]").value.trim();
            const indexador = bloco.querySelector("[data-rev-idx]").value;
            const percentual = campoParaPct(bloco.querySelector("[data-rev-pct]").value);
            return put(`/api/ativos/${a.id}`, { categoria, indexador, percentual });
          }));
          toast("Ativos atualizados");
          close();
          onDone?.();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Rendimento do mês de um ativo de renda fixa dentro do modal: o líquido em
// destaque e, quando há IR, o bruto e a alíquota provisionada ao lado. É a mesma
// conta da lista (rend_liquido/rend_bruto/imposto de compute_ativo_mensal), só que
// aqui cabe a frase inteira — inclusive o aviso de que a alíquota é estimada, que
// na lista vira só um asterisco.
function rendimentoMesHtml(a) {
  if (a.tipo !== "renda_fixa" || a.rend_liquido == null) return "";
  const liq = a.rend_liquido;
  const ir = irInfo(a);
  const cor = liq >= 0 ? "var(--color-positivo)" : "var(--color-negativo)";
  const detalhe = ir
    ? ` <span style="color:var(--color-neutral-500)">(bruto ${fmtBRL(ir.bruto)} − IR ${(ir.aliquota * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% ${fmtBRL(ir.imposto)})</span>`
    : "";
  const aviso = ir && ir.estimada
    ? `<div class="text-muted" style="font-size:11px;margin-top:2px">Alíquota estimada: sem data de aplicação, o prazo conta do primeiro mês com posição. Preencha a data em "Aplicado em" pra usar a alíquota certa.</div>`
    : "";
  return `<div style="font-size:12px;margin:0 0 10px">Rendimento ${a.rend_aproximado ? "projetado" : "do mês"}: <span class="privacy-value" style="font-weight:700;color:${cor}">${liq >= 0 ? "+" : ""}${fmtBRL(liq)} líquido</span><span class="privacy-value">${detalhe}</span>${aviso}</div>`;
}

// Shared with views/addLancamento.js (Investimento type) — creating and
// editing an ativo go through the same modal.
export function openAtivoModal(existing, onSaved) {
  const a = existing || {};
  const tipo = a.tipo || "renda_fixa";
  const vc = valorizacaoInfo(a);
  // Num mês em que nada foi lançado ainda, o backend ROLA o saldo do mês anterior
  // pra `valor` (compute_ativo_mensal) — é o que segura a carteira de pé até o mês
  // ser fechado. Mas esse número é o saldo de ABERTURA, não um valor final digitado:
  // enquanto ele caía dentro do campo "Valor no final do mês", abrir o ativo em
  // setembro e salvar sem tocar em nada carimbava o fechamento de agosto como
  // fechamento de setembro — e o app passa a tratá-lo como medido, então o
  // rendimento do mês vira R$ 0,00 e a etiqueta "início do mês" some da lista. Pior
  // ainda no fluxo "Atualizar final do mês", que existe justamente pra abrir esses
  // ativos um a um. O campo do final entra vazio; o valor rolado aparece como
  // placeholder no campo de INÍCIO, que é onde ele quer dizer alguma coisa.
  // `valor_estimado` é o bit do backend pra "nenhum fechamento informado neste mês":
  // vale tanto pro mês intocado (saldo rolado) quanto pro mês em que só houve
  // Aporte/Resgate — nos dois o número existe, mas não foi você quem digitou.
  const naoLancado = !!existing && !!existing.valor_estimado;
  const phInicio = a.valor_inicio_manual == null && a.valor_inicio ? fmtBRL(a.valor_inicio) : "";
  return openModal({
    title: existing ? "Editar investimento" : "Novo investimento",
    width: "480px",
    bodyHtml: `
      ${existing ? `<div id="hist-chart-wrap" style="margin-bottom:14px"></div>` : ""}
      <div class="field" style="margin-bottom:10px"><label>Tipo</label>
        <select class="input" id="f-tipo">
          <option value="renda_fixa" ${tipo === "renda_fixa" ? "selected" : ""}>Renda fixa</option>
          <option value="fundo" ${tipo === "fundo" ? "selected" : ""}>Fundo</option>
          <option value="renda_variavel" ${tipo === "renda_variavel" ? "selected" : ""}>Renda variável</option>
        </select>
      </div>
      <div class="field" style="margin-bottom:10px"><label>Nome</label><input class="input" id="f-nome" value="${escapeHtml(a.nome || "")}" placeholder="ex: CDB Banco XP"></div>
      <div class="field" style="margin-bottom:10px"><label>Instituição</label>
        ${instituicaoSelectHtml(a.instituicao)}
      </div>
      <div class="field" style="margin-bottom:10px">${categoriaFieldHtml("ativo", a.categoria)}</div>

      <div id="grp-rf" style="display:${tipo === "renda_fixa" ? "" : "none"}">
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Indexador</label>
            <select class="input" id="f-idx">
              <option value="CDI" ${a.indexador === "CDI" ? "selected" : ""}>CDI</option>
              <option value="IPCA" ${a.indexador === "IPCA" ? "selected" : ""}>IPCA</option>
              <option value="PRE" ${!a.indexador || a.indexador === "PRE" ? "selected" : ""}>Prefixado</option>
            </select>
          </div>
          <div class="field" style="flex:1"><label>Percentual (%)</label><input class="input" id="f-pct" type="number" step="0.1" value="${pctParaCampo(a.percentual)}" placeholder="ex: 110 = 110% CDI"></div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Aplicado em</label><input class="input" id="f-aplic" type="date" value="${a.data_aplicacao || ""}"></div>
          <div class="field" style="flex:1"><label>Vencimento</label><input class="input" id="f-venc" type="date" value="${a.data_vencimento || ""}"></div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Valor no início do mês</label><input class="input" id="f-valor-inicio" type="number" step="0.01" value="${a.valor_inicio_manual ?? ""}" placeholder="${phInicio}"></div>
          <div class="field" style="flex:1"><label>Valor no final do mês</label><input class="input" id="f-valor" type="number" step="0.01" value="${naoLancado ? "" : (a.valor ?? "")}"></div>
        </div>
        ${rendimentoMesHtml(a)}
        <p class="text-muted" style="font-size:11.5px;margin:0 0 10px">O valor de início já vem do fechamento do mês anterior — deixe em branco pra usar ele. Sem valor final lançado, o mês vale o de início; zerar não tira o ativo da lista, pra isso use "Encerrar".</p>
      </div>

      <div id="grp-fundo" style="display:${tipo === "fundo" ? "" : "none"}">
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Cotas</label><input class="input" id="f-cotas" type="number" step="0.000001" value="${a.qtd_cotas ?? ""}"></div>
          <div class="field" style="flex:1"><label>Valor da cota</label><input class="input" id="f-cota" type="number" step="0.000001" value="${a.valor_cota ?? ""}"></div>
        </div>
        <p class="text-muted" style="font-size:11.5px;margin:-4px 0 10px">Opcional: com cotas e valor da cota, o saldo abaixo é calculado (cotas × cota) e ignora o que estiver digitado nele.</p>
        <div class="field" style="margin-bottom:10px"><label>Saldo atual (este mês)</label><input class="input" id="f-valor-fundo" type="number" step="0.01" value="${a.valor ?? ""}"></div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Valor aplicado (custo)</label><input class="input" id="f-aplicado" type="number" step="0.01" value="${a.valor_aplicado ?? ""}"></div>
          <div class="field" style="flex:1"><label>Cota na compra</label><input class="input" id="f-cota-compra" type="number" step="0.000001" value="${a.valor_cota_compra ?? ""}"></div>
        </div>
        <div class="field" style="margin-bottom:10px"><label>IR/IOF provisionado</label><input class="input" id="f-iriof" type="number" step="0.01" value="${a.ir_iof ?? ""}"></div>
      </div>

      <div id="grp-rv" style="display:${tipo === "renda_variavel" ? "" : "none"}">
        <div style="display:flex;gap:8px;align-items:flex-end;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Ticker</label><input class="input" id="f-ticker" value="${escapeHtml(a.ticker || "")}" placeholder="ex: ITSA4"></div>
          <button class="btn btn-secondary" id="btn-buscar" type="button">Buscar preço</button>
        </div>
        <div id="rv-preview" style="font-size:12px;color:var(--color-neutral-500);margin-bottom:10px"></div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Quantidade</label><input class="input" id="f-qtd" type="number" step="0.000001" value="${a.qtd ?? ""}"></div>
          <div class="field" style="flex:1"><label>Cotação atual</label><input class="input" id="f-cotacao" type="number" step="0.01" value="${a.cotacao ?? ""}"></div>
        </div>
        <div class="field" style="margin-bottom:10px"><label>Preço médio de compra</label><input class="input" id="f-precomedio" type="number" step="0.01" value="${a.preco_medio ?? ""}"></div>
        ${vc ? `<div style="font-size:12.5px;margin-bottom:10px;padding:8px 10px;background:var(--color-neutral-800);color:${vc.lp >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"}">
          ${vc.lp >= 0 ? "Valorização" : "Desvalorização"} desde a compra: <span class="privacy-value">${vc.lp >= 0 ? "+" : ""}${fmtBRL(vc.lp)} (${vc.rentab >= 0 ? "+" : ""}${fmtPct(vc.rentab)})</span>
        </div>` : ""}
        <div class="field"><label>Proventos recebidos no mês</label><input class="input" id="f-div" type="number" step="0.01" value="${a.dividendos ?? ""}"></div>
      </div>
    `,
    actionsHtml: `
      ${existing ? `<button class="btn btn-danger" id="btn-del">${icon("trash", { size: 16 })}Excluir</button>` : ""}
      ${existing ? `<button class="btn btn-secondary" id="btn-investir">${icon("plus", { size: 16 })}Aporte</button>` : ""}
      ${existing && existing.tipo === "renda_variavel" ? `<button class="btn btn-secondary" id="btn-vender">${icon("arrow-down-circle", { size: 16 })}Vender</button>` : ""}
      ${existing && existing.tipo !== "renda_variavel" ? `<button class="btn btn-secondary" id="btn-resgate">${icon("arrow-down-circle", { size: 16 })}Resgate</button>` : ""}
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">${icon("check", { size: 16 })}Salvar</button>
    `,
    onMount: (el, close) => {
      bindCategoriaField(el);
      if (existing) carregarHistoricoAtivo(existing.ativo_id, el.querySelector("#hist-chart-wrap"), { close, onSaved });
      const tipoSel = el.querySelector("#f-tipo");
      const groups = { renda_fixa: el.querySelector("#grp-rf"), fundo: el.querySelector("#grp-fundo"), renda_variavel: el.querySelector("#grp-rv") };
      tipoSel.addEventListener("change", () => {
        for (const [k, node] of Object.entries(groups)) node.style.display = k === tipoSel.value ? "" : "none";
      });
      el.querySelector("#btn-buscar")?.addEventListener("click", async () => {
        const ticker = el.querySelector("#f-ticker").value.trim();
        if (!ticker) { toast("Informe um ticker", true); return; }
        const preview = el.querySelector("#rv-preview");
        preview.textContent = "Buscando…";
        try {
          const r = await get(`/api/mercado/cotacao/${encodeURIComponent(ticker)}`);
          preview.textContent = `${r.nome} — ${fmtBRL(r.preco)}`;
          el.querySelector("#f-cotacao").value = r.preco;
        } catch (e) {
          preview.textContent = "Não encontrado: " + e.message;
        }
      });
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const tipoVal = tipoSel.value;
        const ativoPayload = {
          tipo: tipoVal,
          nome: el.querySelector("#f-nome").value.trim(),
          instituicao: instituicaoEscolhida(el),
          categoria: lerCategoria(el),
        };
        if (tipoVal === "renda_fixa") {
          ativoPayload.indexador = el.querySelector("#f-idx").value;
          ativoPayload.percentual = campoParaPct(el.querySelector("#f-pct").value);
          ativoPayload.data_vencimento = el.querySelector("#f-venc").value || null;
          // É daqui que o prazo do IR regressivo conta (aliquota_ir_do_mes em app.py);
          // sem ela a alíquota sai estimada e a lista marca com asterisco.
          ativoPayload.data_aplicacao = el.querySelector("#f-aplic").value || null;
        } else if (tipoVal === "fundo") {
          ativoPayload.valor_cota_compra = parseFloat(el.querySelector("#f-cota-compra").value) || null;
        } else if (tipoVal === "renda_variavel") {
          ativoPayload.ticker = el.querySelector("#f-ticker").value.trim();
          ativoPayload.preco_medio = parseFloat(el.querySelector("#f-precomedio").value) || 0;
        }
        if (!ativoPayload.nome) { toast("Informe o nome", true); return; }
        try {
          let ativoId = existing?.ativo_id;
          if (existing) await put(`/api/ativos/${ativoId}`, ativoPayload);
          else {
            const r = await post("/api/ativos", ativoPayload);
            ativoId = r.id;
          }
          const m = currentMonth();
          const snap = { ativo_id: ativoId, month_id: m.id };
          if (tipoVal === "renda_fixa") {
            snap.valor = parseFloat(el.querySelector("#f-valor").value) || 0;
            const vi = el.querySelector("#f-valor-inicio").value;
            snap.valor_inicio_manual = vi === "" ? null : parseFloat(vi);
          }
          else if (tipoVal === "fundo") {
            snap.valor = parseFloat(el.querySelector("#f-valor-fundo").value) || 0;
            snap.valor_aplicado = parseFloat(el.querySelector("#f-aplicado").value) || 0;
            snap.ir_iof = parseFloat(el.querySelector("#f-iriof").value) || 0;
            // Cotas × cota: o backend deriva o saldo (e o custo, pela cota de compra)
            // quando as duas vêm — ver upsert_ativo_mensal_db.
            snap.qtd_cotas = parseFloat(el.querySelector("#f-cotas").value) || null;
            snap.valor_cota = parseFloat(el.querySelector("#f-cota").value) || null;
          } else if (tipoVal === "renda_variavel") {
            snap.qtd = parseFloat(el.querySelector("#f-qtd").value) || 0;
            snap.cotacao = parseFloat(el.querySelector("#f-cotacao").value) || 0;
            snap.dividendos = parseFloat(el.querySelector("#f-div").value) || 0;
          }
          await post("/api/ativo_mensal", snap);
          close(); toast("Salvo"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      if (existing) {
        // Excluir tira o ativo do app SEM mexer em dinheiro nenhum — é pra cadastro
        // errado/duplicado. Quem resgatou de verdade usa "Resgatar" (ou "Vender", na
        // renda variável), que lança o valor em Entradas. Os dois fecham o ativo a
        // partir do mês corrente, que é o que faz ele parar de aparecer — saldo zero
        // não esconde mais nada (ver investimentos-calc.js).
        el.querySelector("#btn-del").addEventListener("click", async () => {
          const m = currentMonth();
          if (!(await confirmDialog(
            `Excluir "${escapeHtml(existing.nome)}" a partir de ${m.nome}/${m.ano}? Ele sai das telas deste mês em diante e nada é lançado em Entradas — se você resgatou o dinheiro, cancele e use "${existing.tipo === "renda_variavel" ? "Vender" : "Resgatar"}". Os meses anteriores ficam com o saldo que tinham.`
          ))) return;
          try {
            await del(`/api/ativos/${existing.ativo_id}?month_id=${currentMonth().id}`);
            close(); toast("Excluído"); onSaved();
          } catch (e) { toast(e.message, true); }
        });
        el.querySelector("#btn-investir")?.addEventListener("click", () => {
          close();
          openAporteModal(existing, onSaved);
        });
        el.querySelector("#btn-vender")?.addEventListener("click", () => {
          close();
          openVenderModal(existing, onSaved);
        });
        el.querySelector("#btn-resgate")?.addEventListener("click", () => {
          close();
          openResgateModal(existing, onSaved);
        });
      }
    },
  });
}

// Aporte num ativo já cadastrado — o inverso de Resgatar/Vender. Renda variável pede
// quantidade+preço (pra recalcular o preço médio, ver investir_ativo em app.py); renda
// fixa/fundo pedem só o valor, que soma direto no saldo do mês em vez de você ter que
// somar "saldo atual + quanto investiu" de cabeça e digitar o total.
//
// O botão se chama "Aporte" na tela; a rota continua sendo /api/ativos/<id>/investir e
// a categoria do lançamento continua "Investimento" — renomear a rota quebraria o APK
// já instalado, e renomear a categoria mudaria o nome de lançamentos já gravados.
// "O saldo já inclui este movimento" — registro RETROATIVO, só pra renda fixa/fundo e
// só quando o mês tem saldo de fechamento INFORMADO (o backend recusa fora disso). É
// como todo aporte/saque era registrado antes de ativo_aportes/ativo_saques existirem:
// digitando o saldo novo. Nesses meses o rendimento medido engolia o movimento inteiro
// (maio/2026 mostrava R$ 5 mil de "rendimento", 2/3 disso era aporte). Com a opção
// marcada só a movimentação é gravada — o snapshot fica como está — e o mês passa a
// descontá-la. Marcar também DESMARCA "lançar como saída/entrada": quem está acertando
// um mês antigo já registrou (ou não quer) o boleto daquela época, e um lançamento
// novo num mês fechado é a surpresa mais provável.
function saldoJaInformado(a) {
  return a.tipo !== "renda_variavel" && !a.valor_estimado && (valorExibidoInfo(a).valor || 0) > 0;
}

function opcaoJaIncluiHtml(a, m, verbo) {
  if (!saldoJaInformado(a)) return "";
  return `
      <label class="ajuste-linha" style="cursor:pointer;align-items:flex-start">
        <input type="checkbox" id="f-ja-inclui" style="margin-top:3px">
        <span style="margin-left:8px;display:block">
          <span class="ajuste-rotulo">O saldo de ${escapeHtml(m.nome)} já inclui este ${verbo}</span>
          <span class="text-muted" style="display:block;font-size:12px;margin-top:2px">Marque se você registrou o ${verbo} digitando o saldo novo. Só a movimentação é gravada; o saldo do mês não muda e o rendimento passa a descontá-la.</span>
        </span>
      </label>`;
}

function ligarJaInclui(el, idLancar) {
  const ja = el.querySelector("#f-ja-inclui");
  if (!ja) return () => false;
  ja.addEventListener("change", () => { if (ja.checked) el.querySelector(idLancar).checked = false; });
  return () => ja.checked;
}

// "Hoje a corretora mostra 20 mil e o app diz 21": grava o saldo como fechamento
// INFORMADO do mês aberto. Não é aporte nem resgate — a diferença vira rendimento
// do mês (pra mais ou pra menos), que é exatamente o que ela é.
function openAjustarSaldo(a, onSaved) {
  const m = currentMonth();
  const atual = valorExibidoInfo(a).valor;
  openModal({
    title: `Saldo de hoje — ${escapeHtml(a.nome)}`,
    bodyHtml: `
      <p class="text-muted" style="font-size:12.5px;margin:0 0 10px">No app: <b class="privacy-value">${fmtBRL(atual)}</b>. Digite o saldo BRUTO que a ${escapeHtml(a.instituicao || "corretora")} mostra agora — ele vira o fechamento de ${escapeHtml(m.nome)}.</p>
      <div class="field"><label>Saldo na corretora</label><input class="input" id="f-saldo" type="number" step="0.01" inputmode="decimal"></div>
      <p class="text-muted" id="f-dif" style="font-size:12px;margin:8px 0 0"></p>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Salvar saldo</button>`,
    onMount: (el, close) => {
      const campo = el.querySelector("#f-saldo");
      campo.focus();
      campo.addEventListener("input", () => {
        const v = parseFloat(campo.value);
        el.querySelector("#f-dif").innerHTML = Number.isFinite(v)
          ? `Diferença: <span class="privacy-value">${v - atual >= 0 ? "+" : "−"}${fmtBRL(Math.abs(v - atual))}</span>, que entra como rendimento de ${escapeHtml(m.nome)}.` : "";
      });
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const valor = parseFloat(campo.value);
        if (!(valor >= 0)) { toast("Informe o saldo", true); return; }
        const snap = { ativo_id: a.ativo_id, month_id: m.id, valor };
        // Fundo por cota: mantém cotas × cota coerente com o saldo novo.
        if (a.qtd_cotas > 0) Object.assign(snap, { qtd_cotas: a.qtd_cotas, valor_cota: valor / a.qtd_cotas });
        try {
          await post("/api/ativo_mensal", snap);
          close(); toast("Saldo atualizado"); onSaved();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

function openAporteModal(a, onSaved) {
  const m = currentMonth();
  const isRV = a.tipo === "renda_variavel";
  openModal({
    title: `Aporte — ${escapeHtml(a.nome)}`,
    bodyHtml: `
      ${isRV ? `
        <p class="text-muted" style="font-size:12px;margin:0 0 10px">Posição atual: ${a.qtd || 0} cotas.</p>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <div class="field" style="flex:1"><label>Quantidade comprada</label><input class="input" id="f-qtd" type="number" step="0.000001"></div>
          <div class="field" style="flex:1"><label>Preço por cota</label><input class="input" id="f-preco" type="number" step="0.01" value="${a.cotacao ?? ""}"></div>
        </div>
        <div class="field" style="margin-bottom:10px"><label>Corretagem + emolumentos (R$)</label><input class="input" id="f-custos" type="number" step="0.01" placeholder="0,00"></div>
        <p class="text-muted" style="font-size:11.5px;margin:-4px 0 10px">Entram no preço médio, como a Receita manda — e saem da conta junto com as cotas.</p>
      ` : `
        <div class="field" style="margin-bottom:10px"><label>Valor investido</label><input class="input" id="f-valor" type="number" step="0.01"></div>
      `}
      <div class="field" style="margin-bottom:10px"><label>Data do investimento</label>
        <input class="input" id="f-data" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <label class="ajuste-linha" style="cursor:pointer">
        <input type="checkbox" id="f-saida" checked>
        <span class="ajuste-rotulo" style="margin-left:8px">Lançar como saída em ${escapeHtml(m.nome)}</span>
      </label>
      ${opcaoJaIncluiHtml(a, m, "aporte")}
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Confirmar aporte</button>`,
    onMount: (el, close) => {
      const jaInclui = ligarJaInclui(el, "#f-saida");
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const payload = {
          month_id: m.id,
          data: el.querySelector("#f-data").value,
          lancar_saida: el.querySelector("#f-saida").checked,
          saldo_ja_inclui: jaInclui(),
        };
        if (isRV) {
          payload.qtd = parseFloat(el.querySelector("#f-qtd").value) || 0;
          payload.preco = parseFloat(el.querySelector("#f-preco").value) || 0;
          payload.custos = parseFloat(el.querySelector("#f-custos").value) || 0;
          if (!payload.qtd) { toast("Informe a quantidade", true); return; }
        } else {
          payload.valor = parseFloat(el.querySelector("#f-valor").value) || 0;
          if (!payload.valor) { toast("Informe o valor", true); return; }
        }
        try {
          await post(`/api/ativos/${a.ativo_id}/investir`, payload);
          close();
          toast("Aporte registrado");
          onSaved();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Resgate de renda fixa/fundo, parcial ou total, num botão só — o toggle decide qual
// das duas rotas do backend leva (sacar_ativo mantém o ativo aberto; resgatar_ativo
// encerra ele via encerrado_month_id). Eram dois botões separados (Sacar/Resgatar);
// juntar num só com o tipo escolhido DENTRO reduz a fileira de ações do modal de
// editar investimento sem perder nenhuma das duas opções.
//
// Parcial vem selecionado por padrão — é o menos destrutivo dos dois, e trocar pra
// Total é um clique a mais, não o contrário. No modo Total o campo de valor trava no
// saldo cheio (mesma folga que o Resgatar isolado já dava: em 9 de 10 resgates é
// exatamente esse número, e digitar de novo à mão é onde se erra).
function openResgateModal(a, onSaved) {
  const m = currentMonth();
  const saldo = valorExibidoInfo(a).valor || 0;
  openModal({
    title: `Resgate — ${escapeHtml(a.nome)}`,
    bodyHtml: `
      <div class="field" style="margin-bottom:12px"><label>Tipo</label>
        <select class="input" id="f-tipo-resgate">
          <option value="parcial" selected>Parcial (mantém o ativo)</option>
          <option value="total">Total (encerra o ativo)</option>
        </select>
      </div>
      <p class="text-muted" style="font-size:12px;margin:0 0 12px" id="f-aviso"></p>
      <div class="field" style="margin-bottom:10px"><label>Valor resgatado</label>
        <input class="input" id="f-valor" type="number" step="0.01" max="${saldo}"></div>
      <div class="field" style="margin-bottom:10px"><label>Data do resgate</label>
        <input class="input" id="f-data" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <label class="ajuste-linha" style="cursor:pointer">
        <input type="checkbox" id="f-entrada" checked>
        <span class="ajuste-rotulo" style="margin-left:8px">Lançar como entrada em ${escapeHtml(m.nome)}</span>
      </label>
      ${opcaoJaIncluiHtml(a, m, "resgate")}
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Confirmar</button>`,
    onMount: (el, close) => {
      const tipoSel = el.querySelector("#f-tipo-resgate");
      const valorInput = el.querySelector("#f-valor");
      const aviso = el.querySelector("#f-aviso");
      const jaInclui = ligarJaInclui(el, "#f-entrada");
      const linhaJaInclui = el.querySelector("#f-ja-inclui")?.closest("label");
      // Resgate TOTAL sugere o LÍQUIDO (saldo bruto − IR de hoje), que é o que a
      // corretora deposita — o saldo mostrado no app é bruto. Chega por uma
      // requisição à parte porque o IR acumulado mora no histórico do ativo, não
      // na linha do mês; enquanto não chega, ou pra isento, vale o saldo.
      let irHoje = 0;
      get(`/api/ativos/${a.ativo_id}/historico`).then((r) => {
        irHoje = r.ir?.ir_hoje || 0;
        if (tipoSel.value === "total") aplicarTipo();
      }).catch(() => {});
      const aplicarTipo = () => {
        const total = tipoSel.value === "total";
        valorInput.disabled = total;
        valorInput.value = total ? (saldo ? (saldo - irHoje).toFixed(2) : "") : "";
        // Retroativo só existe no parcial: o total encerra o ativo e zera o snapshot,
        // não há "saldo que já inclui" nada.
        if (linhaJaInclui) {
          // style.display, e não `hidden`: .ajuste-linha é display:flex nos temas e
          // ganha do atributo (não há regra [hidden] no app).
          linhaJaInclui.style.display = total ? "none" : "";
          if (total) el.querySelector("#f-ja-inclui").checked = false;
        }
        aplicarMax();
        aviso.innerHTML = total
          ? `Encerra o ativo a partir de ${escapeHtml(m.nome)}/${m.ano} — ele some das telas dos meses seguintes (os anteriores ficam como estão). Saldo bruto: <span class="privacy-value"><b>${fmtBRL(saldo)}</b></span>${irHoje ? ` − IR estimado <span class="privacy-value">${fmtBRL(irHoje)}</span> = líquido <span class="privacy-value"><b>${fmtBRL(saldo - irHoje)}</b></span>` : ""}.`
          : `O ativo continua ativo com o restante do saldo. Saldo em ${escapeHtml(m.nome)}/${m.ano}: <span class="privacy-value"><b>${fmtBRL(saldo)}</b></span>.`;
      };
      // No retroativo o saldo mostrado já está SEM o dinheiro — o max do campo seria um
      // teto errado (o backend confere contra o que havia antes do saque). Separado de
      // aplicarTipo porque este zera o campo, e marcar a caixa não pode apagar o valor.
      const aplicarMax = () => { valorInput.max = (tipoSel.value !== "total" && jaInclui()) ? "" : saldo; };
      tipoSel.addEventListener("change", aplicarTipo);
      el.querySelector("#f-ja-inclui")?.addEventListener("change", aplicarMax);
      aplicarTipo();
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const total = tipoSel.value === "total";
        const valor = parseFloat(valorInput.value) || 0;
        if (!valor) { toast("Informe o valor", true); return; }
        const payload = {
          month_id: m.id,
          valor,
          data: el.querySelector("#f-data").value,
          lancar_entrada: el.querySelector("#f-entrada").checked,
          saldo_ja_inclui: !total && jaInclui(),
        };
        try {
          const r = await post(`/api/ativos/${a.ativo_id}/${total ? "resgatar" : "sacar"}`, payload);
          close();
          toast(r.lancamento_id ? "Resgate lançado em Entradas" : "Resgate registrado");
          onSaved();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// "Venda registrada · lucro R$ 26,02 · isento" / "· IR R$ 7,88 (20%)". Mesmos
// campos que o histórico mostra por venda (lucro, ir_venda, aliquota_venda,
// isento_venda — ver imposto_venda_rv em app.py).
function textoLucroVenda(v, prefixo) {
  if (v.lucro == null) return prefixo;
  const ganho = v.lucro >= 0;
  let t = `${prefixo} · ${ganho ? "lucro" : "prejuízo"} ${fmtBRL(Math.abs(v.lucro))}`;
  if (!ganho) return t;
  if (v.isento_venda) t += " · isento (vendas de ações até R$ 20 mil no mês)";
  else if (v.ir_venda) t += ` · IR ${fmtBRL(v.ir_venda)} (${fmtPct(v.aliquota_venda)})`;
  return t;
}

function openVenderModal(a, onSaved) {
  openModal({
    title: `Vender — ${a.nome}`,
    bodyHtml: `
      <p class="text-muted" style="font-size:12px;margin:0 0 10px">Posição atual: ${a.qtd || 0} cotas.</p>
      <div class="field" style="margin-bottom:10px"><label>Quantidade vendida</label><input class="input" id="f-qtd" type="number" step="0.000001" max="${a.qtd || 0}"></div>
      <div class="field" style="margin-bottom:10px"><label>Preço de venda (por cota)</label><input class="input" id="f-preco" type="number" step="0.01" value="${a.cotacao ?? ""}"></div>
      <div class="field" style="margin-bottom:10px"><label>Corretagem + emolumentos (R$)</label><input class="input" id="f-custos" type="number" step="0.01" placeholder="0,00"></div>
      <div class="field"><label>Data da venda</label><input class="input" id="f-data" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Confirmar venda</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const payload = {
          month_id: currentMonth().id,
          qtd: parseFloat(el.querySelector("#f-qtd").value) || 0,
          preco_venda: parseFloat(el.querySelector("#f-preco").value) || 0,
          custos: parseFloat(el.querySelector("#f-custos").value) || 0,
          data_venda: el.querySelector("#f-data").value,
        };
        if (!payload.qtd) { toast("Informe a quantidade", true); return; }
        try {
          const r = await post(`/api/ativos/${a.ativo_id}/vender`, payload);
          close(); toast(textoLucroVenda(r, "Venda registrada")); onSaved();
        } catch (e) { toast(e.message, true); }
      });
    },
  });
}

// Per-asset history mini-chart (teal) shown at the top of the edit modal —
// GET /api/ativos/<id>/historico, same início-do-mês fallback applied
// everywhere else so it agrees with the value shown in the list/edit form.
async function carregarHistoricoAtivo(ativoId, wrapEl, ctx = {}) {
  if (!wrapEl) return;
  try {
    const r = await get(`/api/ativos/${ativoId}/historico`);
    const pontos = r.pontos.map((p) => ({
      mes: p.mes, ano: p.ano,
      valor: (!p.valor_efetivo && p.valor_inicio) ? p.valor_inicio : p.valor_efetivo,
    }));
    wrapEl.innerHTML = historicoCard(pontos, r.pontos[r.pontos.length - 1], r.movimentacoes || [], r.ir);
    bindExcluirAporte(wrapEl, ativoId, ctx);
  } catch (e) {
    wrapEl.innerHTML = "";
  }
}

// Excluir aporte FECHA a folha em vez de recarregar só o histórico: os campos do
// formulário (saldo do fundo, valor final) foram montados com os números de antes da
// exclusão, e salvar depois disso gravaria de volta o saldo que o aporte tinha
// inflado. Fechar é o jeito barato de não ter estado velho na tela.
function bindExcluirAporte(wrapEl, ativoId, { close, onSaved } = {}) {
  wrapEl.querySelectorAll("[data-excluir-aporte]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { excluirAporte: id, valor, quando } = btn.dataset;
      if (!(await confirmDialog(
        `Excluir o aporte de <span class="privacy-value"><b>${valor}</b></span> de ${quando}? Ele sai do histórico e a saída lançada em Pagamentos sai junto. O saldo do mês volta ao que era antes dele — a não ser que você já tenha informado o fechamento deste mês à mão, que fica como está.`
      ))) return;
      try {
        const r = await del(`/api/ativos/${ativoId}/aportes/${id}`);
        close?.();
        toast(r.lancamento === "ambiguo"
          ? "Aporte excluído — havia mais de uma saída igual em Pagamentos, confira lá"
          : "Aporte excluído");
        onSaved?.();
      } catch (e) { toast(e.message, true); }
    });
  });
}

// Um card só com as três coisas que respondem "o que andou acontecendo com este
// ativo": o saldo de agora, a curva dos meses e a lista do que ENTROU e SAIU por ato
// explícito (Aporte/Resgate/Venda). As duas primeiras não contam a terceira
// — um aporte e um mês de alta desenham a mesma subida na curva —, e era justamente o
// aporte que não deixava rastro nenhum na tela depois de registrado.
// "IR se resgatar hoje: R$ 512,67 (17,5%) · em 20/02/2027 cai pra 15% — esperar
// economiza R$ 73,24". Vem de ir_acumulado_ativo() (app.py): ganho acumulado × alíquota
// do dia, e a economia é um piso (o que ainda render até lá também entra).
function irAcumuladoHtml(ir) {
  if (!ir) return "";
  const pct = (v) => `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
  const degrau = ir.proximo_degrau
    ? ` · em ${fmtDate(ir.proximo_degrau.data)} cai pra ${pct(ir.proximo_degrau.aliquota)} — esperar economiza <span class="privacy-value"><b>${fmtBRL(ir.proximo_degrau.economia)}</b></span>`
    : " · já está no piso de 15%";
  return `<div style="font-size:11px;color:var(--color-neutral-600);margin:6px 0 2px">IR se resgatar hoje: <span class="privacy-value"><b>${fmtBRL(ir.ir_hoje)}</b></span> (${pct(ir.aliquota_hoje)}${ir.aliquota_estimada ? "*" : ""} sobre <span class="privacy-value">${fmtBRL(ir.rend_bruto_acumulado)}</span> de ganho desde ${escapeHtml(ir.desde)})${degrau}</div>`;
}

function historicoCard(pontos, ultimo, movs, ir) {
  const grafico = historicoMiniChart(pontos);
  if (!grafico && !movs.length && !ultimo) return "";
  return `<div class="card elev-sm">
    <div class="card-kicker">Histórico deste ativo</div>
    ${ultimo ? `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:2px 0 6px">
      <span style="font-size:11.5px;color:var(--color-neutral-600)">Saldo em ${escapeHtml(ultimo.mes)}${ultimo.valor_estimado ? ` · ${escapeHtml(etiquetaAberto({ aportes_mes: ultimo.aportes_mes, saques_mes: ultimo.saques_mes }))}` : ""}</span>
      <span class="privacy-value" style="font:700 15px var(--font-heading)">${fmtBRL(ultimo.valor_efetivo || ultimo.valor_inicio || 0)}</span>
    </div>` : ""}
    ${irAcumuladoHtml(ir)}
    ${grafico}
    ${movimentacoesHtml(movs)}
  </div>`;
}

// Teto de 8 linhas: a folha do ativo já tem formulário embaixo, e um ativo antigo com
// dezenas de aportes empurraria os campos pra fora da tela. As mais recentes primeiro,
// que é o que se procura depois de registrar um movimento.
const MOVS_VISIVEIS = 8;

function movimentacoesHtml(movs) {
  if (!movs.length) return "";
  const linhas = movs.slice(0, MOVS_VISIVEIS).map((m) => `
    <div style="display:flex;align-items:center;gap:9px;padding:7px 0;border-top:1px solid var(--color-divider)">
      <span style="width:7px;height:7px;flex:none;border-radius:50%;background:${m.entrada ? "var(--color-positivo)" : "var(--color-negativo)"}"></span>
      <div style="flex:1;min-width:0">
        <div style="font-size:12.5px;font-weight:600">${escapeHtml(m.rotulo)}</div>
        <div style="font-size:10.5px;color:var(--color-neutral-600)">${escapeHtml(m.data ? fmtDate(m.data) : `${m.mes}/${m.ano}`)}${m.qtd ? ` · ${m.qtd} cotas` : ""}</div>
        ${m.lucro != null ? `<div class="privacy-value" style="font-size:10.5px;color:${m.lucro >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"}">${m.lucro >= 0 ? "lucro" : "prejuízo"} ${fmtBRL(Math.abs(m.lucro))} <span style="color:var(--color-neutral-500)">(PM ${fmtBRL(m.preco_medio)}${m.lucro > 0 ? (m.isento_venda ? " · isento" : ` · IR ${fmtBRL(m.ir_venda)}`) : ""})</span></div>` : ""}
      </div>
      <div class="privacy-value" style="font-size:12.5px;font-weight:700;color:${m.entrada ? "var(--color-positivo)" : "var(--color-negativo)"}">${m.entrada ? "+" : "−"}${fmtBRL(m.valor)}</div>
      ${m.tipo === "aporte" ? `<button type="button" title="Excluir aporte" data-excluir-aporte="${m.id}" data-valor="${fmtBRL(m.valor)}" data-quando="${escapeHtml(m.data ? fmtDate(m.data) : `${m.mes}/${m.ano}`)}"
        style="flex:none;background:none;border:0;padding:4px;cursor:pointer;color:var(--color-neutral-500);display:flex">${icon("trash", { size: 14 })}</button>` : ""}
    </div>`).join("");
  const resto = movs.length - MOVS_VISIVEIS;
  return `<div style="margin-top:10px">
    <div class="card-kicker">Movimentações</div>
    ${linhas}
    ${resto > 0 ? `<div style="font-size:10.5px;color:var(--color-neutral-600);padding-top:7px">e mais ${resto} ${resto === 1 ? "movimento" : "movimentos"} antes disso</div>` : ""}
  </div>`;
}

function historicoMiniChart(pontos) {
  if (pontos.length < 2) return "";
  const values = pontos.map((p) => p.valor);
  // O eixo NÃO começa em zero: um CDB que foi de 32,5 mil a 35,1 mil virava uma
  // reta grudada no topo com 90% do gráfico vazio — lia como "gráfico em branco".
  // Começa um pouco abaixo do menor valor (10% da faixa, com piso em zero), então
  // a curva ocupa a área; ativo que zera (venda/resgate) continua chegando ao chão.
  const lo = Math.min(...values), hi = Math.max(...values);
  const folga = (hi - lo) * 0.1 || hi * 0.05 || 1;
  const min = Math.max(lo - folga, 0);
  const max = Math.max(hi, min + 1);
  const pts = linePoints(values, min, max, 300, 90, 8);
  const area = toAreaStr(pts, 300, 8, 90);
  const line = toPolylineStr(pts);
  const last = pts[pts.length - 1];
  const first = pontos[0], lastP = pontos[pontos.length - 1];
  return `<div>
    <svg viewBox="0 0 300 90" width="100%" height="100" style="overflow:visible;margin-top:4px">
      <defs><linearGradient id="histAtivoFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--color-accent-2-400)" stop-opacity="0.35"></stop>
        <stop offset="100%" stop-color="var(--color-accent-2-400)" stop-opacity="0"></stop>
      </linearGradient></defs>
      <line x1="8" y1="82" x2="292" y2="82" stroke="var(--color-divider)" stroke-width="1"></line>
      <polygon points="${area}" fill="url(#histAtivoFill)"></polygon>
      <polyline pathLength="1" points="${line}" fill="none" stroke="var(--color-accent-2-400)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></polyline>
      <circle cx="${last.x}" cy="${last.y}" r="3.5" fill="var(--color-accent-2-400)" stroke="var(--color-neutral-900)" stroke-width="1.5"></circle>
    </svg>
    <div class="privacy-value" style="display:flex;justify-content:space-between;font-size:10px;color:var(--color-neutral-600);margin-top:2px">
      <span class="privacy-value">${first.mes.slice(0, 3)}/${String(first.ano).slice(2)} · ${fmtBRL(first.valor)}</span>
      <span class="privacy-value">${lastP.mes.slice(0, 3)}/${String(lastP.ano).slice(2)} · ${fmtBRL(lastP.valor)}</span>
    </div>
  </div>`;
}
