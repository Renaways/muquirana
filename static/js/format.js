export function fmtBRL(v) {
  return (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// "US$ 1.234,56" — o `currency: "USD"` do pt-BR escreve "US$" também, mas com
// um espaço inquebrável diferente do fmtBRL em alguns motores; o prefixo à mão
// deixa os dois lado a lado com a mesma cara.
export function fmtUSD(v) {
  return "US$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtPct(v, digits = 2) {
  return (Number(v) || 0).toLocaleString("pt-BR", {
    style: "percent", minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
}

// Accepts an ISO "YYYY-MM-DD" string or a Date; returns "dd/mm/aaaa".
export function fmtDate(value) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value + "T00:00:00");
  if (isNaN(d)) return "";
  return d.toLocaleDateString("pt-BR");
}

// Data curta pra dentro de uma linha de lista: "12/ago". A lista da fatura já é
// apertada (descrição + categoria + banco + valor), e "12/08/2026" ali ocupa o
// espaço da categoria sem dizer mais nada — o ano é o do mês que a tela já mostra
// no seletor. Devolve "" pra vazio/inválido, porque a maioria das linhas do
// histórico não tem data (ver lancamentos.data_compra) e a tela simplesmente
// omite o pedaço em vez de mostrar um traço.
const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export function fmtDiaMes(value) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value + "T00:00:00");
  if (isNaN(d)) return "";
  return `${String(d.getDate()).padStart(2, "0")}/${MESES_CURTOS[d.getMonth()]}`;
}

export function fmtDiasVencimento(dias) {
  if (dias === null || dias === undefined) return "";
  if (dias < 0) return `venceu há ${Math.abs(dias)} dia${Math.abs(dias) === 1 ? "" : "s"}`;
  if (dias === 0) return "vence hoje";
  if (dias === 1) return "vence amanhã";
  return `vence em ${dias} dias`;
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Valor curto pra onde não cabe o número inteiro: rótulo de eixo e centro do
// donut. "R$ 123,5 mil" em vez de "R$ 123.456,78".
export function fmtCurto(v) {
  const a = Math.abs(v);
  if (a >= 1e6) return `R$ ${(v / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} mi`;
  if (a >= 1e3) return `R$ ${(v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return `R$ ${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;
}

// Valor com os centavos num <small> (a classe .fig os apaga). Pra número grande, em
// que o olho quer os reais; o resto do app segue no fmtBRL.
export function fmtBRLHtml(v) {
  const s = fmtBRL(v);
  const i = s.lastIndexOf(",");
  return `${s.slice(0, i)}<small>${s.slice(i)}</small>`;
}
