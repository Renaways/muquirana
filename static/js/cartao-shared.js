// Merges plain `lancamentos` (tipo='cartao') with active installment rows
// from `compras_vendas` (tipo='compra', parcelas>1) for a given month — the
// same "fatura do mês" the mockup's Cartão screen draws (see its installment
// badge: "parcela 3/4 · total da compra R$ 467,28"). Ported from the
// backend's own _parcelamentos_do_mes() window math (app.py) since no single
// endpoint returns this combined view; kept read-only/client-side so the
// backend contract doesn't need to change for it.

import { get } from "./api.js";
import { getMonthById, monthIndex } from "./months.js";

export async function getFaturaDoMes(monthId) {
  const [lancamentos, compras] = await Promise.all([
    get(`/api/lancamentos?month_id=${monthId}`),
    get(`/api/compras_vendas`),
  ]);
  // Assinatura cobrada NO CARTÃO conta na fatura — ela é uma cobrança do cartão como
  // qualquer outra, e o `tipo` separado existe pra ela ter tela própria (com
  // periodicidade e vencimento), não pra sumir de onde foi cobrada. O import da
  // fatura separa Netflix/Spotify/Adobe pra Assinaturas, e elas sumiam justamente da
  // fatura de onde acabaram de sair: em agosto/2026, R$ 734,59 de assinaturas contra
  // R$ 246,69 na tela — três quartos da fatura invisíveis. O Dashboard nunca teve
  // esse buraco (lá saídas = boletos + cartão + assinaturas); era só esta tela.
  //
  // O filtro é `banco` preenchido, e não "toda assinatura": só o import de fatura
  // grava essa coluna, então ela é a prova de que a cobrança veio de um cartão. Das
  // 145 assinaturas do banco real, 117 foram lançadas à mão e ninguém sabe se saem
  // do cartão, do débito automático ou de boleto — incluí-las seria inventar uma
  // fatura maior do que a real. Preencher o banco de uma delas é o que a traz pra cá.
  // Estorno também é do cartão: grava como entrada (é assim que o import o separa da
  // compra de mesmo valor), mas na fatura vale NEGATIVO — é crédito, não renda.
  const ehEstorno = (l) => l.tipo === "entrada" && l.categoria === "Estorno";
  const ehDoCartao = (l) => l.tipo === "cartao" || (l.tipo === "assinatura" && l.banco) || ehEstorno(l);
  const cartaoItems = lancamentos
    .filter((l) => ehDoCartao(l) && !l.cancelado)
    .map((l) => ({
      kind: "lancamento",
      id: l.id,
      descricao: l.descricao,
      categoria: l.categoria,
      valor: ehEstorno(l) ? -l.valor : l.valor,
      ehEstorno: ehEstorno(l),
      banco: l.banco,
      // A linha continua sendo editada em Assinaturas, não aqui: o popup do Cartão
      // não conhece periodicidade/vencimento, e salvar por ele apagaria o que faz a
      // assinatura se repetir sozinha (ver _gerar_fixos_do_mes em app.py).
      ehAssinatura: l.tipo === "assinatura",
      // Data em que a compra foi feita (ver lancamentos.data_compra em app.py) —
      // NULL na maioria do histórico, que é importado sem ela; a linha só omite o
      // pedaço nesse caso.
      dataCompra: l.data_compra,
      finalCartao: l.final_cartao,
    }));

  const mesAtual = getMonthById(monthId);
  const mesIdxAtual = mesAtual ? monthIndex(mesAtual) : null;
  const parcelaItems = [];
  if (mesIdxAtual !== null) {
    for (const c of compras) {
      if (c.tipo !== "compra" || !c.parcelas || c.parcelas <= 1) continue;
      const mesInicio = getMonthById(c.month_id);
      if (!mesInicio) continue;
      const inicioIdx = monthIndex(mesInicio);
      const fimIdx = inicioIdx + c.parcelas - 1;
      if (mesIdxAtual < inicioIdx || mesIdxAtual > fimIdx) continue;
      const valorTotal = (c.valor_unit || 0) * (c.qtd || 1);
      const valorParcela = valorTotal / c.parcelas;
      parcelaItems.push({
        kind: "parcela",
        id: c.id,
        descricao: c.item,
        categoria: c.categoria,
        valor: valorParcela,
        parcelaAtual: mesIdxAtual - inicioIdx + 1,
        parcelaTotal: c.parcelas,
        valorTotal,
        // Data da compra ORIGINAL, não desta parcela: a fatura repete a mesma data
        // em todo mês (ver inserir_compras_parceladas_importadas).
        dataCompra: c.data_compra,
        finalCartao: c.final_cartao,
      });
    }
  }
  return [...cartaoItems, ...parcelaItems];
}
