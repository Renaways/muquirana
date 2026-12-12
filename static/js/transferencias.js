// Gêmeo de CATEGORIAS_TRANSFERENCIA em app.py: dinheiro mudando de bolso (aporte,
// resgate, venda de ativo, estorno). A linha aparece, mas fica fora dos totais.
export const CATEGORIAS_TRANSFERENCIA = new Set([
  "Investimento", "Saque de Investimento", "Resgate de Investimento",
  "Venda de Ativo", "Estorno", "Transferência",
]);

export const ehTransferencia = (l) => CATEGORIAS_TRANSFERENCIA.has(l.categoria || "");

export const tituloTransferencias = () =>
  `<div class="secao-titulo">Transferências <small class="text-muted" style="font-weight:400">· fora do total</small></div>`;
