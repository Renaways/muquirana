// Shared investment math used by both views/investimentos.js and
// views/dashboard.js, so "Total investido"/"rendimento" match everywhere they
// appear instead of drifting between a client-computed number in one screen
// and the raw backend aggregate in another.

import { groupColor } from "./groups.js";
import { fmtBRL } from "./format.js";

export function grupoOf(a) {
  if (a.tipo === "fundo") return "Fundos";
  if (a.tipo === "renda_variavel") return "Renda Variável";
  if ((a.categoria || "").toLowerCase().includes("tesouro")) return "Tesouro";
  const idx = (a.indexador || "").toUpperCase();
  if (idx === "CDI") return "CDI";
  if (idx === "IPCA") return "IPCA";
  return "Outros";
}

// RENDA do mês: o que o ativo paga — juros líquidos (renda fixa), variação líquida
// de cota (fundo) e proventos (renda variável). A valorização de preço da renda
// variável NÃO entra aqui: é valorizacaoMensalDe(). Gêmeo de renda_do_mes() em
// app.py — as duas definições precisam continuar iguais, é o que faz Dashboard,
// Investimentos, Busca e o assistente dizerem o mesmo número.
export function rendimentoMensalDe(a) {
  if (a.tipo === "renda_fixa") return a.rend_liquido || 0;
  if (a.tipo === "renda_variavel") return a.dividendos || 0;
  if (a.tipo === "fundo") return a.rendimento_liquido_mes || 0;
  return 0;
}

// VALORIZAÇÃO do mês: quanto o preço da renda variável andou entre o fechamento
// anterior e este, já sem compras e com vendas (valorizacao_mes, calculado em
// compute_ativo_mensal). Ganho não realizado — por isso fica separado da renda e
// fora da taxa da Simulação. Gêmeo de valorizacao_do_mes() em app.py.
export function valorizacaoMensalDe(a) {
  if (a.tipo === "renda_variavel") return a.valorizacao_mes || 0;
  return 0;
}

// Bruto e IR por trás do líquido de um ativo de renda fixa — o que a lista mostra
// como linha secundária, abaixo do líquido em destaque. Só existe quando há IR de
// verdade no mês: LCI/LCA (isentas) e mês sem rendimento ficam sem a linha, senão
// toda LCI ganharia um "IR 0%" que não diz nada. `estimada` = o app não tem a
// data de aplicação e contou o prazo a partir do primeiro mês com posição (um
// piso — o IR sai igual ou maior que o devido, ver inicio_do_ativo em app.py).
export function irInfo(a) {
  if (a.tipo !== "renda_fixa" || a.rend_bruto == null || !a.imposto) return null;
  return { bruto: a.rend_bruto, imposto: a.imposto, aliquota: a.aliquota_ir || 0, estimada: !!a.aliquota_estimada };
}

// Valorização/desvalorização de renda variável desde a compra (preço médio vs
// cotação atual) — distinto de rendimentoMensalDe (que pra renda variável só
// conta proventos/dividendos): isso é ganho/perda NÃO realizado, acumulado
// desde que a posição foi aberta, não um valor "do mês". Já vem calculado do
// backend (compute_ativo_mensal: investido/carteira/lp/rentab), só não estava
// sendo mostrado em lugar nenhum do front.
export function valorizacaoInfo(a) {
  if (a.tipo !== "renda_variavel" || !a.investido) return null;
  return { lp: a.lp || 0, rentab: a.rentab || 0 };
}

// Quanto o ativo vale no mês, e se esse número é o saldo de ABERTURA (o mês ainda
// não foi fechado) em vez do valor final — o que a lista marca com "início do mês".
//
// A decisão em si não mora mais aqui: `valor_efetivo` já chega do backend com o
// saldo rolado do mês anterior quando não há valor final lançado, `valor_estimado`
// diz se foi isso que aconteceu, e um ativo resgatado já chega zerado (ver
// compute_ativo_mensal / encerrado_month_id em app.py). Antes a regra era daqui, com
// `valor_inicio_manual` como único desempate entre "mês em aberto" e "resgate total"
// — e por isso a carteira sumia num mês sem valor de abertura digitado. Hoje
// "resgatado" é um estado explícito, gravado por Vender/Encerrar, e o zero voltou a
// significar só "ainda não preenchi".
//
// Gêmeo em Python: _valor_exibido_ativo() em app.py.
export function valorExibidoInfo(a) {
  return { valor: a.valor_efetivo || 0, fallback: !!a.valor_estimado };
}

// One pass over the month's computed ativo_mensal list -> everything the
// "Total investido" card, its rendimento line, and the portfolio donut need.
export function computeTotals(ativos) {
  let totalInvestido = 0;
  let totalRendimento = 0;
  let totalValorizacao = 0;
  const porGrupo = new Map();
  for (const a of ativos) {
    const valor = valorExibidoInfo(a).valor || 0;
    totalInvestido += valor;
    totalRendimento += rendimentoMensalDe(a);
    totalValorizacao += valorizacaoMensalDe(a);
    const g = grupoOf(a);
    porGrupo.set(g, (porGrupo.get(g) || 0) + valor);
  }
  const segments = [...porGrupo.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([name, valor]) => ({
      name, valor,
      pct: totalInvestido ? +((valor / totalInvestido) * 100).toFixed(1) : 0,
      color: groupColor(name),
    }));
  return { totalInvestido, totalRendimento, totalValorizacao, segments };
}

// "+R$ 1.234,56 de renda no mês" e, quando a renda variável mexeu de preço, uma
// segunda linha "▲ R$ 320,00 de valorização". Um só lugar porque o card do
// Dashboard e o cabeçalho de Investimentos mostram exatamente isso, e escrito
// duas vezes divergiria na primeira correção. `tamanho` é o font-size da linha
// principal, que difere entre os dois cards; a de valorização sai 1px menor.
const corDe = (v) => (v >= 0 ? "var(--color-positivo)" : "var(--color-negativo)");

export function linhaValorizacaoHtml(totalValorizacao, tamanho = 11) {
  if (!totalValorizacao) return "";
  return `<div class="privacy-value" style="font-size:${tamanho}px;color:${corDe(totalValorizacao)};margin-top:2px">${totalValorizacao >= 0 ? "▲" : "▼"} ${fmtBRL(Math.abs(totalValorizacao))} de valorização <span style="color:var(--color-neutral-500)">(renda variável, não realizada)</span></div>`;
}

export function linhasRendaHtml(totalRendimento, totalValorizacao, tamanho = 12) {
  const renda = `<div class="privacy-value" style="font-size:${tamanho}px;color:${corDe(totalRendimento)};margin-top:2px">${totalRendimento >= 0 ? "+" : ""}${fmtBRL(totalRendimento)} de renda no mês</div>`;
  return renda + linhaValorizacaoHtml(totalValorizacao, Math.max(tamanho - 1, 10));
}
