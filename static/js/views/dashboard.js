import { get, put, post } from "../api.js";
import { fmtBRL, fmtBRLHtml, fmtPct, fmtCurto, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { curvaPath } from "../charts.js";
import { state, EH_PJ } from "../state.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector, monthIndex, getMonthById } from "../months.js";
import { computeTotals } from "../investimentos-calc.js";
import { emptyState } from "../empty.js";
import { abrirNovoLancamento } from "./addLancamento.js";
import { openAtivoModal } from "./investimentos.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { empresaHtml, bindEmpresa, openTransferirPf, reguaSalarioHtml } from "./empresa.js";
import { openNota } from "./notas.js";
import { dueLabel } from "./pagamentos.js";
import { navigate } from "../router.js";
import { toast } from "../ui.js";
import { getFaturaDoMes } from "../cartao-shared.js";
import { corDoBanco } from "./cartao.js";
import { badgeHtml } from "../badge-color.js";
import { openEquipModal } from "./inventario.js";
import { resumoAssinaturas } from "./assinaturas.js";

// Cache de UMA renderização só, não da sessão: dentro de um mesmo loadContent o
// ano corrente é pedido duas vezes (uma direto, outra dentro de get12MonthSaldos),
// e isso evita a requisição duplicada. Precisa ser limpo a cada render — quando
// vivia pela sessão inteira, qualquer lançamento novo não aparecia no Dashboard
// até dar F5, porque voltar pra Início reusava a resposta velha.
const dashboardCache = new Map(); // ano -> Promise<{ano, meses}>

async function getDashboard(year) {
  if (!dashboardCache.has(year)) {
    dashboardCache.set(year, get(`/api/dashboard?ano=${year}`));
  }
  return dashboardCache.get(year);
}

export async function renderDashboard() {
  dashboardCache.clear(); // ver comentário do dashboardCache: dedup por render, não por sessão
  await ensureMonthsLoaded();
  const root = document.getElementById("view-dashboard");
  root.innerHTML = shell();
  // Busca, sino e olho deixaram de morar aqui: são os mesmos três botões em toda
  // tela agora (ver header-acoes.js). A engrenagem saiu de vez — Configurações já
  // é um destino da barra de baixo, e ter as duas portas era só ruído no topo.
  bindAcoesHeader(root);

  const scroll = root.querySelector(".scr-scroll");
  scroll.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  try {
    await loadContent(scroll);
  } catch (e) {
    scroll.innerHTML = `<div class="loading-hint">Erro ao carregar: ${escapeHtml(e.message)}</div>`;
  }
}

function shell() {
  return `
    <div class="scr-header">
      <div><div class="scr-kicker">MUQUIRANA</div><h3>${EH_PJ ? "Início" : "Hoje"}</h3></div>
      ${acoesHeaderHtml()}
    </div>
    <div class="scr-scroll"></div>
  `;
}

async function loadContent(scroll) {
  const m = currentMonth();
  if (!m) {
    scroll.innerHTML = emptyState("trending-up", "Nenhum mês cadastrado ainda");
    return;
  }
  if (EH_PJ) return pjContent(scroll, m);
  const hoje = new Date(new Date().toDateString());
  // Avisos e "próximos dias" falam de HOJE; num mês passado ou futuro não há o que avisar.
  const ehMesAtual = m.ano === hoje.getFullYear() && m.ordem === hoje.getMonth() + 1;
  const [data, ativosMensal, lancamentos, fatura, notifs, apuracao, inventario, anoAnterior, outrosMeses, estadosAssin, ultimoBackup] = await Promise.all([
    getDashboard(state.year),
    get(`/api/ativo_mensal?month_id=${m.id}&status=Ativo`),
    get(`/api/lancamentos?month_id=${m.id}`),
    getFaturaDoMes(m.id).catch(() => []),
    ehMesAtual ? get("/api/notificacoes").catch(() => []) : [],
    ehMesAtual ? get("/api/ativos/apuracao_rv").catch(() => null) : null,
    get("/api/equipamentos").catch(() => []),
    m.ordem === 1 ? getDashboard(state.year - 1).catch(() => null) : null,
    // O card de Assinaturas usa o catálogo do ano, como a tela dela (resumoAssinaturas).
    Promise.all(state.months.filter((x) => x.id !== m.id).map((x) => get(`/api/lancamentos?month_id=${x.id}`).catch(() => []))),
    get("/api/assinaturas/estados").catch(() => []),
    get("/api/config/ultimo_backup").catch(() => ({})),
  ]);
  const row = data.meses.find((r) => r.month_id === m.id) || null;
  const anterior = m.ordem === 1
    ? anoAnterior?.meses.find((r) => r.ordem === 12) || null
    : data.meses.find((r) => r.ordem === m.ordem - 1) || null;
  const { totalInvestido, totalRendimento, totalValorizacao } = computeTotals(ativosMensal);
  const doAno = resumoDoAno(data.meses, m);
  const contas = lancamentos.filter((l) => l.tipo === "boleto" && !l.cancelado && !l.pago)
    .sort((a, b) => (a.dia_vencimento || 99) - (b.dia_vencimento || 99));
  const decorridos = data.meses.filter((r) => r.ordem <= m.ordem).slice(-7);
  const serie = data.meses.filter((r) => r.ordem <= m.ordem && r.total_investido > 0).map((r) => r.total_investido);

  // A ordem é a das perguntas: quanto tenho, o que pede atenção agora, como foi o
  // mês, e só então os detalhes (fatura, assinaturas, categorias, bens, contas).
  // Como no protótipo, a tela Hoje não tem título: o mês vive no topo, ao lado dos ícones.
  const topo = scroll.parentElement.querySelector(".scr-header > :first-child");
  topo.innerHTML = monthSelectorHtml("dash");
  bindMonthSelector(topo, "dash", () => renderDashboard());
  scroll.innerHTML = `
    ${patrimonioHtml(totalInvestido, totalRendimento, totalValorizacao, serie)}
    ${lembreteBackupHtml(ultimoBackup.valor)}
    ${avisosHtml(notifs, apuracao, hoje)}
    ${row ? mesHtml(row) : ""}
    ${faturaHtml(fatura)}
    ${assinaturasHtml(lancamentos, [...lancamentos, ...outrosMeses.flat()], m, ehMesAtual ? hoje : null, new Set(estadosAssin.filter((e) => e.estado === "pausada").map((e) => e.chave)))}
    ${row ? ondeFoiHtml(row, anterior) : ""}
    ${inventarioHtml(inventario)}
    ${proximosDiasHtml(contas, m, ehMesAtual ? hoje : null)}

    <div class="secao-titulo">Mais do mês</div>
    ${row ? deOndeVeioCard(row) : ""}
    ${decorridos.length > 1 ? `<div class="card elev-sm bloco" id="esCard">${entradasSaidasCard(decorridos, m.id)}</div>` : ""}

    <div class="secao-titulo">Ano de ${state.year}</div>
    ${totaisDoAnoGrid(doAno)}
    ${saldoLinhaCard(doAno.serie, `Saldo mês a mês em ${state.year}`)}
    ${gastosCategoriaCard(doAno.porCategoria, `Gastos por categoria em ${state.year}`)}
    ${extremosDoAnoCard(doAno)}
  `;
  bindIrTela(scroll);
  scroll.querySelector("[data-dispensar-backup]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    localStorage.setItem(BACKUP_DISPENSADO, String(Date.now()));
    e.currentTarget.closest(".lembrete-backup").remove();
  });
  bindHoje(scroll, row);
  bindChecks(scroll);
  scroll.querySelector("#esCard")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mes]");
    if (b) e.currentTarget.innerHTML = entradasSaidasCard(decorridos, Number(b.dataset.mes));
  });
}

// ---------------------------------------------------------------------------
// Hoje (redesenho dez/2026): cada bloco é um resumo que leva à tela completa.
// O CSS é `.hj-*` em base.css, pela regra da .demo-tag: vale nos dois temas.
// ---------------------------------------------------------------------------

const SETA = `<svg class="hj-seta" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;
const pv = (v, html = false) => `<span class="privacy-value">${html ? fmtBRLHtml(v) : fmtBRL(v)}</span>`;
const dataBR = (iso) => { const [, mm, dd] = iso.split("-"); return `${dd}/${mm}`; };

function patrimonioHtml(total, renda, valorizacao, serie) {
  const pct = total ? renda / total : 0;
  let curva = "";
  if (serie.length > 1) {
    const W = 350, H = 70, min = Math.min(...serie), span = (Math.max(...serie) - min) || 1;
    const pts = serie.map((v, i) => [(i / (serie.length - 1)) * W, 6 + (1 - (v - min) / span) * (H - 14)]);
    const d = curvaPath(pts);
    curva = `<svg class="hj-curva" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="hjArea" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--color-positivo)" stop-opacity=".2"/><stop offset="1" stop-color="var(--color-positivo)" stop-opacity="0"/></linearGradient></defs>
      <path d="${d} L${W} ${H} L0 ${H} Z" fill="url(#hjArea)"/>
      <path d="${d}" fill="none" stroke="var(--color-positivo)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }
  const sinal = (v) => `${v >= 0 ? "+" : "−"}${fmtBRL(Math.abs(v))}`;
  const cor = (v) => (v >= 0 ? "pos" : "neg");
  return `<button class="hj-patri hj-toque" type="button" data-ir-tela="investimentos">
    <span class="hj-rot">Patrimônio investido ${SETA}</span>
    <span class="hj-patri-linha"><span class="hj-num hj-num-xg privacy-value">${fmtBRLHtml(total)}</span>${total ? `<span class="hj-selo ${cor(renda)}">${renda >= 0 ? "▲" : "▼"} ${fmtPct(Math.abs(pct))}</span>` : ""}</span>
    ${curva}
    <span class="hj-sub"><span class="${cor(renda)} privacy-value">${sinal(renda)}</span> de renda no mês${valorizacao ? ` · <span class="${cor(valorizacao)} privacy-value">${sinal(valorizacao)}</span> de valorização` : ""}</span>
  </button>`;
}

// Só o que pede uma decisão e tem data: investimento vencendo, garantia/seguro/
// arrependimento do Inventário e DARF a recolher. Conta a pagar NÃO entra — mora
// em "Próximos dias", com o botão de pagar ao lado. Dispensar grava no mesmo
// notificacoes_lidas do sino, então vale nos dois lugares.
function avisosHtml(notifs, apuracao, hoje) {
  const itens = [];
  for (const n of notifs) {
    if (n.tipo === "conta") continue;
    const quando = n.dias < 0 ? `venceu ${dataBR(n.data)}` : n.dias === 0 ? "hoje" : `${dataBR(n.data)} · em ${n.dias} ${n.dias === 1 ? "dia" : "dias"}`;
    if (n.tipo === "investimento") {
      itens.push({ chave: n.chave, cor: "var(--dado-tesouro, #d9b45c)", icone: "trending-up", titulo: `${n.titulo} vence`, sub: quando, tela: "investimentos" });
    } else if (n.tipo === "inventario") {
      itens.push({ chave: n.chave, cor: "var(--color-accent-3)", icone: "package", titulo: n.titulo, sub: `acaba ${quando}`, tela: "inventario" });
    }
  }
  const limite = new Date(hoje); limite.setDate(limite.getDate() + 45);
  for (const d of apuracao?.meses || []) {
    const venc = new Date(`${d.vencimento}T00:00:00`);
    if (!d.darf || venc < hoje || venc > limite) continue;
    itens.push({ cor: "var(--color-negativo)", icone: "alert-triangle", titulo: `DARF de ${String(d.mes).toLowerCase()}`, sub: `${pv(d.darf)} · vence ${dataBR(d.vencimento)}`, tela: "investimentos" });
  }
  if (!itens.length) return "";
  return `<section class="hj-avisos" id="hjAvisos">
    <div class="hj-avisos-h"><span>Pede atenção</span><span class="hj-cont" id="hjAvisosN">${itens.length}</span></div>
    ${itens.map((a) => `<div class="hj-av" style="--av:${a.cor}">
      <span class="hj-av-ico">${icon(a.icone, { size: 17 })}</span>
      <div class="hj-av-meio"><b>${escapeHtml(a.titulo)}</b><span>${a.sub}</span></div>
      <button class="hj-av-ok" type="button" data-ir-tela="${a.tela}">Ver</button>
      ${a.chave ? `<button class="hj-av-x" type="button" data-dispensar="${escapeHtml(a.chave)}" aria-label="Dispensar">${icon("x", { size: 14 })}</button>` : ""}
    </div>`).join("")}
  </section>`;
}

const PARTES_MES = [
  ["boletos", "Contas", "var(--dado-contas, var(--color-negativo))", "movimentos?f=conta"],
  ["cartao", "Cartão", "var(--dado-cartao, var(--color-accent-2))", "movimentos?f=cartao"],
  ["assinaturas", "Assinaturas", "var(--dado-assinaturas, var(--color-accent-3))", "movimentos?f=assin"],
];

function mesHtml(row) {
  const valor = (k) => (k === "cartao" ? row.cartao + (row.parcelamentos_mes || 0) : row[k]);
  const sobra = row.entradas - row.saidas;
  const partes = [...PARTES_MES.map(([k, n, c, t]) => [n, valor(k), c, t]), ["Sobra", sobra, "var(--dado-sobra, var(--color-positivo))", null]].filter(([, v]) => v > 0);
  const nota = row.entradas ? `${Math.round((row.saidas / row.entradas) * 100)}% do que entrou já saiu` : "Sem entradas no mês";
  const num = (rot, v, cls, tela) => `<button class="hj-toque" type="button" data-ir-tela="${tela}"><span class="hj-rot">${rot} ${SETA}</span><b class="hj-num ${cls} privacy-value">${fmtBRL(v).replace("R$\u00a0", "")}</b></button>`;
  return `<section class="hj-bloco">
    <div class="hj-bloco-h"><h4>${escapeHtml(row.mes)}</h4><span class="hj-rot">${nota}</span></div>
    <div class="hj-tres">
      ${num("Entrou", row.entradas, "pos", "movimentos?f=entrada")}
      ${num("Saiu", row.saidas, "neg", "movimentos?f=saida")}
      ${num("Sobrou", sobra, "", "movimentos")}
    </div>
    ${partes.length ? `<div class="hj-barra" aria-hidden="true">${partes.map(([, v, c]) => `<i style="flex:${v} 0 0;background:${c}"></i>`).join("")}</div>
    <div class="hj-legenda" role="group" aria-label="Partes do mês">${partes.map(([n, v, c, t]) =>
      `<button type="button" aria-pressed="false" data-parte="${escapeHtml(n)}" data-valor="${v}" data-tela="${t || ""}"><i style="background:${c}"></i>${n}</button>`).join("")}</div>
    <div class="hj-leg-val" id="hjLegVal">Toque numa parte pra ver o valor</div>` : ""}
  </section>`;
}

// A fatura do MÊS por banco (getFaturaDoMes: o mesmo cálculo da tela do Cartão,
// assinaturas no cartão e parcelas incluídas, estorno abatendo). Parcela não tem
// banco gravado e vai pra uma linha própria.
function faturaHtml(itens) {
  if (!itens.length) return "";
  const porBanco = new Map();
  for (const i of itens) {
    const nome = i.kind === "parcela" ? "Parcelas" : i.banco || "Sem banco";
    porBanco.set(nome, (porBanco.get(nome) || 0) + i.valor);
  }
  const total = [...porBanco.values()].reduce((a, v) => a + v, 0);
  const bancos = [...porBanco.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const cor = (n) => (n === "Parcelas" || n === "Sem banco" ? "var(--txt-3, #6f6c65)" : corDoBanco(n));
  return `<button class="hj-bloco hj-toque" type="button" data-ir-tela="cartao">
    <span class="hj-bloco-h"><h4>Fatura do cartão ${SETA}</h4><span class="hj-rot">${bancos.length} ${bancos.length === 1 ? "origem" : "origens"}</span></span>
    <span class="hj-num hj-num-g privacy-value">${fmtBRLHtml(total)}</span>
    <span class="hj-barra" aria-hidden="true">${bancos.map(([n, v]) => `<i style="flex:${v} 0 0;background:${cor(n)}"></i>`).join("")}</span>
    <span class="hj-linhas">${bancos.map(([n, v]) => `<span class="hj-linha"><i style="background:${cor(n)}"></i><span>${escapeHtml(n)}</span><b class="privacy-value">${fmtBRL(v)}</b></span>`).join("")}</span>
  </button>`;
}

function assinaturasHtml(lancamentos, doAno, m, hoje, pausadas) {
  const doMes = lancamentos.filter((l) => l.tipo === "assinatura" && !l.cancelado);
  const resumo = resumoAssinaturas(doAno.filter((l) => l.tipo === "assinatura" && !l.cancelado), pausadas);
  const vivas = [...resumo.mensais, ...resumo.recorrentes];
  if (!vivas.length && !doMes.length) return "";
  const noMes = (l) => l.valor / (l.periodicidade === "anual" ? 12 : l.periodicidade === "bienal" ? 24 : 1);
  const maiores = [...vivas].sort((a, b) => noMes(b) - noMes(a));
  const cobrado = doMes.reduce((a, l) => a + (l.valor || 0), 0);
  const prox = hoje
    ? doMes.filter((l) => !l.pago && (l.dia_vencimento || 0) >= hoje.getDate()).sort((a, b) => a.dia_vencimento - b.dia_vencimento)[0]
    : null;
  // Um ícone por marca: duas cobranças do mesmo serviço (ou duas da Google) desenhavam o mesmo logo lado a lado.
  const icones = [...new Set(maiores.map((l) => badgeHtml(l.descricao, 30)))];
  const resto = icones.length - 4;
  // O número grande é o MESMO da tela de Assinaturas (por mês, anuais ÷ 12); o que de
  // fato caiu neste mês vem embaixo, com nome, porque renovação anual o faz pular.
  const diferente = Math.abs(cobrado - resumo.porMes) >= 0.5;
  return `<button class="hj-bloco hj-toque" type="button" data-ir-tela="assinaturas">
    <span class="hj-bloco-h"><h4>Assinaturas ${SETA}</h4><span class="hj-rot">${vivas.length} ativas</span></span>
    <span class="hj-resumo">
      <span><span class="hj-num hj-num-g privacy-value">${fmtBRLHtml(resumo.porMes)}</span><span class="hj-rot">por mês${diferente ? ` · <span class="privacy-value">${fmtBRL(cobrado)}</span> cobrados em ${escapeHtml(m.nome.toLowerCase())}` : ""}</span></span>
      <span class="hj-pilha">${icones.slice(0, 4).join("")}${resto > 0 ? `<span class="hj-pilha-mais">+${resto}</span>` : ""}</span>
    </span>
    ${prox ? `<span class="hj-prox">${badgeHtml(prox.descricao, 22)}<span>Próxima: <b>${escapeHtml(prox.descricao)}</b>, dia ${prox.dia_vencimento}</span><b class="privacy-value">${fmtBRL(prox.valor)}</b></span>` : ""}
  </button>`;
}

function ondeFoiHtml(row, anterior) {
  const cats = Object.entries(row.por_categoria || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!cats.length) return "";
  const top = cats.slice(0, 3), max = top[0][1];
  const antes = anterior?.por_categoria || {};
  const variacao = (c, v) => {
    const a = antes[c];
    if (!a) return `<em>—</em>`;
    const d = (v - a) / a;
    if (Math.abs(d) < 0.03) return `<em>igual</em>`;
    return `<em class="${d > 0 ? "neg" : "pos"}">${d > 0 ? "▲" : "▼"} ${fmtPct(Math.abs(d)).replace(/,\d+/, "")}</em>`;
  };
  const soma = top.reduce((a, [, v]) => a + v, 0);
  return `<button class="hj-bloco hj-toque" type="button" data-ir-tela="pagamentos">
    <span class="hj-bloco-h"><h4>Onde foi o dinheiro ${SETA}</h4><span class="hj-rot">${anterior ? `vs. ${escapeHtml(anterior.mes.toLowerCase())}` : ""}</span></span>
    ${top.map(([c, v]) => `<span class="hj-cat"><span>${escapeHtml(c)}</span><b class="privacy-value">${fmtBRL(v)}</b>${variacao(c, v)}<span class="hj-cat-b"><i style="width:${(v / max) * 100}%"></i></span></span>`).join("")}
    ${row.saidas ? `<span class="hj-rot hj-pe">${top.length === 1 ? "Ela é" : `Essas ${top.length} são`} ${fmtPct(soma / row.saidas).replace(/,\d+/, "")} do que saiu</span>` : ""}
  </button>`;
}

// Fotos e garantia, sem valor: o card responde "o que tenho e o que ainda está coberto".
// Primeiro o que está na garantia (o que acaba antes vem antes), depois o resto com foto.
function inventarioHtml(itens) {
  const emCasa = itens.filter((e) => !e.fora_de_casa);
  const fotoDe = (e) => { const a = (e.anexos || []).find((x) => x.tipo === "foto"); return a ? `/api/anexos/${a.id}` : e.foto_url || null; };
  const naGarantia = emCasa.filter((e) => e.garantia?.ativa).sort((a, b) => a.garantia.dias_restantes - b.garantia.dias_restantes);
  const resto = emCasa.filter((e) => !e.garantia?.ativa).sort((a, b) => !!fotoDe(b) - !!fotoDe(a) || (b.valor || 0) - (a.valor || 0));
  const mostrar = [...naGarantia, ...resto].slice(0, 8);
  const garantia = (e) => {
    const g = e.garantia;
    if (!g) return `<small>sem garantia</small>`;
    if (!g.ativa) return `<small>garantia acabou</small>`;
    const d = g.dias_restantes;
    const txt = d <= 31 ? `acaba em ${d} ${d === 1 ? "dia" : "dias"}` : `até ${dataBR(g.fim)}`;
    return `<small class="${d <= 31 ? "hj-inv-alerta" : "hj-inv-ok"}">${icon("shield", { size: 11 })}${txt}</small>`;
  };
  const tile = (e) => {
    const f = fotoDe(e);
    return `<span class="hj-inv-item"><span class="hj-inv-foto">${badgeHtml(e.item, 34)}${f ? `<img src="${escapeHtml(f)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span><b>${escapeHtml(e.item)}</b>${garantia(e)}</span>`;
  };
  return `<section class="hj-bloco hj-toque" role="button" tabindex="0" data-ir-tela="inventario">
    <div class="hj-bloco-h"><h4>Inventário ${SETA}</h4><span class="hj-rot">${emCasa.length} ${emCasa.length === 1 ? "item" : "itens"} · ${naGarantia.length} na garantia</span></div>
    ${emCasa.length ? `<div class="hj-inv">${mostrar.map(tile).join("")}</div>`
    : `<div class="hj-rot">Guarde aqui o que tem em casa: nota fiscal, garantia e seguro de cada coisa.</div>`}
    <button class="hj-add" type="button" id="hjAddItem">${icon("plus", { size: 16 })}Adicionar item</button>
  </section>`;
}

// Uma semana em volta de hoje, com um ponto por conta que vence no dia, e embaixo
// as atrasadas e as próximas. Fora do mês corrente vira só a lista do que está aberto.
function proximosDiasHtml(contas, m, hoje) {
  const venceEm = (c) => (c.dia_vencimento ? new Date(m.ano, m.ordem - 1, c.dia_vencimento) : null);
  const atrasadas = hoje ? contas.filter((c) => venceEm(c) && venceEm(c) < hoje) : [];
  const somaAtras = atrasadas.reduce((a, c) => a + c.valor, 0);
  let faixa = "";
  if (hoje) {
    const dias = [];
    for (let k = -3; k <= 3; k++) { const d = new Date(hoje); d.setDate(d.getDate() + k); dias.push(d); }
    const nomes = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
    faixa = `<div class="hj-dias">${dias.map((d) => {
      const n = contas.filter((c) => venceEm(c)?.getTime() === d.getTime()).length;
      return `<span class="hj-dia${d.getTime() === hoje.getTime() ? " hoje" : ""}"><small>${nomes[d.getDay()]}</small><b>${d.getDate()}</b><i>${"<em></em>".repeat(Math.min(n, 3))}</i></span>`;
    }).join("")}</div>`;
  }
  const quando = (c) => {
    const d = venceEm(c);
    if (!d || !hoje) return dueLabel(c, m);
    const k = Math.round((d - hoje) / 864e5);
    if (k < 0) return `<span class="neg">venceu dia ${c.dia_vencimento}</span>`;
    return k === 0 ? "hoje" : k === 1 ? "amanhã" : `dia ${c.dia_vencimento} · em ${k} dias`;
  };
  return `<section class="hj-bloco">
    <div class="hj-bloco-h"><h4>${hoje ? "Próximos dias" : "Contas em aberto"}</h4>${atrasadas.length ? `<span class="hj-selo neg">${atrasadas.length} ${atrasadas.length === 1 ? "atrasada" : "atrasadas"} · ${pv(somaAtras)}</span>` : ""}</div>
    ${faixa}
    ${contas.length ? contas.slice(0, VENCENDO_MAX).map((c) => `<div class="vence hj-conta">
      <div class="vence-meio"><div class="vence-tit">${escapeHtml(c.descricao)}</div><div class="vence-sub">${quando(c)}</div></div>
      <div class="vence-val privacy-value">${fmtBRL(c.valor)}</div>
      <button class="check" type="button" data-pagar="${c.id}" aria-pressed="false" aria-label="Marcar ${escapeHtml(c.descricao)} como paga">${CHECK}</button>
    </div>`).join("") : `<div class="hj-rot">Nenhuma conta em aberto em ${escapeHtml(m.nome)}.</div>`}
    ${contas.length ? `<button class="hj-ver" type="button" data-ir-tela="pagamentos">Ver ${contas.length === 1 ? "a conta" : `as ${contas.length} contas`} do mês</button>` : ""}
  </section>`;
}

function bindHoje(scroll, row) {
  // A legenda mostra o valor só quando pedido, e oferece o atalho pro extrato daquela parte.
  const leg = scroll.querySelectorAll(".hj-legenda button");
  leg.forEach((b) => b.addEventListener("click", () => {
    const on = b.getAttribute("aria-pressed") !== "true";
    leg.forEach((x) => x.setAttribute("aria-pressed", String(on && x === b)));
    const v = Number(b.dataset.valor);
    const alvo = scroll.querySelector("#hjLegVal");
    alvo.innerHTML = on
      ? `${escapeHtml(b.dataset.parte)}: <b>${pv(v)} · ${fmtPct(row.entradas ? v / row.entradas : 0).replace(/,\d+/, "")} do que entrou</b>${b.dataset.tela ? ` <button type="button" class="hj-leg-ir" data-ir-tela="${b.dataset.tela}">ver ›</button>` : ""}`
      : "Toque numa parte pra ver o valor";
    alvo.querySelector("[data-ir-tela]")?.addEventListener("click", (e) => navigate(e.currentTarget.dataset.irTela));
  }));
  scroll.querySelectorAll("[data-dispensar]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const linha = b.closest(".hj-av");
    linha.classList.add("saindo");
    try { await post("/api/notificacoes/lida", { chave: b.dataset.dispensar }); }
    catch (err) { linha.classList.remove("saindo"); toast(err.message, true); return; }
    setTimeout(() => {
      linha.remove();
      const resto = scroll.querySelectorAll(".hj-av").length;
      if (resto) scroll.querySelector("#hjAvisosN").textContent = resto;
      else scroll.querySelector("#hjAvisos")?.remove();
    }, 220);
  }));
  // O card do Inventário é um "botão" com um botão dentro: o de adicionar não pode
  // deixar o clique subir e navegar.
  scroll.querySelector("#hjAddItem")?.addEventListener("click", (e) => {
    e.stopPropagation();
    openEquipModal(null, () => navigate("inventario"), e.currentTarget);
  });
  scroll.querySelectorAll("[data-pagar]").forEach((b) => b.addEventListener("click", (e) => e.stopPropagation()));
}





// Atalhos do PJ (o PF trocou a fileira pelos próprios cards da tela Hoje).
function atalhosHtml() {
  const telas = [["entradas", "Faturamento"], ["pagamentos", "Despesas"], ["cartao", "Cartão"], ["notas", "Notas"], ["salario", "Salário"], ["das", "DAS"]];
  return `<div class="filtros atalhos" role="group" aria-label="Ir para">${telas.map(([v, l]) => `<button type="button" data-ir-tela="${v}">${l}</button>`).join("")}</div>`;
}

// Lembrete curto de backup: o aviso completo mora no topo de Configurações, que
// ninguém abre por acaso. Aparece sem backup ou com mais de 30 dias; "×" cala por 7.
const BACKUP_DISPENSADO = "backup.lembrete.dispensado";
function lembreteBackupHtml(ultimo) {
  const dias = ultimo ? Math.round((new Date() - new Date(ultimo + "T12:00")) / 864e5) : null;
  if (dias != null && dias <= 30) return "";
  if (Date.now() - Number(localStorage.getItem(BACKUP_DISPENSADO) || 0) < 7 * 864e5) return "";
  return `<div class="lembrete-backup" role="button" tabindex="0" data-ir-tela="configuracoes">
    ${icon("alert-triangle", { size: 20, color: "currentColor", strokeWidth: 2.2 })}
    <span><b>${dias == null ? "Você ainda não tem backup" : `Último backup há ${dias} dias`}</b>
      Se perder o celular, perde tudo. Toque pra baixar.</span>
    <button type="button" data-dispensar-backup aria-label="Lembrar depois">${icon("x", { size: 16, color: "currentColor" })}</button>
  </div>`;
}

function bindIrTela(scroll) {
  scroll.querySelectorAll("[data-ir-tela]").forEach((b) => b.addEventListener("click", () => navigate(b.dataset.irTela)));
}

// As opções do antigo "+": cada botão abre a folha de lançamento já no tipo certo.
function acoesHome() {
  const lancar = (label, nome, tipo) => ({ label, icon: nome, onClick: (b) => abrirNovoLancamento({ tipo, origem: b }) });
  if (EH_PJ) {
    return [
      { label: "Nota fiscal", icon: "file-text", onClick: (b) => openNota(null, () => renderDashboard(), b) },
      lancar("Despesa", "calendar", "boleto"),
      lancar("Assinatura", "repeat", "assinatura"),
      lancar("Cartão", "credit-card", "cartao"),
      { label: "Pagar salário", icon: "wallet", onClick: () => openTransferirPf(() => renderDashboard()) },
      { label: "Importar fatura", icon: "upload", onClick: () => navigate("cartao", { importar: 1 }) },
    ];
  }
  return [
    lancar("Entrada", "arrow-down-circle", "entrada"),
    lancar("Saída", "credit-card", "cartao"),
    lancar("Pagamento", "calendar", "boleto"),
    lancar("Assinatura", "repeat", "assinatura"),
    // A folha só teria um botão levando ao formulário: vai direto.
    { label: "Investimento", icon: "trending-up", onClick: () => openAtivoModal(null, () => navigate("investimentos")) },
    { label: "Importar fatura", icon: "upload", onClick: () => navigate("cartao", { importar: 1 }) },
  ];
}


// O espelho de "Para onde foi": renda ATIVA (o que entrou por trabalho, as entradas
// do mês) e PASSIVA (o que o dinheiro rendeu sozinho), esta separada por origem. A
// valorização da renda variável vai à parte: é preço de mercado, não dinheiro que
// entrou, e somá-la faria um mês ruim de bolsa "tirar" renda.
function deOndeVeioCard(row) {
  const rt = row.renda_por_tipo || {};
  const partes = [
    ["Trabalho (ativa)", row.entradas, "var(--dado-sobra, var(--color-positivo))"],
    ["Renda fixa", rt.renda_fixa || 0, "var(--dado-cartao, var(--color-accent-2))"],
    ["Fundos", rt.fundo || 0, "var(--dado-assinaturas, var(--color-accent-3))"],
    ["Proventos (RV)", rt.renda_variavel || 0, "var(--color-accent-3, var(--color-accent-400))"],
  ].filter(([, v]) => v);
  if (!partes.length) return "";
  const passiva = (rt.renda_fixa || 0) + (rt.fundo || 0) + (rt.renda_variavel || 0);
  const total = row.entradas + passiva;
  const val = row.valorizacao || 0;
  const linha = (rot, v, cor) => `<div class="at-linha"><span>${rot}</span><b class="privacy-value"${cor ? ` style="color:${cor}"` : ""}>${v}</b></div>`;
  return `<div class="card elev-sm bloco">
    <div class="bloco-h"><h4>De onde veio</h4><span style="font-size:12.5px;color:var(--color-neutral-400)">${total > 0 ? `${fmtPct(passiva / total)} passiva` : ""}</span></div>
    <div class="pilulas">${partes.filter(([, v]) => v > 0).map(([, v, c]) => `<i style="flex:${v} 0 0;background:${c}"></i>`).join("")}</div>
    <div class="leg">${partes.map(([n, v, c]) => `<div><i style="background:${c}"></i>${n}<b class="privacy-value">${fmtBRL(v)}</b></div>`).join("")}</div>
    <div class="at-pe" style="margin-top:12px">
      ${linha("Renda ativa", fmtBRL(row.entradas))}
      ${linha("Renda passiva <small style=\"color:var(--color-neutral-500)\">(juros, cotas, proventos)</small>", fmtBRL(passiva))}
      ${val ? linha("Valorização RV <small style=\"color:var(--color-neutral-500)\">(não realizada)</small>", `${val > 0 ? "▲" : "▼"} ${fmtBRL(Math.abs(val))}`, val > 0 ? "var(--color-positivo)" : "var(--color-negativo)") : ""}
    </div>
  </div>`;
}


const VENCENDO_MAX = 4;
const CHECK = `<span><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>`;


// Marca direto na lista, sem redesenhar a tela (a rolagem não salta, e tocar de novo
// desfaz). Se a gravação falhar, a linha volta ao que era.
function bindChecks(scroll) {
  scroll.querySelectorAll("[data-pagar]").forEach((b) => b.addEventListener("click", async () => {
    const pago = b.getAttribute("aria-pressed") !== "true";
    const pintar = (v) => { b.setAttribute("aria-pressed", String(v)); b.closest(".vence").classList.toggle("pago", v); };
    pintar(pago);
    try { await put(`/api/lancamentos/${b.dataset.pagar}`, { pago: pago ? 1 : 0 }); }
    catch (e) { pintar(!pago); toast(e.message, true); }
  }));
}

function entradasSaidasCard(rows, selId) {
  const W = 358, H = 170, TOPO = 46, BASE = 158, n = rows.length;
  const vals = rows.flatMap((r) => [r.entradas, r.saidas]);
  const max = Math.max(...vals), min = Math.min(...vals), span = (max - min) || 1;
  const x = (i) => 14 + i * ((W - 28) / (n - 1));
  const y = (v) => TOPO + ((max - v) / span) * (BASE - TOPO);
  const sel = Math.max(0, rows.findIndex((r) => r.month_id === selId));
  const r = rows[sel], sx = x(sel), bw = 112, bx = Math.min(W - bw, Math.max(0, sx - bw / 2));
  const dE = curvaPath(rows.map((q, i) => [x(i), y(q.entradas)]));
  const dS = curvaPath(rows.map((q, i) => [x(i), y(q.saidas)]));
  const sobra = r.entradas - r.saidas;
  return `<div class="bloco-h" style="flex-direction:column;align-items:flex-start;gap:4px">
      <h4>Entradas e saídas</h4>
      <div class="graf-leg"><span><i style="background:var(--color-accent)"></i>Entradas <span class="privacy-value">${fmtBRL(r.entradas)}</span></span><span><i style="background:var(--color-accent-2)"></i>Saídas <span class="privacy-value">${fmtBRL(r.saidas)}</span></span></div>
    </div>
    <svg class="graf" viewBox="0 0 ${W} ${H}" role="img" aria-label="Entradas e saídas dos últimos ${n} meses">
      <defs><linearGradient id="esArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--color-accent)" stop-opacity=".26"/><stop offset="1" stop-color="var(--color-accent)" stop-opacity="0"/></linearGradient>
      <linearGradient id="esFaixa" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".14"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
      <rect x="${sx - 13}" y="34" width="26" height="${H - 34}" fill="url(#esFaixa)"/>
      <path d="${dE} L${x(n - 1)} ${H} L${x(0)} ${H} Z" fill="url(#esArea)"/>
      <path d="${dS}" fill="none" stroke="var(--color-accent-2)" stroke-width="2"/>
      <path d="${dE}" fill="none" stroke="var(--color-accent)" stroke-width="2"/>
      <circle cx="${sx}" cy="${y(r.entradas)}" r="7" fill="var(--color-accent)" opacity=".28"/><circle cx="${sx}" cy="${y(r.entradas)}" r="3.5" fill="#fff"/>
      <circle cx="${sx}" cy="${y(r.saidas)}" r="3.5" fill="var(--color-accent-2)"/>
      <rect x="${bx}" y="2" width="${bw}" height="30" rx="15" fill="var(--color-accent)"/>
      <text class="privacy-value" x="${bx + bw / 2}" y="22" text-anchor="middle" font-size="13" font-weight="700" fill="var(--color-on-accent)">${sobra > 0 ? "+" : ""}${fmtBRL(sobra)}</text>
    </svg>
    <div class="meses" role="group" aria-label="Mês do gráfico">${rows.map((q) => `<button type="button" data-mes="${q.month_id}" aria-pressed="${q.month_id === r.month_id}">${escapeHtml(q.mes.slice(0, 3))}</button>`).join("")}</div>`;
}

function saldoLinhaCard(rows, titulo) {
  if (rows.length < 2) {
    return `<div class="card elev-sm" style="margin-bottom:14px"><div class="card-kicker">${escapeHtml(titulo)}</div>${emptyState("trending-up", "Sem histórico suficiente ainda")}</div>`;
  }
  // Refeito com eixos. A versão anterior desenhava só o traço, sem nenhum número
  // no gráfico: dava pra ver que subia ou descia, não quanto. Agora o eixo Y traz
  // três referências (topo, meio, base) e o X traz mês/ano, então cada ponto é
  // legível sozinho.
  const values = rows.map((r) => r.saldo);
  const brutoMax = Math.max(...values);
  const brutoMin = Math.min(...values, 0); // o zero sempre entra: saldo negativo
                                           // precisa ser visível como negativo
  // Folga de 8% em cima e embaixo pra linha não encostar na borda do quadro.
  const span = (brutoMax - brutoMin) || 1;
  const max = brutoMax + span * 0.08;
  const min = brutoMin - span * 0.08;

  const W = 320, H = 152;
  const ESQ = 52, DIR = 8, TOPO = 10, BASE = 24; // gutter esquerdo = rótulos do Y
  const larg = W - ESQ - DIR, alt = H - TOPO - BASE;
  const px = (i) => ESQ + (i * larg) / (rows.length - 1);
  const py = (v) => TOPO + alt - ((v - min) / (max - min)) * alt;

  const pts = values.map((v, i) => ({ x: +px(i).toFixed(1), y: +py(v).toFixed(1) }));
  const line = pts.map((p) => `${p.x},${p.y}`).join(" ");
  const area = `${ESQ},${TOPO + alt} ${line} ${(ESQ + larg).toFixed(1)},${TOPO + alt}`;
  const last = pts[pts.length - 1];
  const lastRow = rows[rows.length - 1];

  // Três linhas de grade com o valor escrito à esquerda. O zero entra como quarta
  // quando há saldo negativo — é a referência que mais importa nesse caso.
  const marcas = [max, (max + min) / 2, min];
  if (min < 0 && max > 0) marcas.push(0);

  // Um rótulo a cada 3 meses: com 12 pontos em 320 de largura, todos escritos
  // viram um borrão.
  const passo = Math.ceil(rows.length / 4);

  return `<div class="card elev-sm" style="margin-bottom:14px">
    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px">
      <div class="card-kicker">${escapeHtml(titulo)}</div>
      <div class="privacy-value" style="font:700 14px var(--font-heading);color:${lastRow.saldo >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"}">${fmtBRL(lastRow.saldo)}</div>
    </div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="margin-top:6px;overflow:visible">
      <defs><linearGradient id="saldoFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--color-accent-400)" stop-opacity="0.3"></stop>
        <stop offset="100%" stop-color="var(--color-accent-400)" stop-opacity="0"></stop>
      </linearGradient></defs>
      ${marcas.map((v) => {
        const y = +py(v).toFixed(1);
        const zero = v === 0;
        return `<line x1="${ESQ}" y1="${y}" x2="${W - DIR}" y2="${y}" stroke="${zero ? "var(--color-neutral-500)" : "var(--color-divider)"}" stroke-width="1" ${zero ? "" : 'stroke-dasharray="2 4"'}></line>
          <text class="privacy-value" x="${ESQ - 8}" y="${y + 3.5}" text-anchor="end" font-size="9.5" fill="var(--color-neutral-500)">${escapeHtml(fmtCurto(v))}</text>`;
      }).join("")}
      <polygon points="${area}" fill="url(#saldoFill)"></polygon>
      <polyline pathLength="1" points="${line}" fill="none" stroke="var(--color-accent-400)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
      ${pts.slice(0, -1).map((p) => `<circle cx="${p.x}" cy="${p.y}" r="2.5" fill="var(--color-accent-400)"></circle>`).join("")}
      <circle cx="${last.x}" cy="${last.y}" r="4.5" fill="var(--color-accent-400)" stroke="var(--color-neutral-900)" stroke-width="2"></circle>
      ${rows.map((r, i) => ((i % passo === 0 && rows.length - 1 - i >= 2) || i === rows.length - 1)
        ? `<text x="${px(i).toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="9" fill="var(--color-neutral-600)">${r.mes.slice(0, 3)}/${String(r.ano).slice(2)}</text>`
        : "").join("")}
    </svg>
  </div>`;
}

function gastosCategoriaCard(mapa, titulo) {
  // Recebe {categoria: valor} já somado (do /api/dashboard) em vez de uma lista
  // de itens pra agrupar aqui: no ano são doze meses de lançamentos, e agrupar
  // isso no navegador significaria baixar todos eles.
  const entradas = Object.entries(mapa || {}).filter(([, v]) => v > 0);
  const total = entradas.reduce((a, [, v]) => a + v, 0);
  if (!total) {
    return `<div class="card elev-sm" style="margin-bottom:14px"><div class="card-kicker">${escapeHtml(titulo)}</div>${emptyState(null, "Nenhum gasto registrado")}</div>`;
  }
  // "A categorizar" e "Sem categoria" não disputam as primeiras posições: não são
  // destino de gasto, são ausência de classificação. Com 11% do ano, "A categorizar"
  // aparecia em segundo lugar e empurrava pra fora do ranking uma categoria de
  // verdade, sem responder "onde o dinheiro foi".
  const SEM_CLASSE = ["a categorizar", "sem categoria"];
  const semClasse = entradas.filter(([n]) => SEM_CLASSE.includes(n.trim().toLowerCase()));
  const ranked = entradas
    .filter(([n]) => !SEM_CLASSE.includes(n.trim().toLowerCase()))
    .sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, 8);
  // O resto vira uma linha só: com muitas categorias, a cauda longa de 1% cada
  // empurra o card por meia tela sem dizer nada. As não classificadas entram aqui.
  const cauda = [...ranked.slice(8), ...semClasse];
  const resto = cauda.reduce((a, [, v]) => a + v, 0);
  // Fora do ranking, mas não escondido: diluído em "Outras", o valor sem
  // classificação vira invisível, e ele é o único item do card sobre o qual dá
  // pra AGIR — categorizar. Fica no rodapé, discreto, sem disputar posição.
  const semClasseTotal = semClasse.reduce((a, [, v]) => a + v, 0);
  const linha = (name, valor) => {
    const pct = Math.round((valor / total) * 100);
    return `<div style="margin-top:9px">
      <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px"><span>${escapeHtml(name)}</span><span class="privacy-value" style="font-weight:700">${fmtBRL(valor)} · ${pct}%</span></div>
      <div style="height:6px;background:var(--color-neutral-700)"><div style="height:100%;background:var(--color-accent-500);width:${pct}%"></div></div>
    </div>`;
  };
  return `<div class="card elev-sm" style="margin-bottom:14px">
    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px">
      <div class="card-kicker">${escapeHtml(titulo)}</div>
      <div class="privacy-value" style="font:700 13px var(--font-heading);color:var(--color-neutral-400)">${fmtBRL(total)}</div>
    </div>
    ${top.map(([n, v]) => linha(n, v)).join("")}
    ${resto > 0 ? linha(`Outras ${cauda.length} ${cauda.length === 1 ? "categoria" : "categorias"}`, resto) : ""}
    ${semClasseTotal > 0 ? `<div class="privacy-value" style="margin-top:13px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);font-size:11.5px;color:var(--color-neutral-500)">
      <strong style="color:var(--color-neutral-400)">${fmtBRL(semClasseTotal)}</strong> ainda sem categoria · ${fmtPct(semClasseTotal / total)} do total
    </div>` : ""}
  </div>`;
}

// ---------------------------------------------------------------------------
// Ano
// Tudo abaixo trabalha sobre os 12 meses que /api/dashboard já devolve — nenhuma
// requisição nova foi acrescentada pra montar a seção do ano.
// ---------------------------------------------------------------------------

function resumoDoAno(meses, mesAtual) {
  const idxAtual = monthIndex(mesAtual);
  // Só até o mês selecionado: meses futuros vêm zerados do backend e, incluídos,
  // achatariam a média e desabariam a linha do gráfico até dezembro.
  const decorridos = meses.filter((r) => {
    const mm = getMonthById(r.month_id);
    return mm && monthIndex(mm) <= idxAtual;
  });
  // "Com movimento" e "decorridos" são coisas diferentes: um mês sem lançamento
  // nenhum não deve puxar a média pra baixo como se fosse um mês de saldo zero.
  const comMovimento = decorridos.filter((r) => r.entradas || r.saidas);
  const entradas = decorridos.reduce((a, r) => a + r.entradas, 0);
  const saidas = decorridos.reduce((a, r) => a + r.saidas, 0);
  const ordenados = [...comMovimento].sort((a, b) => b.saldo - a.saldo);

  // Gasto por categoria do ano = soma dos mapas mensais que o backend devolve.
  const porCategoria = {};
  for (const r of decorridos) {
    for (const [cat, v] of Object.entries(r.por_categoria || {})) {
      porCategoria[cat] = (porCategoria[cat] || 0) + v;
    }
  }

  return {
    entradas, saidas,
    saldo: entradas - saidas,
    mesesContados: comMovimento.length,
    media: comMovimento.length ? (entradas - saidas) / comMovimento.length : 0,
    melhor: ordenados[0] || null,
    pior: ordenados.length > 1 ? ordenados[ordenados.length - 1] : null,
    serie: decorridos.map((r) => ({ mes: r.mes, ano: r.ano, saldo: r.saldo })),
    porCategoria,
  };
}

function totaisDoAnoGrid(a) {
  return `<div class="card elev-sm" style="margin-bottom:12px">
    <div class="card-kicker">Acumulado do ano</div>
    <div class="privacy-value" style="font:800 30px var(--font-heading);color:${a.saldo >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"};margin-top:2px">${fmtBRL(a.saldo)}</div>
    <div style="display:flex;gap:18px;margin-top:10px">
      <div>
        <div class="stat-label">Entradas</div>
        <div class="privacy-value" style="font:700 15px var(--font-heading);color:var(--color-positivo)">${fmtBRL(a.entradas)}</div>
      </div>
      <div>
        <div class="stat-label">Saídas</div>
        <div class="privacy-value" style="font:700 15px var(--font-heading);color:var(--color-negativo)">${fmtBRL(a.saidas)}</div>
      </div>
      <div>
        <div class="stat-label">Média/mês</div>
        <div class="privacy-value" style="font:700 15px var(--font-heading);color:${a.media >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"}">${fmtBRL(a.media)}</div>
      </div>
    </div>
  </div>`;
}

function extremosDoAnoCard(a) {
  if (!a.melhor || !a.pior) return "";
  const linha = (rot, r, cor) => `<div class="row" style="padding-left:0;padding-right:0">
    <div style="flex:1">
      <div style="font:600 13.5px var(--font-body)">${escapeHtml(r.mes)}</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${rot}</div>
    </div>
    <div class="privacy-value" style="font:700 14px var(--font-heading);color:${cor}">${fmtBRL(r.saldo)}</div>
  </div>`;
  return `<div class="card elev-sm" style="margin-bottom:14px">
    <div class="card-kicker">Extremos de ${a.mesesContados} ${a.mesesContados === 1 ? "mês" : "meses"}</div>
    ${linha("melhor saldo", a.melhor, "var(--color-positivo)")}
    ${linha("pior saldo", a.pior, "var(--color-negativo)")}
  </div>`;
}


// ---- Dashboard da empresa (PJ) ----
// No mês e nos 12 meses que terminam nele: faturamento bruto (as entradas — cada
// nota emitida já é uma), DAS MEI pago, os outros gastos (saídas MENOS DAS e MENOS
// a retirada pra PF, que no CNPJ é distribuição de lucro e não custo) e o líquido
// = bruto − DAS − gastos.
async function pjContent(scroll, m) {
  const [atual, anterior, empresa, cf] = await Promise.all([
    getDashboard(state.year), getDashboard(state.year - 1).catch(() => ({ meses: [] })), get("/api/empresa"),
    get(`/api/pj/custo_fixo?month_id=${m.id}`).catch(() => null),
  ]);
  const fim = m.ano * 12 + m.ordem;
  const janela = [...anterior.meses, ...atual.meses].filter((r) => {
    const i = r.ano * 12 + r.ordem;
    return i > fim - 12 && i <= fim;
  });
  const somar = (rows) => {
    const bruto = rows.reduce((a, r) => a + r.entradas, 0);
    const retirado = rows.reduce((a, r) => a + (r.retiradas_pf || 0), 0);
    const das = rows.reduce((a, r) => a + (r.das_mei || 0), 0);
    // arredonda: saídas − retirada − DAS dá −0,0000001 e a tela mostrava "-R$ 0,00"
    const gastos = Math.round((rows.reduce((a, r) => a + r.saidas, 0) - retirado - das) * 100) / 100 + 0;
    return { bruto, das, gastos, liquido: bruto - das - gastos, retirado };
  };
  const doMes = somar(janela.filter((r) => r.month_id === m.id));
  const doPeriodo = somar(janela);
  const acoes = acoesHome();
  scroll.innerHTML = `
    ${monthSelectorHtml("dash")}
    ${pjHeroHtml(m, doMes)}
    ${acoesCardsHtml(acoes)}
    ${atalhosHtml()}
    ${reguaSalarioHtml(cf)}
    ${pjCard("Últimos 12 meses", doPeriodo)}
    <div class="secao-titulo">Empresa</div>
    ${empresaHtml(empresa)}
  `;
  bindMonthSelector(scroll, "dash", () => renderDashboard());
  bindAcoesCards(scroll, acoes);
  bindIrTela(scroll);
  bindEmpresa(scroll, () => renderDashboard());
}

// O mês na mesma linguagem do Início do PF: o número grande e, embaixo, de onde ele
// sai — faturou, menos DAS, menos o resto. Cada tile leva à tela de origem.
function pjHeroHtml(m, t) {
  const tile = (rot, v, cor, tela) => `<button class="card elev-sm grp-card" type="button" data-ir-tela="${tela}">
    <span class="tile-rot">${rot}</span><span class="tile-val privacy-value" style="color:${cor}">${fmtBRL(v)}</span></button>`;
  return `<div class="hero">
      <div class="hero-rot">Faturamento líquido · ${escapeHtml(m.nome)}</div>
      <div class="fig privacy-value" style="color:${t.liquido >= 0 ? "var(--color-text)" : "var(--color-negativo)"}">${fmtBRLHtml(t.liquido)}</div>
      ${t.retirado ? `<div class="chip privacy-value">${fmtBRL(t.retirado)} pago ao PF (fora dos gastos)</div>` : ""}
    </div>
    <div class="tiles tiles-3">
      ${tile("Faturou", t.bruto, "var(--color-positivo)", "entradas")}
      ${tile("DAS MEI", t.das, "var(--color-text)", "das")}
      ${tile("Outros gastos", t.gastos, "var(--color-negativo)", "pagamentos")}
    </div>`;
}

function pjCard(titulo, t) {
  const cor = t.liquido >= 0 ? "var(--color-positivo)" : "var(--color-negativo)";
  return `<div class="card elev-sm" style="margin-bottom:12px">
    <div class="card-kicker">${titulo}</div>
    <div style="font-size:12px;color:var(--color-neutral-400);margin-top:2px">Faturamento líquido</div>
    <div class="privacy-value" style="font:800 30px var(--font-heading);color:${cor}">${fmtBRL(t.liquido)}</div>
    <div class="stat-grid" style="margin-top:12px">
      <div><div class="stat-label">Faturamento bruto</div><div class="stat-value privacy-value">${fmtBRL(t.bruto)}</div></div>
      <div><div class="stat-label">DAS MEI</div><div class="stat-value privacy-value">${fmtBRL(t.das)}</div></div>
    </div>
    <div class="stat-grid" style="margin-top:10px">
      <div><div class="stat-label">Outros gastos</div><div class="stat-value privacy-value">${fmtBRL(t.gastos)}</div></div>
    </div>
    ${t.retirado ? `<div style="font-size:12px;color:var(--color-neutral-400);margin-top:10px">Transferido pra PF: <span class="privacy-value">${fmtBRL(t.retirado)}</span> (fora dos gastos)</div>` : ""}
  </div>`;
}
