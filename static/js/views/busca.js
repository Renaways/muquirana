// Busca global — o único lugar do app que atravessa mês, ano e tabela ao mesmo
// tempo. Todas as outras telas são presas a UM mês (state.monthId) e a UMA
// tabela; aqui o mês é um filtro como qualquer outro.
//
// Toda a filtragem acontece no servidor (/api/busca): o filtro precisa alcançar
// os 4 anos de meses e as quatro tabelas, e baixar tudo isso pro navegador pra
// filtrar em JS seria mandar o banco inteiro por tecla digitada.
//
// A tela é montada UMA vez (shell) e só a região de resultados é redesenhada a
// cada busca. Isso não é otimização: o padrão "innerHTML da view inteira" das
// outras telas mataria o foco e o cursor do campo de texto a cada letra.

import { get } from "../api.js";
import { fmtBRL, escapeHtml, fmtDiaMes } from "../format.js";
import { icon } from "../icons.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { badgeHtml, brandIcon } from "../badge-color.js";
import { groupColor } from "../groups.js";
import { state } from "../state.js";
import { ensureMonthsLoaded, setYear } from "../months.js";
import { navigate } from "../router.js";
import { emptyState } from "../empty.js";

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
               "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

// `view` é pra onde a linha leva ao ser tocada — cada tipo de lançamento mora
// numa tela diferente, mas todos na mesma tabela (ver CLAUDE.md).
const TIPOS = [
  { key: "entrada", label: "Entradas", view: "entradas", icon: "arrow-down-circle" },
  { key: "cartao", label: "Cartão", view: "cartao", icon: "credit-card" },
  { key: "boleto", label: "Pagamentos", view: "pagamentos", icon: "building" },
  { key: "assinatura", label: "Assinaturas", view: "assinaturas", icon: "repeat" },
];

const FONTES = [
  { key: "lancamentos", label: "Lançamentos", titulo: "Lançamentos" },
  { key: "ativos", label: "Investimentos", titulo: "Investimentos" },
  { key: "compras", label: "Compras", titulo: "Compras e vendas" },
  { key: "equipamentos", label: "Equipamentos", titulo: "Equipamentos" },
];

const STATUS = [
  { key: "pago", label: "Pago" },
  { key: "pendente", label: "Pendente" },
  { key: "atrasado", label: "Atrasado" },
  { key: "cancelado", label: "Cancelado" },
];

const ORDENS = [
  { key: "data_desc", label: "Mais recente" },
  { key: "data_asc", label: "Mais antigo" },
  { key: "valor_desc", label: "Maior valor" },
  { key: "valor_asc", label: "Menor valor" },
  { key: "az", label: "A → Z" },
];

const VAZIO = {
  q: "", fontes: FONTES.map((f) => f.key), tipos: [], status: [],
  de: "", ate: "", vmin: "", vmax: "",
  categoria: "", banco: "", forma: "", ordem: "data_desc",
};

// Quantas linhas de cada fonte entram no DOM de uma vez. Não é preciosismo: no
// tema Liquid Glass CADA .row carrega um backdrop-filter próprio (ver
// `.scr-scroll .row` em glass-components.css), e as outras telas do app mostram
// no máximo ~30 linhas, de um mês só. Uma busca sem filtro traz 552 linhas — 36
// mil pixels de rolagem, ~6.800 nós, meio megabyte de HTML. Rola liso num Mac,
// mas é uma parede de conteúdo que ninguém percorre, e a conta num iPhone antigo
// é outra. Os totais no topo continuam vindo do servidor, calculados sobre TUDO
// que casou — paginar a lista não altera número nenhum.
const PAGINA = 40;

let filtros = { ...VAZIO };
let mostrando = {};     // fonte -> quantas linhas já estão no DOM
let opcoes = null;      // /api/busca/opcoes, buscado uma vez por sessão
let resultado = null;   // última resposta de /api/busca
let painelAberto = false;
let debounce = null;
let seq = 0;            // ver buscar(): descarta resposta de busca já superada

// ---------------------------------------------------------------------------
// Filtros <-> querystring. A mesma serialização serve pra chamar a API e pra
// espelhar o estado na URL, então uma busca é recuperável pelo histórico do
// navegador e sobrevive a sair da tela e voltar.
// ---------------------------------------------------------------------------
function paraQuery(f) {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  // Lista completa = "sem filtro": mandar as quatro fontes só faria a URL crescer.
  if (f.fontes.length && f.fontes.length < FONTES.length) p.set("fontes", f.fontes.join(","));
  if (f.tipos.length) p.set("tipos", f.tipos.join(","));
  if (f.status.length) p.set("status", f.status.join(","));
  for (const k of ["de", "ate", "vmin", "vmax", "categoria", "banco", "forma"]) {
    if (f[k]) p.set(k, f[k]);
  }
  if (f.ordem && f.ordem !== "data_desc") p.set("ordem", f.ordem);
  return p;
}

function deParams(params) {
  const f = { ...VAZIO };
  for (const k of ["q", "de", "ate", "vmin", "vmax", "categoria", "banco", "forma"]) {
    if (params[k]) f[k] = params[k];
  }
  if (params.ordem && ORDENS.some((o) => o.key === params.ordem)) f.ordem = params.ordem;
  const lista = (v, validos) => String(v || "").split(",").map((s) => s.trim()).filter((s) => validos.includes(s));
  if (params.fontes) {
    const fs = lista(params.fontes, FONTES.map((x) => x.key));
    if (fs.length) f.fontes = fs;
  }
  f.tipos = lista(params.tipos, TIPOS.map((x) => x.key));
  f.status = lista(params.status, STATUS.map((x) => x.key));
  return f;
}

// replaceState e não location.hash: mexer no hash dispara hashchange, o router
// re-roda applyRoute e a tela inteira renasce a cada tecla digitada.
function espelharNaUrl() {
  const qs = paraQuery(filtros).toString();
  history.replaceState(null, "", "#busca" + (qs ? "?" + qs : ""));
}

function temFiltro(f) {
  return Boolean(f.q || f.tipos.length || f.status.length || f.de || f.ate || f.vmin
    || f.vmax || f.categoria || f.banco || f.forma || f.fontes.length < FONTES.length);
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
export async function renderBusca(params = {}) {
  await ensureMonthsLoaded();
  filtros = deParams(params);
  painelAberto = temFiltro(filtros) && !filtros.q;

  const root = document.getElementById("view-busca");
  root.innerHTML = shell();
  bindAcoesHeader(root);

  if (!opcoes) {
    try { opcoes = await get("/api/busca/opcoes"); } catch { opcoes = null; }
  }
  root.querySelector("#busca-painel").innerHTML = painelHtml();
  bindBarra(root);
  bindPainel(root);
  root.querySelector("#busca-input").focus();
  await buscar();
}

function shell() {
  return `
    <div class="scr-header">
      <div><div class="scr-kicker">MUQUIRANA</div><h3>Busca</h3></div>
      ${acoesHeaderHtml({ busca: false, extraHtml: `<button id="busca-limpar" class="btn btn-icon btn-secondary" title="Limpar filtros"
              style="border:none;padding:0 12px;height:34px;width:auto;font-size:13px">Limpar</button>` })}
    </div>
    <div class="scr-scroll">
      <div class="busca-bar">
        <span class="busca-lupa">${icon("search", { size: 17, color: "var(--color-neutral-500)" })}</span>
        <input id="busca-input" class="input" type="search" enterkeyhint="search" autocomplete="off"
               placeholder="Descrição, categoria, ativo, item…">
        <button id="busca-toggle" class="btn btn-secondary busca-filtros-btn">
          ${icon("filter", { size: 15, color: "currentColor" })}<span>Filtros</span><span id="busca-contador" class="busca-contador"></span>
        </button>
      </div>
      <div id="busca-painel" class="filtro-painel"></div>
      <div id="busca-chips"></div>
      <div id="busca-resultados"></div>
    </div>
  `;
}

function chip(valor, label, ligado, attr) {
  return `<button type="button" class="chip${ligado ? " on" : ""}" ${attr}="${escapeHtml(valor)}">${escapeHtml(label)}</button>`;
}

function selectHtml(id, valorAtual, opts, rotuloVazio) {
  return `<select class="input" id="${id}">
    <option value="">${escapeHtml(rotuloVazio)}</option>
    ${opts.map((o) => {
      const v = typeof o === "string" ? o : o.key;
      const l = typeof o === "string" ? o : o.label;
      return `<option value="${escapeHtml(v)}" ${v === valorAtual ? "selected" : ""}>${escapeHtml(l)}</option>`;
    }).join("")}
  </select>`;
}

// Um <select> plano "Janeiro 2024 … Dezembro 2027" em vez de <input type="month">:
// o input nativo de mês não existe no Safari de macOS (vira caixa de texto crua),
// e este app é usado no Mac e no iPhone.
function mesSelectHtml(id, valorAtual, rotulo) {
  const min = opcoes?.ano_min ?? state.year;
  const max = opcoes?.ano_max ?? state.year;
  const opts = [];
  for (let ano = min; ano <= max; ano++) {
    for (let m = 1; m <= 12; m++) opts.push({ key: `${ano}-${String(m).padStart(2, "0")}`, label: `${MESES[m - 1]} ${ano}` });
  }
  return selectHtml(id, valorAtual, opts, rotulo);
}

function painelHtml() {
  const cats = opcoes ? categoriasVisiveis() : [];
  return `
    <div class="filtro-bloco">
      <label>Onde buscar</label>
      <div class="chip-row">${FONTES.map((f) => chip(f.key, f.label, filtros.fontes.includes(f.key), "data-fonte")).join("")}</div>
    </div>
    <div class="filtro-bloco">
      <label>Tipo de lançamento</label>
      <div class="chip-row">${TIPOS.map((t) => chip(t.key, t.label, filtros.tipos.includes(t.key), "data-tipo")).join("")}</div>
    </div>
    <div class="filtro-bloco">
      <label>Situação</label>
      <div class="chip-row">${STATUS.map((s) => chip(s.key, s.label, filtros.status.includes(s.key), "data-status")).join("")}</div>
    </div>
    <div class="filtro-bloco">
      <label>Período</label>
      <div class="chip-row" style="margin-bottom:8px">
        ${["mes", "ano", "12m", "tudo"].map((k) => chip(k, { mes: "Este mês", ano: "Este ano", "12m": "12 meses", tudo: "Tudo" }[k], false, "data-atalho")).join("")}
      </div>
      <div class="filtro-dupla">
        ${mesSelectHtml("f-de", filtros.de, "Desde o início")}
        ${mesSelectHtml("f-ate", filtros.ate, "Até o fim")}
      </div>
    </div>
    <div class="filtro-bloco">
      <label>Faixa de valor</label>
      <div class="filtro-dupla">
        <!-- type=text e não number: no teclado pt-BR do iPhone digita-se "1500,50",
             e um type=number descarta a vírgula e devolve "" — o filtro sumia sem
             avisar. O backend (_arg_float em app.py) entende as duas grafias. -->
        <input class="input" id="f-vmin" type="text" inputmode="decimal" placeholder="Mínimo" value="${escapeHtml(filtros.vmin)}">
        <input class="input" id="f-vmax" type="text" inputmode="decimal" placeholder="Máximo" value="${escapeHtml(filtros.vmax)}">
      </div>
    </div>
    <div class="filtro-bloco">
      <label>Categoria</label>
      ${selectHtml("f-categoria", filtros.categoria, cats, "Todas as categorias")}
    </div>
    <div class="filtro-bloco filtro-dupla">
      <div>
        <label>Banco</label>
        ${selectHtml("f-banco", filtros.banco, opcoes?.bancos || [], "Todos")}
      </div>
      <div>
        <label>Ordenar por</label>
        ${selectHtml("f-ordem", filtros.ordem, ORDENS, "Mais recente")}
      </div>
    </div>
  `;
}

// As categorias das quatro tabelas moram em universos diferentes ("Alimentação"
// x "CDB" x "Notebooks"). Mostrar as quatro listas juntas num dropdown só daria
// uma lista longa em que a maioria das opções devolve zero — então a lista segue
// as fontes marcadas.
function categoriasVisiveis() {
  const vistas = new Set();
  for (const f of filtros.fontes) for (const c of opcoes.categorias[f] || []) vistas.add(c);
  return [...vistas].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------
function bindBarra(root) {
  const input = root.querySelector("#busca-input");
  input.value = filtros.q;
  // 280ms: rápido o bastante pra parecer instantâneo e lento o bastante pra uma
  // palavra digitada inteira virar UMA requisição em vez de sete.
  input.addEventListener("input", () => {
    filtros.q = input.value;
    clearTimeout(debounce);
    debounce = setTimeout(buscar, 280);
  });
  input.addEventListener("search", () => { clearTimeout(debounce); filtros.q = input.value; buscar(); });

  const painel = root.querySelector("#busca-painel");
  painel.classList.toggle("aberto", painelAberto);
  root.querySelector("#busca-toggle").addEventListener("click", () => {
    painelAberto = !painelAberto;
    painel.classList.toggle("aberto", painelAberto);
  });
  root.querySelector("#busca-limpar").addEventListener("click", () => {
    filtros = { ...VAZIO };
    input.value = "";
    painel.innerHTML = painelHtml();
    bindPainel(root);
    buscar();
  });
}

function bindPainel(root) {
  const painel = root.querySelector("#busca-painel");

  const alterna = (attr, campo) => painel.querySelectorAll(`[${attr}]`).forEach((b) => {
    b.addEventListener("click", () => {
      const v = b.getAttribute(attr);
      const lista = filtros[campo];
      const i = lista.indexOf(v);
      if (i >= 0) lista.splice(i, 1); else lista.push(v);
      b.classList.toggle("on");
      // Trocar as fontes muda quais categorias fazem sentido no dropdown, e uma
      // categoria de fonte desmarcada viraria um filtro invisível que zera tudo.
      if (campo === "fontes") {
        if (!categoriasVisiveis().includes(filtros.categoria)) filtros.categoria = "";
        const sel = painel.querySelector("#f-categoria");
        if (sel) sel.outerHTML = selectHtml("f-categoria", filtros.categoria, categoriasVisiveis(), "Todas as categorias");
        painel.querySelector("#f-categoria").addEventListener("change", (e) => { filtros.categoria = e.target.value; buscar(); });
      }
      buscar();
    });
  });
  alterna("data-fonte", "fontes");
  alterna("data-tipo", "tipos");
  alterna("data-status", "status");

  painel.querySelectorAll("[data-atalho]").forEach((b) => {
    b.addEventListener("click", () => {
      const hoje = new Date();
      const ym = (ano, mes) => `${ano}-${String(mes).padStart(2, "0")}`;
      const a = hoje.getFullYear();
      const m = hoje.getMonth() + 1;
      const mapa = {
        mes: [ym(a, m), ym(a, m)],
        ano: [ym(a, 1), ym(a, 12)],
        // 12 meses = os 11 anteriores + o corrente, atravessando o ano.
        "12m": [ym(m === 12 ? a : a - 1, (m % 12) + 1), ym(a, m)],
        tudo: ["", ""],
      };
      [filtros.de, filtros.ate] = mapa[b.getAttribute("data-atalho")];
      painel.querySelector("#f-de").value = filtros.de;
      painel.querySelector("#f-ate").value = filtros.ate;
      buscar();
    });
  });

  const liga = (id, campo) => painel.querySelector(id)?.addEventListener("change", (e) => {
    filtros[campo] = e.target.value;
    buscar();
  });
  liga("#f-de", "de"); liga("#f-ate", "ate");
  liga("#f-categoria", "categoria"); liga("#f-banco", "banco"); liga("#f-ordem", "ordem");
  // Faixa de valor no 'input' (com debounce) e não no 'change': o número é
  // digitado dígito a dígito e esperar o blur pra buscar parece travado.
  for (const [id, campo] of [["#f-vmin", "vmin"], ["#f-vmax", "vmax"]]) {
    painel.querySelector(id)?.addEventListener("input", (e) => {
      filtros[campo] = e.target.value;
      clearTimeout(debounce);
      debounce = setTimeout(buscar, 400);
    });
  }
}

// ---------------------------------------------------------------------------
// Busca
// ---------------------------------------------------------------------------
async function buscar() {
  espelharNaUrl();
  const alvo = document.getElementById("busca-resultados");
  if (!alvo) return;
  pintarContador();
  pintarChips();
  mostrando = {};

  // Sem filtro nenhum não há busca a fazer: "tudo" não é resposta de tela de
  // busca, é o app inteiro despejado numa lista. A tela abre instantânea e diz
  // o que fazer, em vez de gastar meio segundo montando 552 linhas que ninguém
  // pediu. Qualquer filtro — inclusive só desmarcar uma fonte — já dispara.
  if (!temFiltro(filtros)) {
    seq++;  // invalida resposta em voo de uma busca que acabou de ser limpa
    alvo.innerHTML = estadoInicialHtml();
    return;
  }

  const meu = ++seq;
  alvo.innerHTML = `<div class="loading-hint">Buscando…</div>`;
  try {
    const d = await get("/api/busca?" + paraQuery(filtros).toString() + "&limite=250");
    // Respostas fora de ordem: digitar rápido dispara buscas que podem voltar
    // trocadas, e sem isso a tela às vezes mostra o resultado de um termo já
    // apagado. Só a última pedida pinta.
    if (meu !== seq) return;
    resultado = d;
    alvo.innerHTML = resultadosHtml(d);
    bindResultados(alvo);
  } catch (e) {
    if (meu !== seq) return;
    alvo.innerHTML = `<div class="loading-hint">Erro na busca: ${escapeHtml(e.message)}</div>`;
  }
}

function pintarContador() {
  const el = document.getElementById("busca-contador");
  if (!el) return;
  const n = [filtros.tipos.length, filtros.status.length, filtros.de ? 1 : 0, filtros.ate ? 1 : 0,
             filtros.vmin ? 1 : 0, filtros.vmax ? 1 : 0, filtros.categoria ? 1 : 0,
             filtros.banco ? 1 : 0, FONTES.length - filtros.fontes.length].reduce((a, b) => a + b, 0);
  el.textContent = n ? String(n) : "";
  el.style.display = n ? "" : "none";
}

// Etiquetas do que está filtrado AGORA, cada uma removível. Sem isso um filtro
// posto e esquecido dentro do painel fechado vira "a busca não acha nada".
function pintarChips() {
  const el = document.getElementById("busca-chips");
  if (!el) return;
  const itens = [];
  const rotuloMes = (v) => { const [a, m] = v.split("-"); return `${MESES[Number(m) - 1]} ${a}`; };
  for (const k of filtros.tipos) itens.push({ campo: "tipos", valor: k, label: TIPOS.find((t) => t.key === k).label });
  for (const k of filtros.status) itens.push({ campo: "status", valor: k, label: STATUS.find((s) => s.key === k).label });
  for (const f of FONTES) if (!filtros.fontes.includes(f.key)) itens.push({ campo: "fontes", valor: f.key, label: `sem ${f.label.toLowerCase()}` });
  if (filtros.de) itens.push({ campo: "de", label: `desde ${rotuloMes(filtros.de)}` });
  if (filtros.ate) itens.push({ campo: "ate", label: `até ${rotuloMes(filtros.ate)}` });
  if (filtros.vmin) itens.push({ campo: "vmin", label: `≥ ${fmtBRL(filtros.vmin)}` });
  if (filtros.vmax) itens.push({ campo: "vmax", label: `≤ ${fmtBRL(filtros.vmax)}` });
  if (filtros.categoria) itens.push({ campo: "categoria", label: filtros.categoria });
  if (filtros.banco) itens.push({ campo: "banco", label: filtros.banco });

  el.innerHTML = itens.length
    ? `<div class="chip-row chips-ativos">${itens.map((i) =>
        `<button type="button" class="chip on" data-remove="${i.campo}" data-valor="${escapeHtml(i.valor || "")}">
           ${escapeHtml(i.label)} ${icon("x", { size: 11, color: "currentColor", strokeWidth: 2.6 })}
         </button>`).join("")}</div>`
    : "";

  el.querySelectorAll("[data-remove]").forEach((b) => {
    b.addEventListener("click", () => {
      const campo = b.getAttribute("data-remove");
      const valor = b.getAttribute("data-valor");
      if (campo === "fontes") filtros.fontes.push(valor);
      else if (Array.isArray(filtros[campo])) filtros[campo] = filtros[campo].filter((v) => v !== valor);
      else filtros[campo] = "";
      const root = document.getElementById("view-busca");
      root.querySelector("#busca-painel").innerHTML = painelHtml();
      bindPainel(root);
      buscar();
    });
  });
}

// ---------------------------------------------------------------------------
// Resultados
// ---------------------------------------------------------------------------
// O que existe pra buscar, em vez de uma tela vazia. Os números vêm de
// /api/busca/opcoes (quatro COUNT(*)), não de uma busca de verdade.
function estadoInicialHtml() {
  const t = opcoes?.totais;
  const linhas = t
    ? FONTES.filter((f) => t[f.key]).map((f) =>
        `<div class="quebra-linha" style="grid-template-columns:1fr auto">
           <div class="quebra-nome">${escapeHtml(f.titulo)}</div>
           <div class="quebra-valor">${t[f.key]}</div>
         </div>`).join("")
    : "";
  return `${emptyState("search", "Digite acima ou abra os filtros pra buscar")}
    ${linhas ? `<div class="busca-quebra" style="margin-top:14px">
      <div class="quebra-cabecalho">Disponível pra busca</div>${linhas}</div>` : ""}`;
}

function resultadosHtml(d) {
  if (!d.qtd_total) {
    return emptyState("search", temFiltro(filtros)
      ? "Nada encontrado com esses filtros"
      : "Digite algo ou abra os filtros pra começar");
  }
  const partes = [resumoHtml(d)];
  for (const f of FONTES) {
    const bloco = d[f.key];
    if (!bloco || !bloco.qtd) continue;
    partes.push(secaoHtml(f, bloco));
  }
  return partes.join("");
}

function statCard(label, valor, cor) {
  return `<div><div class="stat-label">${escapeHtml(label)}</div>
    <div class="stat-value privacy-value" ${cor ? `style="color:${cor}"` : ""}>${valor}</div></div>`;
}

function resumoHtml(d) {
  const L = d.lancamentos;
  const cards = [statCard("Resultados", String(d.qtd_total))];
  if (L && L.qtd) {
    cards.push(statCard("Entradas", fmtBRL(L.entradas), "var(--color-positivo)"));
    cards.push(statCard("Saídas", fmtBRL(L.saidas), "var(--color-negativo)"));
    cards.push(statCard("Saldo", fmtBRL(L.saldo), L.saldo >= 0 ? "var(--color-positivo)" : "var(--color-negativo)"));
  }
  const avisos = [];
  if (L && L.qtd_cancelados) {
    avisos.push(`${L.qtd_cancelados} lançamento${L.qtd_cancelados === 1 ? "" : "s"} cancelado${L.qtd_cancelados === 1 ? "" : "s"} na lista — não entra${L.qtd_cancelados === 1 ? "" : "m"} nos totais.`);
  }
  if (d.equipamentos?.periodo_ignorado && d.equipamentos.qtd) {
    avisos.push("Equipamentos não têm mês, então o filtro de período não se aplica a eles.");
  }
  return `
    <div class="stat-grid" style="grid-template-columns:repeat(${cards.length > 2 ? 2 : cards.length},1fr)">${cards.join("")}</div>
    ${avisos.map((a) => `<div class="busca-aviso">${escapeHtml(a)}</div>`).join("")}
    ${L && L.por_categoria.length > 1 ? quebraCategoriaHtml(L.por_categoria) : ""}
    ${L && L.por_mes.length > 1 ? quebraMesHtml(L.por_mes) : ""}
  `;
}

function quebraCategoriaHtml(cats) {
  const topo = cats.filter((c) => c.total > 0).slice(0, 8);
  if (!topo.length) return "";
  const max = topo[0].total || 1;
  return `<details class="busca-quebra"><summary><span class="quebra-seta">${icon("chevron-right", { size: 13, color: "currentColor" })}</span>Por categoria (${cats.length})</summary>
    ${topo.map((c) => `<div class="quebra-linha">
      <div class="quebra-nome">${escapeHtml(c.categoria)} <span>${c.qtd}×</span></div>
      <div class="quebra-barra"><i style="width:${Math.max(2, (c.total / max) * 100).toFixed(1)}%"></i></div>
      <div class="quebra-valor privacy-value">${fmtBRL(c.total)}</div>
    </div>`).join("")}
  </details>`;
}

function quebraMesHtml(meses) {
  // `total` aqui é o líquido do mês (entradas − saídas) dentro do que casou com
  // o filtro — não o saldo do mês, que inclui o que ficou de fora da busca.
  const max = Math.max(...meses.map((m) => Math.abs(m.total)), 1);
  return `<details class="busca-quebra"><summary><span class="quebra-seta">${icon("chevron-right", { size: 13, color: "currentColor" })}</span>Mês a mês (${meses.length})</summary>
    ${meses.map((m) => `<div class="quebra-linha">
      <div class="quebra-nome">${escapeHtml(m.nome.slice(0, 3))} ${m.ano} <span>${m.qtd}×</span></div>
      <div class="quebra-barra"><i class="${m.total < 0 ? "neg" : ""}" style="width:${Math.max(2, (Math.abs(m.total) / max) * 100).toFixed(1)}%"></i></div>
      <div class="quebra-valor privacy-value">${fmtBRL(m.total)}</div>
    </div>`).join("")}
  </details>`;
}

const LINHA_DE = {
  lancamentos: linhaLancamento, ativos: linhaAtivo, compras: linhaCompra, equipamentos: linhaEquipamento,
};

function secaoHtml(fonte, bloco) {
  const total = fonte.key === "lancamentos" ? null : bloco.total;
  mostrando[fonte.key] = Math.min(PAGINA, bloco.itens.length);
  return `
    <div class="secao-titulo busca-secao">
      <span>${fonte.titulo} <b>${bloco.qtd}</b></span>
      ${total !== null && total !== undefined ? `<span class="privacy-value">${fmtBRL(total)}</span>` : ""}
    </div>
    <div data-lista="${fonte.key}">${bloco.itens.slice(0, mostrando[fonte.key]).map(LINHA_DE[fonte.key]).join("")}</div>
    ${rodapeSecaoHtml(fonte, bloco)}
  `;
}

// "Mostrar mais" enquanto sobrar item baixado; o aviso de truncado só aparece
// quando a lista chega ao fim do que o servidor mandou E ainda há mais no banco.
function rodapeSecaoHtml(fonte, bloco) {
  const restam = bloco.itens.length - mostrando[fonte.key];
  if (restam > 0) {
    return `<button type="button" class="btn btn-secondary btn-block busca-mais" data-mais="${fonte.key}">
      Mostrar mais ${Math.min(PAGINA, restam)} de ${bloco.qtd - mostrando[fonte.key]}</button>`;
  }
  if (bloco.truncado) {
    return `<div class="busca-aviso">Mostrando ${bloco.itens.length} de ${bloco.qtd}. Estreite o filtro pra ver o resto — os totais acima já consideram todos.</div>`;
  }
  return "";
}

// "Dez/2026" — mesma abreviação de três letras já usada em quebraMesHtml. O mês
// vai na FRENTE do subtítulo em toda linha: numa tela de 375px o subtítulo é
// cortado com reticências, e o mês é justamente o dado que só a Busca mostra
// (toda outra tela já está presa a um mês só). Cortar ele seria cortar a
// informação que dá sentido ao resultado.
function mesCurto(nome, ano) {
  return nome ? `${nome.slice(0, 3)}/${ano}` : null;
}

// O mesmo campo de mês, com o DIA na frente quando a linha sabe em que dia a compra
// foi feita (`data_compra`, preenchida pelo import de fatura — ver a seção "Import
// de fatura em PDF" no CLAUDE.md): "17/Ago/2026" no lugar de "Ago/2026".
//
// Vai no campo que já existe, e não como um pedaço novo do subtítulo, por dois
// motivos. O subtítulo é cortado com reticências numa tela de 375px, e o mês é o
// primeiro justamente por ser a informação que só a Busca mostra — um fragmento de
// data mais adiante seria o primeiro a sumir. E o dia dentro do mês que a linha já
// exibia não é informação concorrente: é a mesma, mais precisa.
//
// O dia só é prefixado quando a data cai NO mês em que a linha está arquivada, que
// é o único caso que o app produz sozinho (o import grava cada compra no mês da
// própria data). Divergir só acontece com data editada à mão, e aí os dois aparecem
// separados — o mês continua sendo pra onde tocar na linha leva, então trocá-lo pela
// data mandaria a pessoa pra um mês diferente do que ela acabou de ler.
function mesComDia(item) {
  const mes = mesCurto(item.mes_nome, item.mes_ano);
  if (!item.data_compra) return mes;
  const d = new Date(item.data_compra + "T00:00:00");
  if (isNaN(d)) return mes;
  const dia = String(d.getDate()).padStart(2, "0");
  if (mes && d.getFullYear() === item.mes_ano && d.getMonth() + 1 === item.mes_ordem) {
    return `${dia}/${mes}`;
  }
  return [mes, `compra ${fmtDiaMes(item.data_compra)}`].filter(Boolean).join(" · ");
}

function tagStatus(l) {
  if (l.cancelado) return `<span class="tag tag-strike">cancelado</span>`;
  if (l.pago) return `<span class="tag tag-neutral">pago</span>`;
  if (l.atrasado) return `<span class="tag tag-accent">atrasado</span>`;
  return "";
}

function linhaLancamento(l) {
  const t = TIPOS.find((x) => x.key === l.tipo);
  const matched = brandIcon(l.descricao) ? l.descricao : brandIcon(l.categoria) ? l.categoria : null;
  const badge = matched
    ? badgeHtml(l.descricao && brandIcon(l.descricao) ? l.descricao : l.categoria)
    : `<div class="badge" style="background:var(--color-neutral-700)">${icon(t?.icon || "file-text", { size: 18, color: "#fff" })}</div>`;
  const sub = [mesComDia(l), t?.label, l.categoria, l.banco].filter(Boolean).join(" · ");
  const cor = l.tipo === "entrada" ? "var(--color-positivo)" : "var(--color-text)";
  return `<div class="row busca-row" data-ir-mes="${l.month_id}" data-ir-ano="${l.mes_ano}" data-ir-view="${t?.view || "cartao"}" style="cursor:pointer">
    ${badge}
    <div style="flex:1;min-width:0">
      <div class="busca-titulo">${escapeHtml(l.descricao)}</div>
      <div class="busca-sub">${escapeHtml(sub)}</div>
    </div>
    <div style="flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:3px">
      <div class="privacy-value" style="font:700 14px var(--font-heading);color:${cor}">${fmtBRL(l.valor)}</div>
      ${tagStatus(l)}
    </div>
  </div>`;
}

function linhaAtivo(a) {
  const sub = [mesCurto(a.mes_nome, a.mes_ano) || "sem posição lançada",
               a.ticker, a.categoria, a.instituicao].filter(Boolean).join(" · ");
  return `<div class="row busca-row" data-ir-view="investimentos" style="cursor:pointer">
    <div class="badge" style="background:${groupColor(a.grupo)}">${icon("trending-up", { size: 18, color: "#07070a" })}</div>
    <div style="flex:1;min-width:0">
      <div class="busca-titulo">${escapeHtml(a.nome)}${a.status === "Encerrado" ? ` <span class="tag tag-strike">encerrado</span>` : ""}</div>
      <div class="busca-sub">${escapeHtml(sub)}</div>
    </div>
    <div style="flex:none;text-align:right">
      <div class="privacy-value" style="font:700 14px var(--font-heading)">${fmtBRL(a.valor)}</div>
      ${a.estimado ? `<div class="busca-sub">início do mês</div>` : ""}
    </div>
  </div>`;
}

function linhaCompra(c) {
  const venda = c.tipo === "venda";
  const sub = [mesComDia(c), venda ? "Venda" : "Compra", c.categoria, c.status,
               c.parcelas > 1 ? `${c.parcelas}x` : null].filter(Boolean).join(" · ");
  return `<div class="row busca-row" data-ir-view="cartao" data-ir-mes="${c.month_id || ""}" data-ir-ano="${c.mes_ano || ""}" style="cursor:pointer">
    ${badgeHtml(c.item)}
    <div style="flex:1;min-width:0">
      <div class="busca-titulo">${escapeHtml(c.item)}</div>
      <div class="busca-sub">${escapeHtml(sub)}</div>
    </div>
    <div class="privacy-value" style="flex:none;font:700 14px var(--font-heading);color:${venda ? "var(--color-positivo)" : "var(--color-text)"}">${fmtBRL(c.valor)}</div>
  </div>`;
}

function linhaEquipamento(e) {
  // Mesmo motivo de views/inventario.js: `sub` é texto e passa por escapeHtml, então
  // a classe vai na div — um <span> aqui dentro sairia literal na tela.
  const sub = [e.categoria, [e.marca, e.modelo].filter(Boolean).join(" ") || null, e.local,
               e.qtd > 1 && e.valor_unit ? `${e.qtd}× ${fmtBRL(e.valor_unit)}` : null, e.obs].filter(Boolean).join(" · ");
  return `<div class="row busca-row" data-ir-view="inventario" style="cursor:pointer">
    <div class="badge" style="background:var(--color-neutral-700)">${icon("grid", { size: 18, color: "#fff" })}</div>
    <div style="flex:1;min-width:0">
      <div class="busca-titulo">${escapeHtml(e.item)}</div>
      <div class="busca-sub${e.qtd > 1 ? " privacy-value" : ""}">${escapeHtml(sub)}</div>
    </div>
    <div class="privacy-value" style="flex:none;font:700 14px var(--font-heading)">${fmtBRL(e.valor)}</div>
  </div>`;
}

// Tocar num resultado leva à tela onde ele mora, já no mês certo — sem isso a
// busca acharia o lançamento e o usuário teria que caçar o mês na mão pra
// editar. Trocar de ano exige setYear (state.months só carrega um ano por vez).
function bindResultados(alvo) {
  bindMostrarMais(alvo);
  bindResultadosLinhas(alvo);
}

// Anexa a próxima fatia direto na lista existente em vez de redesenhar a seção:
// redesenhar mudaria a altura acima do dedo e a rolagem saltaria no meio da
// leitura, que é exatamente o momento em que se aperta "mostrar mais".
function bindMostrarMais(alvo) {
  alvo.querySelectorAll("[data-mais]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const chave = btn.getAttribute("data-mais");
      const bloco = resultado?.[chave];
      const lista = alvo.querySelector(`[data-lista="${chave}"]`);
      if (!bloco || !lista) return;
      const de = mostrando[chave];
      mostrando[chave] = Math.min(de + PAGINA, bloco.itens.length);
      lista.insertAdjacentHTML("beforeend", bloco.itens.slice(de, mostrando[chave]).map(LINHA_DE[chave]).join(""));
      const fonte = FONTES.find((f) => f.key === chave);
      btn.outerHTML = rodapeSecaoHtml(fonte, bloco);
      bindMostrarMais(alvo);
      bindResultadosLinhas(alvo);
    });
  });
}

function bindResultadosLinhas(alvo) {
  alvo.querySelectorAll("[data-ir-view]:not([data-ligado])").forEach((el) => {
    el.setAttribute("data-ligado", "1");
    el.addEventListener("click", async () => {
      const view = el.getAttribute("data-ir-view");
      const mesId = Number(el.getAttribute("data-ir-mes"));
      const ano = Number(el.getAttribute("data-ir-ano"));
      if (mesId) {
        if (ano && ano !== state.year) await setYear(ano);
        state.monthId = mesId;
      }
      navigate(view);
    });
  });
}
