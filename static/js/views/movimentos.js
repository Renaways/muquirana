import { get } from "../api.js";
import { fmtBRL, escapeHtml } from "../format.js";
import { state } from "../state.js";
import { ensureMonthsLoaded, currentMonth, monthSelectorHtml, bindMonthSelector } from "../months.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { getFaturaDoMes } from "../cartao-shared.js";
import { ehTransferencia } from "../transferencias.js";
import { emptyState } from "../empty.js";
import { navigate } from "../router.js";
import { icon } from "../icons.js";

// Movimentos (protótipo de dez/2026): o extrato do mês numa lista só, por DIA, com
// filtro por tipo. O dia é a data da compra quando a fatura a trouxe, senão o
// vencimento (conta, assinatura); o que não tem nenhum dos dois fica em "Sem dia",
// no fim — boa parte do histórico só guarda o mês. Tocar numa linha leva à tela
// própria do tipo, que continua sendo onde se edita, paga e importa. Os totais do
// topo vêm de /api/dashboard (somas_do_mes), os mesmos do Início.
let filtro = "tudo";

const TIPOS = {
  entrada: { nome: "Entradas", tela: "entradas", cor: "var(--color-positivo)", glifo: "arrow-down-circle" },
  saida: { nome: "Saídas", tela: "cartao", cor: "var(--dado-cartao, var(--color-accent-2))", glifo: "credit-card" },
  conta: { nome: "Contas", tela: "pagamentos", cor: "var(--dado-contas, var(--color-negativo))", glifo: "calendar" },
  cartao: { nome: "Cartão", tela: "cartao", cor: "var(--dado-cartao, var(--color-accent-2))", glifo: "credit-card" },
  assin: { nome: "Assinaturas", tela: "assinaturas", cor: "var(--dado-assinaturas, var(--color-accent-3))", glifo: "repeat" },
  transf: { nome: "Transferências", tela: "entradas", cor: "var(--txt-3, var(--color-neutral-500))", glifo: "arrow-up-right" },
};
const FILTROS = ["entrada", "saida", "conta", "cartao", "assin"];

// Ícone pela categoria; sem palavra conhecida, o do tipo.
const GLIFOS = [
  [/morad|alugu|condom|casa/, "home"], [/aliment|mercad|restaur|comida|ifood|padar/, "shopping-bag"],
  [/transp|gasol|combust|uber|carro|estacion|ped[aá]gio/, "car"], [/sa[uú]de|farm|m[eé]dic|plano/, "heart-pulse"],
  [/imposto|taxa|ipva|iptu|darf|das\b/, "landmark"], [/sal[aá]rio|renda|freela|trabalho/, "briefcase"],
  [/viag|hotel|passag/, "plane"], [/internet|telefon|celular|tv\b/, "wifi"], [/energia|luz|[aá]gua|g[aá]s/, "zap"],
  [/educa|curso|livro|escola/, "file-text"], [/lazer|cinema|show|jogo/, "star"], [/compra|roupa|eletr/, "shopping-bag"],
  [/invest|aporte|resgate/, "trending-up"], [/assinat|stream/, "repeat"],
];
const glifoDe = (cat, tipo) => (GLIFOS.find(([re]) => re.test((cat || "").toLowerCase())) || [null, TIPOS[tipo].glifo])[1];

export async function renderMovimentos(params = {}) {
  if (params.f && (TIPOS[params.f] || params.f === "tudo")) filtro = params.f;
  await ensureMonthsLoaded();
  const root = document.getElementById("view-movimentos");
  root.innerHTML = `
    <div class="scr-header">
      <div><div class="scr-kicker">MUQUIRANA</div><h3>Movimentos</h3></div>
      ${acoesHeaderHtml()}
    </div>
    <div class="scr-scroll"><div class="loading-hint">Carregando…</div></div>`;
  bindAcoesHeader(root);
  const scroll = root.querySelector(".scr-scroll");
  const m = currentMonth();
  if (!m) { scroll.innerHTML = emptyState("list", "Nenhum mês cadastrado ainda"); return; }
  try {
    const [dash, lancamentos, fatura] = await Promise.all([
      get(`/api/dashboard?ano=${state.year}`),
      get(`/api/lancamentos?month_id=${m.id}`),
      getFaturaDoMes(m.id).catch(() => []),
    ]);
    const row = dash.meses.find((r) => r.month_id === m.id) || { entradas: 0, saidas: 0 };
    pintar(scroll, m, row, itensDoMes(lancamentos, fatura, m));
  } catch (e) {
    scroll.innerHTML = `<div class="loading-hint">Erro ao carregar: ${escapeHtml(e.message)}</div>`;
  }
}

function itensDoMes(lancamentos, fatura, m) {
  const doMes = (iso) => {
    if (!iso) return null;
    const [a, mm, d] = iso.split("-").map(Number);
    return a === m.ano && mm === m.ordem ? d : null;
  };
  const itens = [];
  for (const l of lancamentos) {
    if (l.cancelado) continue;
    const estorno = l.tipo === "entrada" && l.categoria === "Estorno";
    const tipo = ehTransferencia(l) ? "transf" : estorno ? "cartao" : l.tipo === "entrada" ? "entrada"
      : l.tipo === "boleto" ? "conta" : l.tipo === "assinatura" ? "assin" : "cartao";
    const sub = [l.categoria];
    if (tipo === "conta") sub.push(l.pago ? "pago" : "a pagar");
    if (tipo === "assin") sub.push(l.periodicidade && l.periodicidade !== "mensal" ? l.periodicidade : "mensal");
    if (l.banco) sub.push(l.banco);
    itens.push({
      tipo, descricao: l.descricao, sub: sub.filter(Boolean).join(" · "), valor: l.valor,
      sinal: l.tipo === "entrada" ? 1 : -1,
      dia: doMes(l.data_compra) ?? (tipo === "conta" || tipo === "assin" ? l.dia_vencimento || null : null),
      glifo: glifoDe(l.categoria, tipo),
    });
  }
  // Parcelas não são lançamentos: vêm da conta da fatura. A data é a da compra
  // original (repete todo mês), então ficam sem dia.
  for (const i of fatura) {
    if (i.kind !== "parcela") continue;
    itens.push({
      tipo: "cartao", descricao: i.descricao, sub: [i.categoria, `${i.parcelaAtual}/${i.parcelaTotal}`].filter(Boolean).join(" · "),
      valor: i.valor, sinal: -1, dia: null, glifo: glifoDe(i.categoria, "cartao"), de: i.valorTotal,
    });
  }
  return itens;
}

function passa(item, f) {
  if (f === "tudo") return true;
  if (f === "saida") return item.sinal < 0 && item.tipo !== "transf";
  return item.tipo === f;
}

function rotuloDia(d, m) {
  const hoje = new Date();
  const data = new Date(m.ano, m.ordem - 1, d);
  const diff = Math.round((new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()) - data) / 864e5);
  const semana = data.toLocaleDateString("pt-BR", { weekday: "long" });
  if (diff === 0) return `Hoje, ${d} de ${m.nome.toLowerCase()}`;
  if (diff === 1) return `Ontem, ${d}`;
  return `${semana[0].toUpperCase()}${semana.slice(1)}, ${d}`;
}

function pintar(scroll, m, row, itens) {
  const saldo = row.entradas - row.saidas;
  scroll.innerHTML = `
    ${monthSelectorHtml("mov")}
    <div class="mv-resumo">
      <div><span class="hj-rot">Entrou</span><b class="hj-num pos privacy-value">${fmtBRL(row.entradas)}</b></div>
      <div><span class="hj-rot">Saiu</span><b class="hj-num neg privacy-value">${fmtBRL(row.saidas)}</b></div>
      <div><span class="hj-rot">Saldo</span><b class="hj-num privacy-value">${fmtBRL(saldo)}</b></div>
    </div>
    <button type="button" class="mv-busca" id="mvBusca">${icon("search", { size: 16 })}Buscar em todos os meses</button>
    <div class="filtros mv-filtros" role="group" aria-label="Filtrar">
      <button type="button" data-f="tudo">Tudo</button>
      ${FILTROS.filter((k) => itens.some((i) => passa(i, k))).map((k) => `<button type="button" data-f="${k}"><i style="background:${TIPOS[k].cor}"></i>${TIPOS[k].nome}</button>`).join("")}
    </div>
    <div id="mvLista"></div>`;
  bindMonthSelector(scroll, "mov", () => renderMovimentos());
  scroll.querySelector("#mvBusca").addEventListener("click", () => navigate("busca"));
  const lista = scroll.querySelector("#mvLista");
  const aplicar = () => {
    scroll.querySelectorAll(".mv-filtros [data-f]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.f === filtro)));
    lista.innerHTML = listaHtml(itens.filter((i) => passa(i, filtro)), m);
  };
  scroll.querySelectorAll("[data-f]").forEach((b) => b.addEventListener("click", () => { filtro = b.dataset.f; aplicar(); }));
  lista.addEventListener("click", (e) => { const b = e.target.closest("[data-ir]"); if (b) navigate(b.dataset.ir); });
  aplicar();
}

function listaHtml(itens, m) {
  if (!itens.length) return emptyState("list", `Nada lançado em ${escapeHtml(m.nome)}`);
  const hoje = new Date();
  const ehMesAtual = hoje.getFullYear() === m.ano && hoje.getMonth() + 1 === m.ordem;
  // Dia que ainda não chegou (conta que vence semana que vem) não é extrato: vai pra "Ainda este mês".
  const chave = (i) => i.dia == null ? "sem" : ehMesAtual && i.dia > hoje.getDate() ? "vem" : String(i.dia);
  const grupos = new Map();
  for (const i of itens) {
    const k = chave(i);
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(i);
  }
  const ordem = [...grupos.keys()].filter((k) => k !== "sem" && k !== "vem").sort((a, b) => b - a);
  if (grupos.has("vem")) ordem.push("vem");
  if (grupos.has("sem")) ordem.push("sem");
  return ordem.map((k) => {
    const lst = grupos.get(k).sort((a, b) => (k === "vem" ? a.dia - b.dia : 0) || b.valor - a.valor);
    const total = lst.filter((i) => i.tipo !== "transf").reduce((a, i) => a + i.sinal * i.valor, 0);
    const titulo = k === "sem" ? "Sem dia" : k === "vem" ? "Ainda este mês" : rotuloDia(Number(k), m);
    return `<div class="mv-dia"><b>${titulo}</b><span class="${total > 0 ? "pos" : ""} privacy-value">${total >= 0 ? "+" : "−"}${fmtBRL(Math.abs(total))}</span></div>
    <div class="mv-lista">${lst.map((i) => linhaHtml(i, k === "vem")).join("")}</div>`;
  }).join("");
}

function linhaHtml(i, mostrarDia) {
  const t = TIPOS[i.tipo];
  return `<button type="button" class="mv-l" data-ir="${t.tela}">
    <span class="mv-glifo" style="--c:${t.cor}">${icon(i.glifo, { size: 17 })}</span>
    <span class="mv-meio"><b>${escapeHtml(i.descricao)}</b><span>${mostrarDia ? `dia ${i.dia} · ` : ""}${escapeHtml(i.sub)}</span></span>
    <span class="mv-val privacy-value${i.sinal > 0 && i.tipo !== "transf" ? " pos" : ""}">${i.sinal > 0 ? "+" : "−"}${fmtBRL(i.valor)}${i.de ? `<small>de ${fmtBRL(i.de)}</small>` : ""}</span>
  </button>`;
}
