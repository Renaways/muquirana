// Formas de pagamento de um lançamento tipo='boleto' (aba "Pagamentos").
// Compartilhado entre o formulário de criação (views/addLancamento.js) e a
// edição/listagem (views/pagamentos.js), pra as duas telas nunca divergirem.
// A coluna lancamentos.forma_pagamento é nullable: linha antiga (criada antes
// da coluna existir) vem NULL e é tratada como "Boleto", o padrão histórico.
export const FORMAS_PAGAMENTO = ["Boleto", "Pix", "Dinheiro"];
export const FORMA_PADRAO = "Boleto";
