import { get, post } from "../api.js";
import { fmtBRL, fmtUSD, fmtPct, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { openModal, toast, botaoOcupado } from "../ui.js";
import { CATEGORIAS as CATEGORIAS_APP } from "../categorias.js";
import {
  REGRAS, REFERENCIAS, CATEGORIAS, itemValido, simularModo, comboIdeal, fatorValorPresente, custoCarro, fatores,
} from "./simulador-paraguai-calc.js";

// Aba "Compra no Paraguai" da tela Simuladores (simulacao.js): vale mais comprar
// aqui ou ir buscar — de carro, de ônibus ou de avião? As CONTAS moram em
// simulador-paraguai-calc.js (puro, testável fora do navegador), junto com as
// regras da Receita; este arquivo desenha, guarda o rascunho e registra a viagem.
//
// O que carrega a tela:
// - COMBO: vários itens, cada um com um interruptor "no combo". A viagem é um
//   custo fixo, e quanto mais itens a dividem, menor a fatia de cada um — o card
//   "A viagem no combo" mostra essa diluição e o volume a partir do qual ela se paga.
// - DIVISÃO: em cada modo, cada unidade vai pro Paraguai (cota da bagagem) ou
//   pro free shop (limite próprio), e pra bagagem de UMA pessoa — a cota é
//   individual e intransferível.
// - PARCELADO: preço do Brasil em N vezes sem juros entra a valor de hoje, com o
//   rendimento do dinheiro parado (vem do CDI do app).
// - COMBO IDEAL: o que tirar do combo pra ficar mais barato.
// - REGISTRAR: depois da viagem, lança as compras no Cartão, o imposto em
//   Pagamentos e cria os itens no Inventário (origem internacional).
//
// O rascunho não vai pro banco: fica no `localStorage`, mesma regra do
// `inventario.pref`. O que vai pro banco é só o que "Registrar" grava, pelas
// rotas de sempre (/api/lancamentos, /api/equipamentos) — sem rota nova.

const MODOS = [
  { key: "carro", nome: "Carro", icone: "car", porPessoa: false },
  { key: "onibus", nome: "Ônibus", icone: "bus", porPessoa: true },
  { key: "aereo", nome: "Avião", icone: "plane", porPessoa: true },
];
const LUGAR_FS = { aereo: "free shop", terrestre: "loja franca" };
const ROTULO_FS = { aereo: "Passar no free shop do desembarque", terrestre: "Passar na loja franca de fronteira (Foz)" };

// Por onde a compra ENTRA no Brasil — é isso que decide cota e free shop, não o
// meio de transporte (ver o topo de simulador-paraguai-calc.js). Carro e ônibus
// entram pela ponte; o avião só entra "por via aérea" se a volta for num voo
// internacional saindo do Paraguai — voando até Foz, a compra passa pela ponte.
function viaDe(m) {
  return m.key === "aereo" && st.modos.aereo.internacional ? "aereo" : "terrestre";
}

// ── rascunho ────────────────────────────────────────────────────────────────
// Guardado como TEXTO dos campos (campo vazio continua vazio na volta, em vez de
// virar "0"). v1 era um produto só; é convertido num combo de um item.
const PREF = "simulador.paraguai";
let st = null;
let cdiRef = null; // { pct, nome, ano } — o CDI mais recente do app, pro padrão da taxa

function novoItem(dados = {}) {
  return {
    id: Math.random().toString(36).slice(2, 9), nome: "", categoria: "geral", litros: "",
    qtd: "1", brasil: "", parcelas: "1", py: "", fs: "", on: true, ...dados,
  };
}

function carregar(dolarCambio) {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREF) || "{}") || {}; } catch { /* sem rascunho */ }
  let itens = Array.isArray(p.itens) ? p.itens.map((it) => novoItem(it)) : null;
  if (!itens) {
    itens = (p.brasil || p.py_usd)
      ? [novoItem({ nome: "Produto", brasil: p.brasil || "", py: p.py_usd || "", fs: p.aereo?.freeshop || "" })]
      : [novoItem()];
  }
  const modos = {};
  for (const m of MODOS) {
    const pm = p.modos?.[m.key] || p[m.key] || {};
    modos[m.key] = {
      transporte: m.key === "carro" ? "" : (pm.transporte ?? ""), translado: pm.translado ?? "",
      fs: pm.fs ?? true, mala: pm.mala ?? "", internacional: pm.internacional ?? false,
      consumoKm: pm.consumoKm ?? "", litro: pm.litro ?? "",
      // O carro tinha um campo só ("combustível, pedágio e estacionamento");
      // o valor antigo vira o pedágio pra o total continuar o mesmo.
      pedagio: pm.pedagio ?? (m.key === "carro" ? (pm.transporte ?? "") : ""),
    };
  }
  // Até a v3, distância, hospedagem e consumação eram por modo. Hospedagem e
  // consumação são uma MÉTRICA da viagem, a mesma pros três; a distância é da
  // cidade de quem vai. Vale o primeiro modo que tinha o campo preenchido.
  const doPrimeiro = (campo) => {
    for (const m of MODOS) {
      const v = (p.modos?.[m.key] || p[m.key] || {})[campo];
      if (v !== undefined && v !== "") return v;
    }
    return "";
  };
  return {
    dolar: dolarCambio != null ? String(dolarCambio) : (p.dolar ?? ""),
    iof: p.iof ?? String(3.5),
    pessoas: p.pessoas ?? "1",
    cambio_fs: p.cambio_fs ?? "",
    cambio_lf: p.cambio_lf ?? "",
    // Vazio = usar o CDI do app (e é por isso que só o que foi DIGITADO fica
    // gravado: o CDI muda todo mês e não deve congelar no rascunho).
    taxa_mes: p.taxa_mes ?? "",
    km: p.km ?? doPrimeiro("km"),
    hospedagem: p.hospedagem ?? doPrimeiro("hospedagem"),
    consumo: p.consumo ?? doPrimeiro("consumo"),
    itens, modos,
  };
}

function salvar() {
  try { localStorage.setItem(PREF, JSON.stringify({ v: 4, ...st })); } catch { /* sem espaço/bloqueado */ }
}

const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) && n > 0 ? n : 0; };

function taxaMesPct() {
  return st.taxa_mes !== "" ? num(st.taxa_mes) : (cdiRef?.pct || 0);
}

function contexto() {
  return {
    dolar: num(st.dolar), iof: num(st.iof), pessoas: Math.max(1, Math.floor(num(st.pessoas)) || 1),
    cambioFs: num(st.cambio_fs), cambioLf: num(st.cambio_lf), taxaMes: taxaMesPct() / 100,
  };
}

function itensNumericos() {
  return st.itens.map((it) => ({
    id: it.id, nome: it.nome.trim(), on: it.on, categoria: it.categoria || "geral", litros: num(it.litros),
    qtd: Math.max(0, Math.floor(num(it.qtd))), brasil: num(it.brasil), parcelas: Math.max(1, Math.floor(num(it.parcelas)) || 1),
    py: num(it.py), fs: num(it.fs),
  }));
}

// Campo digitado ou, vazio, a referência de REFERENCIAS — com `auto` dizendo
// qual dos dois, pra tela marcar o automático com "≈".
const ouRef = (txt, ref) => (num(txt) > 0 ? { v: num(txt), auto: false } : { v: ref, auto: true });

// Os custos de um modo já com os valores automáticos aplicados, e as partes
// pra mostrar na linha "Viagem". Hospedagem e consumação são da viagem, não do
// modo: as mesmas pros três.
function custosDe(m) {
  const c = st.modos[m.key];
  const n = Math.max(1, Math.floor(num(st.pessoas)) || 1);
  const km = num(st.km);
  const R = REFERENCIAS;
  const comuns = { hospedagem: num(st.hospedagem), consumo: num(st.consumo) };
  if (m.key === "carro") {
    const consumoKm = ouRef(c.consumoKm, R.consumoKmL);
    const litro = ouRef(c.litro, R.gasolinaLitro);
    const carro = custoCarro({ km, consumo: consumoKm.v, litro: litro.v, pedagio: num(c.pedagio) });
    return { ...comuns, transporte: carro.total, translado: 0, mala: 0, carro, km,
      auto: { consumoKm, litro }, partes: [["combustível", carro.combustivel], ["pedágio", carro.pedagio]] };
  }
  if (m.key === "onibus") {
    const passagem = ouRef(c.transporte, km ? Math.round(2 * km * R.onibusPorKm) : 0);
    const translado = ouRef(c.translado, R.travessiaPessoaIdaVolta * n);
    return { ...comuns, transporte: passagem.v, translado: translado.v, mala: 0, km,
      auto: { transporte: passagem, translado },
      partes: [[`passagens${n > 1 ? ` (${n})` : ""}`, passagem.v * n], ["travessia", translado.v]] };
  }
  const intl = !!c.internacional;
  const passagem = ouRef(c.transporte, intl ? R.aviaoInternacionalIdaVolta : Math.round(2 * R.aviaoDomesticoTrecho));
  const translado = ouRef(c.translado, intl
    ? R.transladoAgtIdaVolta
    : Math.round(2 * R.uberAeroportoFozTrecho + R.travessiaPessoaIdaVolta * n));
  return { ...comuns, transporte: passagem.v, translado: translado.v, mala: num(c.mala), km,
    auto: { transporte: passagem, translado },
    partes: [[`passagens${n > 1 ? ` (${n})` : ""}`, passagem.v * n], ["translado", translado.v], ...(num(c.mala) > 0 ? [["mala", num(c.mala)]] : [])] };
}

function modoCalc(m) {
  const k = custosDe(m);
  return {
    key: m.key, nome: m.nome, via: viaDe(m), voo: m.key === "aereo", porPessoa: m.porPessoa, usaFs: !!st.modos[m.key].fs,
    custos: { transporte: k.transporte, translado: k.translado, mala: k.mala, hospedagem: k.hospedagem, consumo: k.consumo },
  };
}

// O CDI mais recente JÁ PREENCHIDO até hoje (o do mês em aberto costuma estar
// em zero até o Banco Central publicar).
async function carregarCdi() {
  try {
    const hoje = new Date();
    const idxHoje = hoje.getFullYear() * 12 + hoje.getMonth() + 1;
    const meses = (await get("/api/months"))
      .filter((m) => m.cdi > 0 && m.ano * 12 + m.ordem <= idxHoje)
      .sort((a, b) => (b.ano * 12 + b.ordem) - (a.ano * 12 + a.ordem));
    if (meses.length) cdiRef = { pct: meses[0].cdi * 100, nome: meses[0].nome, ano: meses[0].ano };
  } catch { /* sem meses: a taxa fica no que for digitado */ }
}

// ── montagem ────────────────────────────────────────────────────────────────

export async function renderParaguai(box) {
  let dolarCambio = null;
  try {
    const moedas = await get("/api/cambio");
    const usd = moedas.find((m) => (m.sigla || "").toUpperCase() === "USD");
    if (usd && usd.valor_brl > 0) dolarCambio = usd.valor_brl;
  } catch { /* sem câmbio: fica o digitado */ }
  await carregarCdi();
  st = carregar(dolarCambio);

  box.innerHTML = esqueletoHtml(dolarCambio);
  desenharItens(box);
  recalcular(box);

  // Um listener só, no contêiner: cada campo diz o que é por data-*. A lista de
  // itens só é redesenhada ao adicionar/remover/trocar categoria — redesenhá-la
  // a cada tecla mataria o foco do campo em que se está digitando. O recálculo
  // de digitação espera a pessoa parar (140 ms): cada rodada simula os três
  // modos, o marginal de cada item e o combo ideal.
  let espera = null;
  box.addEventListener("input", (ev) => {
    const el = ev.target;
    const valor = el.type === "checkbox" ? el.checked : el.value;
    let redesenhar = false;
    if (el.dataset.k) st[el.dataset.k] = valor;
    else if (el.dataset.item) {
      const it = st.itens.find((x) => x.id === el.dataset.item);
      if (!it) return;
      it[el.dataset.f] = valor;
      // Trocar a categoria mostra/esconde o campo de volume. Garrafa de vinho é
      // 750 ml; já vir preenchido poupa digitar em toda linha.
      if (el.dataset.f === "categoria") {
        if (valor === "bebida" && !num(it.litros)) it.litros = "0.75";
        redesenhar = true;
      }
    } else if (el.dataset.modo) {
      st.modos[el.dataset.modo][el.dataset.f] = valor;
      // Trocar a variante do avião muda rótulos, cota e loja do card inteiro.
      if (el.dataset.f === "internacional") {
        const m = MODOS.find((x) => x.key === el.dataset.modo);
        box.querySelector(`#py-modo-${m.key}`).innerHTML = modoHtml(m);
      }
    } else return;
    salvar();
    if (redesenhar) desenharItens(box);
    clearTimeout(espera);
    if (el.type === "checkbox" || el.tagName === "SELECT") recalcular(box);
    else espera = setTimeout(() => recalcular(box), 140);
  });
  box.addEventListener("click", (ev) => {
    const alvo = ev.target.closest("[data-acao]");
    if (!alvo) return;
    const acao = alvo.dataset.acao;
    if (acao === "add-item") {
      st.itens.push(novoItem());
      desenharItens(box);
      box.querySelector(`[data-item="${st.itens[st.itens.length - 1].id}"][data-f="nome"]`)?.focus();
    } else if (acao === "rm-item") {
      st.itens = st.itens.filter((x) => x.id !== alvo.dataset.id);
      if (!st.itens.length) st.itens.push(novoItem());
      desenharItens(box);
    } else if (acao === "aplicar-ideal") {
      const tirar = new Set(alvo.dataset.ids.split(","));
      for (const it of st.itens) if (tirar.has(it.id)) it.on = false;
      desenharItens(box);
    } else if (acao === "registrar") {
      abrirRegistro(MODOS.find((m) => m.key === alvo.dataset.modo), alvo);
      return;
    } else return;
    salvar();
    recalcular(box);
  });
}

function campo(label, attrs, valor, { step = "0.01", min = "0", placeholder = "" } = {}) {
  return `<div class="field" style="flex:1;min-width:0"><label>${label}</label>
    <input class="input" type="number" inputmode="decimal" step="${step}" min="${min}" value="${escapeHtml(valor)}" placeholder="${placeholder}" ${attrs}></div>`;
}
// `align-items:flex-end`: se um rótulo quebra em duas linhas e o vizinho não,
// os campos continuam alinhados pela base em vez de um ficar mais baixo.
const linha = (...filhos) => `<div style="display:flex;align-items:flex-end;gap:10px;margin-top:10px">${filhos.join("")}</div>`;
const nota = (html, extra = "") => `<div style="font-size:11.5px;color:var(--color-neutral-600);line-height:1.45;${extra}">${html}</div>`;
const usd = (v) => `<span class="privacy-value">${fmtUSD(v)}</span>`;
const brl = (v) => `<span class="privacy-value">${fmtBRL(v)}</span>`;
const pctTxt = (v) => v.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

function esqueletoHtml(dolarCambio) {
  const cdiTxt = cdiRef ? `${pctTxt(cdiRef.pct)}% (CDI de ${cdiRef.nome.toLowerCase()}/${cdiRef.ano})` : "";
  return `
    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">Câmbio, viajantes e dinheiro</div>
      ${linha(campo("Dólar (R$)", 'data-k="dolar"', st.dolar, { step: "0.0001" }), campo("IOF + spread (%)", 'data-k="iof"', st.iof))}
      ${linha(
        campo("Pessoas na viagem", 'data-k="pessoas"', st.pessoas, { step: "1", min: "1" }),
        campo("Rendimento (% ao mês)", 'data-k="taxa_mes"', st.taxa_mes, { step: "0.01", placeholder: cdiRef ? pctTxt(cdiRef.pct) : "ex.: 1" }),
      )}
      ${linha(
        campo("Free shop (R$/US$)", 'data-k="cambio_fs"', st.cambio_fs, { step: "0.0001", placeholder: "opcional" }),
        campo("Loja franca (R$/US$)", 'data-k="cambio_lf"', st.cambio_lf, { step: "0.0001", placeholder: "opcional" }),
      )}
      ${nota(`${dolarCambio ? "Dólar vindo da tela Câmbio. " : "Cadastre USD na tela Câmbio pra o dólar vir preenchido. "}
        3,5% é só o IOF do cartão; o spread do banco costuma somar mais alguns pontos.
        Free shop (aeroporto) e loja franca (fronteira) cobram em real, cada um pelo câmbio da casa — campo vazio usa o dólar + IOF + spread.
        O rendimento traz a valor de hoje o que no Brasil for parcelado${cdiTxt ? `; vazio usa ${cdiTxt}` : ""} — se o dinheiro fica numa aplicação com IR, use um pouco menos.
        A cota é de cada pessoa e não se soma: um item só cabe na cota de quem o traz.`, "margin-top:8px")}
    </div>

    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">A viagem</div>
      ${linha(campo("Da sua cidade até Foz (km, só ida)", 'data-k="km"', st.km, { step: "1", placeholder: "ex.: 1050 (São Paulo)" }))}
      ${linha(campo("Hospedagem (total)", 'data-k="hospedagem"', st.hospedagem), campo("Consumação (total)", 'data-k="consumo"', st.consumo))}
      ${nota("Valem pros três modos. A distância calcula o combustível do carro e estima a passagem de ônibus; hospedagem e consumação são uma métrica da viagem, iguais em todo modo.", "margin-top:8px")}
    </div>

    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">Itens do combo</div>
      <div id="py-itens-resumo" style="font-size:11.5px;color:var(--color-neutral-600);margin-top:2px"></div>
      <div id="py-itens"></div>
      <button type="button" class="btn btn-secondary btn-block" style="justify-content:center;margin-top:12px" data-acao="add-item">${icon("plus", { size: 16 })}Adicionar item</button>
      ${nota("Preços por unidade. Deixe o free shop vazio se o item não existe lá. Parcelas = em quantas vezes sem juros dá pra comprar aqui. O interruptor tira o item do combo sem apagá-lo.", "margin-top:10px")}
    </div>

    <div id="py-comparacao"></div>
    <div id="py-sugestao"></div>
    <div id="py-combo"></div>

    ${MODOS.map((m) => `<div id="py-modo-${m.key}">${modoHtml(m)}</div>`).join("")}

    ${nota(`A cota vale uma vez a cada 30 dias e só pra bagagem que volta com você — mandar por
      transportadora ou Correios não usa a cota. O que passar dela paga 50% em dólar, declarado
      no e-DBV (a Receita converte pela taxa dela).
      <b>Bebida alcoólica</b>: 12 L por pessoa na bagagem (16 garrafas de vinho de 750 ml), fora do limite de
      unidades dos outros itens; no free shop do aeroporto, 24 unidades com até 12 do mesmo tipo (cada item
      conta como um tipo aqui — duas linhas de vinho tinto somam juntas na vida real).
      <b>Eletrônico</b>: quase nunca tem garantia no Brasil; drone, rádio e qualquer coisa que transmita
      precisa de homologação da Anatel pra uso legal aqui (drone acima de 250 g também de cadastro na ANAC);
      confira a voltagem e o padrão de tomada.
      <b>Valores automáticos</b> (campo vazio, marcado com ≈): gasolina R$ ${pctTxt(REFERENCIAS.gasolinaLitro)}/L (média nacional ANP, set/2026);
      consumo ${REFERENCIAS.consumoKmL} km/l; ônibus R$ ${pctTxt(REFERENCIAS.onibusPorKm)}/km por trecho (São Paulo–Foz sai R$ 300–340);
      avião até Foz 2 × R$ ${pctTxt(REFERENCIAS.aviaoDomesticoTrecho)} (tarifa média doméstica ANAC, ago/2026 — média do Brasil, não da sua rota);
      voo internacional ≈ R$ ${REFERENCIAS.aviaoInternacionalIdaVolta.toLocaleString("pt-BR")} (Guarulhos–Ciudad del Este a partir de R$ 1.540);
      Uber aeroporto de Foz ↔ centro R$ ${REFERENCIAS.uberAeroportoFozTrecho} por trecho; travessia da ponte de ônibus R$ ${REFERENCIAS.travessiaPessoaIdaVolta} ida e volta por pessoa;
      táxi do aeroporto de Ciudad del Este R$ ${REFERENCIAS.transladoAgtIdaVolta} ida e volta (estimativa — confira).
      Todo valor automático é aproximado: digitar o seu substitui.`, "margin:4px 2px 8px")}
  `;
}

function modoHtml(m) {
  const c = st.modos[m.key];
  const via = viaDe(m);
  const at = (f) => `data-modo="${m.key}" data-f="${f}"`;
  let campos;
  if (m.key === "carro") {
    campos = `${linha(campo("Consumo (km/l)", at("consumoKm"), c.consumoKm, { step: "0.1" }), campo("Litro (R$)", at("litro"), c.litro))}
      ${linha(campo("Pedágio + estac. (ida e volta)", at("pedagio"), c.pedagio))}`;
  } else if (m.key === "onibus") {
    campos = linha(campo("Passagem ida e volta (por pessoa)", at("transporte"), c.transporte), campo("Travessia da ponte (total)", at("translado"), c.translado));
  } else {
    const intl = !!c.internacional;
    campos = `
      <label style="display:flex;align-items:center;gap:10px;margin-top:12px;font-size:13px;cursor:pointer">
        <span style="flex:1">Volta num voo internacional saindo do Paraguai<span style="display:block;font-size:11px;color:var(--color-neutral-600)">Ciudad del Este → Guarulhos, p.ex. — é o único jeito de ter a cota aérea</span></span>
        <input type="checkbox" ${at("internacional")} ${intl ? "checked" : ""}>
      </label>
      ${linha(campo(intl ? "Passagem até Ciudad del Este (ida e volta, por pessoa)" : "Passagem até Foz (ida e volta, por pessoa)", at("transporte"), c.transporte))}
      ${linha(campo(intl ? "Táxi do aeroporto (total)" : "Uber + travessia (total)", at("translado"), c.translado), campo("Mala despachada (total)", at("mala"), c.mala))}`;
  }
  return `
    <div class="card elev-sm" style="margin-bottom:14px">
      <div style="display:flex;align-items:center;gap:10px">
        ${icon(m.icone, { size: 22 })}
        <div style="flex:1;font:700 15px var(--font-heading)">${m.nome}</div>
        <span class="tag tag-neutral">cota US$ ${REGRAS.cota[via].toLocaleString("pt-BR")}/pessoa</span>
      </div>
      ${campos}
      <div id="py-nota-${m.key}" style="margin-top:8px"></div>
      <label style="display:flex;align-items:center;gap:10px;margin-top:12px;font-size:13px;cursor:pointer">
        <span style="flex:1">${ROTULO_FS[via]}<span style="display:block;font-size:11px;color:var(--color-neutral-600)">limite próprio de US$ ${REGRAS.freeShop[via].toLocaleString("pt-BR")} por pessoa, fora da cota</span></span>
        <input type="checkbox" ${at("fs")} ${c.fs ? "checked" : ""}>
      </label>
      <div id="py-res-${m.key}" style="margin-top:12px"></div>
    </div>`;
}

function desenharItens(box) {
  box.querySelector("#py-itens").innerHTML = st.itens.map((it, i) => {
    const at = (f) => `data-item="${it.id}" data-f="${f}"`;
    return `
    <div style="${i ? "border-top:1px solid var(--color-divider);" : ""}padding:12px 0 2px;margin-top:${i ? 10 : 4}px">
      <div style="display:flex;align-items:center;gap:10px">
        <input type="checkbox" title="No combo" ${at("on")} ${it.on ? "checked" : ""}>
        <input class="input" style="flex:1;min-width:0" ${at("nome")} value="${escapeHtml(it.nome)}" placeholder="Item ${i + 1} (ex.: PS5, drone, vinho)">
        <button type="button" class="btn btn-ghost btn-icon" aria-label="Remover item" data-acao="rm-item" data-id="${it.id}">${icon("trash", { size: 17 })}</button>
      </div>
      <div data-item-corpo="${it.id}" style="${it.on ? "" : "opacity:.5"}">
        ${linha(
          `<div class="field" style="flex:1;min-width:0"><label>Categoria</label>
            <select class="input" ${at("categoria")}>
              ${Object.entries(CATEGORIAS).map(([k, r]) => `<option value="${k}" ${(it.categoria || "geral") === k ? "selected" : ""}>${r}</option>`).join("")}
            </select></div>`,
          campo("Qtd", at("qtd"), it.qtd, { step: "1", min: "1" }),
        )}
        ${linha(campo("No Brasil (R$ un.)", at("brasil"), it.brasil), campo("Parcelas no Brasil", at("parcelas"), it.parcelas, { step: "1", min: "1", placeholder: "1" }))}
        ${linha(campo("Paraguai (US$ un.)", at("py"), it.py), campo("Free shop (US$ un.)", at("fs"), it.fs, { placeholder: "opcional" }))}
        ${it.categoria === "bebida" ? linha(campo("Volume (L por unidade)", at("litros"), it.litros, { step: "0.05", placeholder: "0,75" })) : ""}
        <div id="py-item-res-${it.id}" style="margin-top:8px"></div>
      </div>
    </div>`;
  }).join("");
}

// ── resultados ──────────────────────────────────────────────────────────────

function simularTudo() {
  const ctx = contexto();
  const todos = itensNumericos();
  const combo = todos.filter((it) => it.on && itemValido(it));
  const modos = MODOS.map((m) => ({ def: m, calc: modoCalc(m) }));
  const pronto = ctx.dolar > 0 && combo.length > 0;
  const sims = pronto ? modos.map((m) => ({ ...m, r: simularModo(m.calc, combo, ctx) })) : [];
  const melhor = sims.length ? sims.reduce((a, b) => (b.r.total < a.r.total ? b : a)) : null;
  return { ctx, todos, combo, modos, pronto, sims, melhor };
}

function recalcular(box) {
  const { ctx, todos, combo, modos, pronto, sims, melhor } = simularTudo();

  const noCombo = todos.filter((it) => it.on);
  box.querySelector("#py-itens-resumo").innerHTML =
    `${noCombo.length} de ${todos.length} no combo${combo.length ? ` · ${brl(combo.reduce((s, it) => s + it.brasil * it.qtd, 0))} no Brasil` : ""}`;
  for (const it of todos) {
    const corpo = box.querySelector(`[data-item-corpo="${it.id}"]`);
    if (corpo) corpo.style.opacity = it.on ? "" : ".5";
    const alvo = box.querySelector(`#py-item-res-${it.id}`);
    if (alvo) alvo.innerHTML = estadoItemHtml(it, melhor, ctx);
  }
  for (const m of MODOS) atualizarAutomaticos(box, m);

  box.querySelector("#py-comparacao").innerHTML = pronto ? comparacaoHtml(sims) : `
    <div class="card elev-sm" style="margin-bottom:14px"><div class="card-kicker">Comparação</div>
      ${nota(ctx.dolar > 0 ? "Coloque no combo pelo menos um item com preço no Brasil e lá fora (Paraguai ou free shop)." : "Preencha o dólar.", "margin-top:6px;font-size:13px")}</div>`;
  box.querySelector("#py-sugestao").innerHTML = pronto ? sugestaoHtml(modos.map((m) => m.calc), combo, ctx, melhor) : "";
  box.querySelector("#py-combo").innerHTML = pronto ? comboHtml(melhor) : "";
  for (const m of MODOS) {
    const s = sims.find((x) => x.def.key === m.key);
    box.querySelector(`#py-res-${m.key}`).innerHTML = s ? detalheHtml(s, ctx) : "";
  }
}

// Campo vazio mostra, no próprio placeholder, o valor automático que está
// valendo ("≈ 6,52") — e a nota embaixo explica a conta. Roda a cada recálculo
// porque os automáticos dependem de outros campos (distância, pessoas).
const aprox = (v) => `≈ ${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}`;

function atualizarAutomaticos(box, m) {
  const k = custosDe(m);
  for (const [campoNome, ref] of Object.entries(k.auto)) {
    const el = box.querySelector(`[data-modo="${m.key}"][data-f="${campoNome}"]`);
    if (el) el.placeholder = ref.auto ? (ref.v > 0 ? aprox(ref.v) : "informe a distância") : "";
  }
  const alvo = box.querySelector(`#py-nota-${m.key}`);
  if (alvo) alvo.innerHTML = notaModoHtml(m, k);
}

function notaModoHtml(m, k) {
  const n = Math.max(1, Math.floor(num(st.pessoas)) || 1);
  if (m.key === "carro") {
    if (!k.km) return nota("Informe a distância até Foz (card “A viagem”) pra calcular o combustível.");
    return nota(`Combustível: 2 × ${k.km.toLocaleString("pt-BR")} km ÷ ${pctTxt(k.auto.consumoKm.v)} km/l × ${brl(k.auto.litro.v)} = ${brl(k.carro.combustivel)}
      ${k.carro.pedagio > 0 ? ` + pedágio ${brl(k.carro.pedagio)} = <b>${brl(k.carro.total)}</b>` : ""}.
      O carro atravessa a ponte com as compras — sem translado.`);
  }
  if (m.key === "onibus") {
    const partes = [];
    if (k.auto.transporte.auto) {
      partes.push(k.km
        ? `Passagem estimada: 2 × ${k.km.toLocaleString("pt-BR")} km × ${brl(REFERENCIAS.onibusPorKm)}/km = ${brl(k.auto.transporte.v)} por pessoa.`
        : "Informe a distância até Foz (card “A viagem”) pra estimar a passagem — ou digite o preço.");
    }
    if (k.auto.translado.auto) partes.push(`Travessia: ônibus da rodoviária até a ponte, ${brl(REFERENCIAS.travessiaPessoaIdaVolta)} ida e volta × ${n} pessoa${n > 1 ? "s" : ""}.`);
    return partes.length ? nota(partes.join(" ")) : "";
  }
  const intl = !!st.modos.aereo.internacional;
  const quota = intl
    ? "Voltando num voo internacional do Paraguai, a compra entra no Brasil pelo aeroporto: cota aérea de US$ 1.000 e free shop no desembarque."
    : "Voando até Foz, a compra entra no Brasil pela <b>ponte</b>: a cota é a terrestre, de US$ 500, igual à de carro e ônibus — o avião só troca o tempo de estrada pela passagem.";
  const partes = [quota];
  if (k.auto.transporte.auto) {
    partes.push(intl
      ? `Passagem: ≈ ${brl(REFERENCIAS.aviaoInternacionalIdaVolta)} (a partir de R$ 1.540 saindo de São Paulo).`
      : `Passagem: 2 × ${brl(REFERENCIAS.aviaoDomesticoTrecho)}, a tarifa média doméstica da ANAC — a da sua rota pode ser bem diferente.`);
  }
  if (k.auto.translado.auto) {
    partes.push(intl
      ? `Translado: táxi aeroporto ↔ centro de Ciudad del Este (26 km), ≈ ${brl(REFERENCIAS.transladoAgtIdaVolta)} ida e volta — estimativa, confira.`
      : `Translado: Uber aeroporto ↔ centro (2 × ${brl(REFERENCIAS.uberAeroportoFozTrecho)}) + travessia da ponte (${brl(REFERENCIAS.travessiaPessoaIdaVolta)} × ${n}).`);
  }
  return nota(partes.join(" "));
}

function nomeRota(s) {
  const via = viaDe(s.def);
  const fs = s.r.fsUsd > 0 ? ` + ${LUGAR_FS[via]}` : "";
  const nome = s.def.key === "aereo" ? (via === "aereo" ? "avião (voo internacional)" : "avião até Foz") : s.def.nome.toLowerCase();
  return `Ir de ${nome}${fs}`;
}

// Variação com sinal: verde se economiza, vermelho se sai mais caro. O
// `font-size:` inline (e não o atalho `font:`) é o que faz o Ônix tratá-la como
// variação (ver a §16 de onix-components.css).
function variacaoHtml(v, tamanho = 12.5) {
  const cor = v >= 0 ? "var(--color-positivo)" : "var(--color-negativo)";
  const txt = v >= 0 ? `+${fmtBRL(v)}` : `-${fmtBRL(-v)}`;
  return `<span class="privacy-value" style="font-size:${tamanho}px;font-weight:600;color:${cor};white-space:nowrap">${txt}</span>`;
}

function onde(l) {
  const partes = [];
  if (l.qPy) partes.push(`${l.qPy} no Paraguai`);
  if (l.qFs) partes.push(`${l.qFs} no free shop`);
  if (l.qBr) partes.push(`${l.qBr} no Brasil`);
  return partes.join(" · ");
}

// Linha embaixo de cada item: onde ele sai mais barato NO MELHOR MODO, quanto da
// viagem ele carrega e quanto economiza depois disso.
function estadoItemHtml(it, melhor, ctx) {
  if (!it.on) return nota("Fora do combo.");
  if (!(it.qtd > 0)) return nota("Informe a quantidade.");
  if (!(it.brasil > 0)) return nota("Falta o preço no Brasil pra comparar.");
  if (!(it.py > 0 || it.fs > 0)) return nota("Falta o preço no Paraguai ou no free shop.");
  // Parcelado: quanto o preço daqui vale hoje. Sem rendimento informado, avisa
  // em vez de fingir que 10x vale o mesmo que à vista.
  let parcelado = "";
  if (it.parcelas > 1) {
    const hoje = it.brasil * it.qtd * fatorValorPresente(it.parcelas, ctx.taxaMes);
    parcelado = ctx.taxaMes > 0
      ? nota(`Em ${it.parcelas}x aqui: ${brl(it.brasil * it.qtd)} valem ${brl(hoje)} hoje, rendendo ${pctTxt(ctx.taxaMes * 100)}% ao mês — é esse valor que entra na comparação.`, "margin-bottom:4px")
      : nota("Informe o rendimento (% ao mês) pra o parcelado entrar a valor de hoje.", "margin-bottom:4px");
  }
  if (!melhor) return parcelado;
  const l = melhor.r.linhas.find((x) => x.item.id === it.id);
  if (!l) return parcelado;
  // Dois números de propósito. O grande é com a fatia da viagem e do imposto
  // (rateio: o que o item "paga" do combo). O de baixo é o MARGINAL — quanto o
  // combo ganha com ele dentro — e só aparece quando conta outra história: um
  // item vermelho no rateio ainda pode valer entrar (a viagem acontece de
  // qualquer jeito, ele só a divide), e um verde pode estar custando imposto
  // cheio na margem.
  const antes = l.marginal !== undefined && Math.sign(l.marginal) !== Math.sign(l.economia)
    ? `<div style="font-size:11px;color:var(--color-neutral-600);margin-top:2px">no combo ${variacaoHtml(l.marginal, 11)} — ${l.marginal > 0 ? "vale entrar: ajuda a pagar a viagem" : "não vale entrar: sai mais barato comprar aqui"}</div>`
    : "";
  return `${parcelado}<div style="display:flex;align-items:baseline;gap:8px;font-size:11.5px;color:var(--color-neutral-600)">
    <span style="flex:1;min-width:0">De ${melhor.def.nome.toLowerCase()}: ${onde(l)}${l.viagem > 0.005 ? ` · fatia da viagem ${brl(l.viagem)}` : ""}</span>
    ${variacaoHtml(l.economia, 12)}
  </div>${antes}${l.marginal !== undefined && l.marginal <= 0 ? equilibrioHtml(it, melhor, ctx) : ""}`;
}

// "Nada compensa" precisa dizer POR QUÊ, e o jeito mais útil é o preço: até
// quanto o item teria que custar lá pra valer trazer. A conta é a do item
// SOZINHO na mala de uma pessoa: até a cota dela cada US$ custa dólar + IOF,
// acima dela mais os 50% — então o empate é p·fator + max(0, p − cota)·50%·dólar
// = preço daqui. Dividindo a cota com outros itens, o teto é menor, e a frase
// diz isso. Mostra também o preço de lá já em reais — é o que denuncia um preço
// digitado em real no campo de dólar.
function equilibrioHtml(it, melhor, ctx) {
  const via = viaDe(melhor.def);
  const f = fatores(ctx, via);
  const aqui = it.brasil * fatorValorPresente(it.parcelas, ctx.taxaMes);
  const hoje = (preco, fator) => `Hoje: ${usd(preco)} ≈ ${brl(preco * fator)} (com IOF, antes de imposto) contra ${brl(aqui)} aqui${it.parcelas > 1 ? " a valor de hoje" : ""}.`;
  if (it.py > 0) {
    const cota = REGRAS.cota[via];
    const acima = aqui > cota * f.fatorPy;
    const teto = acima ? (aqui + cota * REGRAS.aliquota * ctx.dolar) / f.fatorAcima : aqui / f.fatorPy;
    return nota(`Pra valer trazer, no Paraguai teria que custar até ${usd(teto)}
      ${acima ? `— já com os 50% sobre o que passa da cota de US$ ${cota.toLocaleString("pt-BR")} de quem trouxer` : `(cabendo na cota de uma pessoa)`};
      dividindo a cota com outros itens, menos. ${hoje(it.py, f.fatorPy)}`, "margin-top:3px");
  }
  return nota(`Pra valer trazer, no ${LUGAR_FS[via]} teria que custar até ${usd(aqui / f.fatorFs)}. ${hoje(it.fs, f.fatorFs)}`, "margin-top:3px");
}

function comparacaoHtml(sims) {
  const r0 = sims[0].r;
  const melhorViagem = sims.reduce((a, b) => (b.r.total < a.r.total ? b : a));
  const parcelado = r0.brasilNominal - r0.brasil > 0.5;
  const opcoes = [
    { nome: "Comprar tudo no Brasil", icone: "shopping-bag", total: r0.brasil, economia: null,
      sub: parcelado ? `a valor de hoje (${brl(r0.brasilNominal)} em parcelas)` : "" },
    ...sims.map((s) => ({ nome: nomeRota(s), icone: s.def.icone, total: s.r.total, economia: s.r.economia })),
  ].sort((a, b) => a.total - b.total);
  return `
    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">Comparação do combo</div>
      <div style="font:700 17px var(--font-heading);margin:6px 0 4px">Vale mais: ${opcoes[0].nome.charAt(0).toLowerCase()}${opcoes[0].nome.slice(1)}</div>
      ${opcoes.map((o, i) => `
        <div class="row" style="${i === opcoes.length - 1 ? "border-bottom:none" : ""}">
          ${icon(o.icone, { size: 18 })}
          <div style="flex:1;min-width:0">
            <div style="font-size:13.5px">${o.nome}</div>
            ${i === 0 || o.economia !== null || o.sub ? `<div style="font-size:11.5px;color:var(--color-neutral-600);display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px">
              ${i === 0 ? `<span class="tag tag-outline" style="padding:1px 8px">mais barato</span>` : ""}
              ${o.economia === null ? "" : `<span>vs Brasil ${variacaoHtml(o.economia)}</span>`}
              ${o.sub ? `<span>${o.sub}</span>` : ""}
            </div>` : ""}
          </div>
          <div class="privacy-value" style="font:700 14px var(--font-heading)">${fmtBRL(o.total)}</div>
        </div>`).join("")}
      ${opcoes[0].economia === null ? porqueNaoHtml(melhorViagem) : ""}
    </div>`;
}

// Quando comprar aqui ganha, a pergunta seguinte é "por quê?". Duas respostas
// possíveis, e elas pedem ações diferentes: o combo não tem desconto nem antes
// da viagem (preço de lá alto demais — cada item diz até quanto teria que
// custar), ou tem, mas pouco pra pagar a viagem (o combo é pequeno — o ponto
// de empate diz quanto falta).
function porqueNaoHtml(s) {
  const r = s.r;
  const nome = nomeRota(s).replace(/^Ir de /, "");
  const texto = r.empate === null
    ? `Por que nada compensa: mesmo antes da viagem, o combo sai mais caro lá do que aqui — com dólar + IOF, cada US$ 1 custa ${brl(r.fatorPy)}${r.excedente > 0 ? ` (${brl(r.fatorAcima)} acima da cota)` : ""}. Embaixo de cada item está até quanto ele teria que custar lá.`
    : `Por que nada compensa: o combo tem ${fmtPct(r.desconto, 1)} de desconto antes da viagem, e a melhor viagem (${nome}) custa ${brl(r.viagem)}. Esse desconto só paga a viagem a partir de ${brl(r.empate)} em compras (preço daqui) — o combo tem ${brl(r.brasilTrazido)}.`;
  return nota(texto, "margin-top:8px;padding-top:8px;border-top:1px solid var(--color-divider);font-size:12.5px");
}

function sugestaoHtml(modos, combo, ctx, melhor) {
  const ideal = comboIdeal(modos, combo, ctx);
  const ganho = melhor.r.total - ideal.total;
  if (!ideal.remover.length || ganho < 1) return "";
  const nomes = ideal.remover.map((i) => escapeHtml(combo[i].nome || "item sem nome"));
  const ids = ideal.remover.map((i) => combo[i].id).join(",");
  const tudo = ideal.remover.length === combo.length;
  const um = ideal.remover.length === 1;
  const modoNome = MODOS.find((m) => m.key === ideal.modo.key).nome.toLowerCase();
  return `
    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">Combo ideal</div>
      <div style="font-size:13.5px;line-height:1.45;margin-top:6px">
        ${tudo
          ? `Com esses preços, <b>nenhuma viagem compensa</b>: comprar tudo no Brasil sai ${brl(ideal.total)}, ${brl(ganho)} a menos que a melhor viagem.`
          : `Deixar de fora <b>${nomes.join(", ")}</b> (comprando no Brasil) e ir de ${modoNome} baixa o total pra ${brl(ideal.total)} — ${brl(ganho)} a menos.
             ${um ? "Esse item custa" : "Esses itens custam"} mais trazendo do que aqui, normalmente por cair acima da cota.`}
      </div>
      ${tudo ? "" : `<button type="button" class="btn btn-secondary btn-block" style="justify-content:center;margin-top:10px" data-acao="aplicar-ideal" data-ids="${ids}">Tirar do combo</button>`}
    </div>`;
}

// Cota e limite: passar é ruim (vermelho). Ponto de empate: passar é o objetivo
// (`passarEBom`, verde).
function barra(usado, limite, passarEBom = false) {
  const pct = limite > 0 ? Math.min(100, (usado / limite) * 100) : 0;
  const passou = usado > limite + 1e-9;
  const cor = passou ? (passarEBom ? "var(--color-positivo)" : "var(--color-negativo)") : "var(--color-accent-400)";
  return `<div style="height:6px;border-radius:3px;background:var(--color-divider);overflow:hidden;margin-top:4px">
    <div style="height:100%;width:${pct}%;background:${cor};border-radius:3px"></div></div>`;
}

// Uso da cota e do free shop: uma barra por pessoa, porque a cota é de cada um
// — uma barra somada mostraria folga que nenhum item consegue usar.
function barrasCotaHtml(r, via) {
  const multi = r.viajantes.length > 1;
  const linhaBarra = (rotulo, usado, limite) => `
    <div style="display:flex;justify-content:space-between;gap:8px;margin-top:10px"><span>${rotulo}</span><span style="white-space:nowrap">${usd(usado)} de ${usd(limite)}</span></div>
    ${barra(usado, limite)}`;
  return r.viajantes.map((v, k) => {
    const quem = multi ? `Pessoa ${k + 1} · ` : "";
    return linhaBarra(`${quem}bagagem`, v.pyUsd, r.cotaPessoa)
      + (r.limiteFsPessoa > 0 ? linhaBarra(`${quem}${LUGAR_FS[via]}`, v.fsUsd, r.limiteFsPessoa) : "");
  }).join("");
}

// A viagem no combo, sempre no MELHOR modo: quanto ela pesa, o desconto médio
// que o combo tem antes dela, e o volume de compra a partir do qual ela se paga.
function comboHtml(melhor) {
  const r = melhor.r;
  const modo = melhor.def.nome.toLowerCase();
  const unidades = r.linhas.reduce((s, l) => s + l.qPy + l.qFs, 0);
  let empate;
  if (r.empate === null) {
    empate = "Antes da viagem, o combo já não tem desconto sobre o Brasil — nenhum volume paga a viagem com esses preços.";
  } else {
    const falta = r.empate - r.brasilTrazido;
    empate = `Com o desconto médio de <b>${fmtPct(r.desconto, 1)}</b> que o combo tem antes da viagem, a viagem de ${modo} se paga a partir de
      ${brl(r.empate)} em compras (preço no Brasil). ${falta > 0
        ? `Faltam ${brl(falta)} — mantido esse desconto, mais itens no combo fazem a viagem compensar.`
        : `O combo já passou desse ponto em ${brl(-falta)}.`}
      ${barra(r.brasilTrazido, r.empate, true)}`;
  }
  const folgas = r.viajantes.map((v) => Math.max(0, r.cotaPessoa - v.pyUsd));
  const folgaMax = Math.max(...folgas);
  const folgaFs = r.viajantes.reduce((s, v) => s + Math.max(0, r.limiteFsPessoa - v.fsUsd), 0);
  const multi = r.viajantes.length > 1;
  const sub = "font-size:11px;color:var(--color-neutral-600)";
  return `
    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">A viagem no combo (${modo})</div>
      <div style="display:flex;gap:12px;margin-top:8px">
        <div style="flex:1"><div style="${sub}">Viagem</div><div class="privacy-value" style="font:700 16px var(--font-heading)">${fmtBRL(r.viagem)}</div>
          <div style="${sub}">${fmtPct(r.viagemPct, 0)} do total</div></div>
        <div style="flex:1"><div style="${sub}">Por unidade trazida</div><div class="privacy-value" style="font:700 16px var(--font-heading)">${fmtBRL(unidades ? r.viagem / unidades : 0)}</div>
          <div style="${sub}">${unidades} unidade${unidades === 1 ? "" : "s"}</div></div>
      </div>
      ${nota(empate, "margin-top:10px;font-size:12.5px")}
      <div style="margin-top:4px;font-size:12.5px">${barrasCotaHtml(r, viaDe(melhor.def))}</div>
      ${nota(`Cada US$ 1 comprado no Paraguai custa ${brl(r.fatorPy)} dentro da cota e ${brl(r.fatorAcima)} acima dela, com os 50%${r.limiteFsPessoa > 0 ? `; no ${LUGAR_FS[viaDe(melhor.def)]}, ${brl(r.fatorFs)}` : ""}.
        Acima da cota, um item só compensa se aqui custar mais de ${brl(r.fatorAcima)} por dólar de lá.
        ${folgaMax > 0.5 ? (multi
          ? ` Um item de até ${usd(folgaMax)} ainda entra sem imposto (é a maior folga de uma pessoa só).`
          : ` Ainda cabem ${usd(folgaMax)} na cota sem imposto.`) : ""}
        ${folgaFs > 0.5 ? ` Sobram ${usd(folgaFs)} de limite no ${LUGAR_FS[viaDe(melhor.def)]}.` : ""}`, "margin-top:10px")}
    </div>`;
}

// Quem leva o quê — só com mais de uma pessoa. É a parte que a Receita confere:
// a cota é de cada bagagem.
function quemLevaHtml(r, via) {
  if (r.viajantes.length < 2) return "";
  const nomeDe = (i) => escapeHtml(r.linhas[i].item.nome || "Item");
  const listar = (unidades) => {
    const cont = new Map();
    for (const u of unidades) cont.set(u.i, (cont.get(u.i) || 0) + 1);
    return [...cont].map(([i, q]) => `${nomeDe(i)}${q > 1 ? ` × ${q}` : ""}`).join(", ");
  };
  return `
    <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--color-divider)">
      <div style="font-size:12.5px;font-weight:600;margin-bottom:2px">Quem leva o quê</div>
      ${r.viajantes.map((v, k) => `
        <div style="font-size:11.5px;color:var(--color-neutral-600);padding:4px 0;line-height:1.45">
          <b style="color:var(--color-text)">Pessoa ${k + 1}</b> · bagagem ${usd(v.pyUsd)} de ${usd(r.cotaPessoa)}${v.excedente > 0 ? ` (<span class="privacy-value">${fmtUSD(v.excedente)}</span> acima)` : ""}
          ${v.py.length ? `<br>${listar(v.py)}` : ""}
          ${v.fs.length ? `<br>${LUGAR_FS[via]}: ${listar(v.fs)} (${usd(v.fsUsd)})` : ""}
          ${!v.py.length && !v.fs.length ? "<br>nada — a cota dessa pessoa sobra inteira" : ""}
        </div>`).join("")}
    </div>`;
}

function detalheHtml(s, ctx) {
  const r = s.r;
  const m = s.def;
  const n = ctx.pessoas;
  const lin = (rotulo, sub, valor, forte = false) => `
    <div style="display:flex;align-items:baseline;gap:10px;padding:5px 0">
      <div style="flex:1;min-width:0"><div style="font-size:13px${forte ? ";font-weight:700" : ""}">${rotulo}</div>
        ${sub ? `<div style="font-size:11px;color:var(--color-neutral-600)">${sub}</div>` : ""}</div>
      <div class="privacy-value" style="font:${forte ? 700 : 600} 13.5px var(--font-heading)">${fmtBRL(valor)}</div>
    </div>`;
  const impostoSub = n > 1
    ? (r.excedente > 0 ? `${usd(r.excedente)} acima das cotas individuais × 50%` : `dentro da cota de cada pessoa (${usd(r.cotaPessoa)})`)
    : (r.excedente > 0 ? `${usd(r.excedente)} acima da cota de ${usd(r.cotaPessoa)} × 50%` : `dentro da cota de ${usd(r.cotaPessoa)}`);
  const via = viaDe(m);
  const k = custosDe(m);
  const partesViagem = k.partes.filter(([, v]) => v > 0).map(([rotulo, v]) => `${rotulo} ${brl(v)}`);
  if (k.hospedagem > 0) partesViagem.push(`hospedagem ${brl(k.hospedagem)}`);
  if (k.consumo > 0) partesViagem.push(`consumação ${brl(k.consumo)}`);
  const aviso = (texto, icone, cor) => `<div style="display:flex;gap:8px;align-items:flex-start;font-size:11.5px;color:${cor};margin-top:8px;line-height:1.4"><span style="flex:none;display:inline-flex">${icon(icone, { size: 15 })}</span><span>${escapeHtml(texto)}</span></div>`;
  return `
    <div style="border-top:1px solid var(--color-divider);padding-top:6px">
      ${r.pyUsd > 0 ? lin("Compras no Paraguai", `${usd(r.pyUsd)} × ${brl(r.fatorPy)}`, r.custoPy) : ""}
      ${r.fsUsd > 0 ? lin(via === "aereo" ? "Free shop do desembarque" : "Loja franca de fronteira", `${usd(r.fsUsd)} × ${brl(r.fatorFs)} · limite ${usd(r.limiteFsPessoa)} por pessoa`, r.custoFs) : ""}
      ${r.custoBr > 0 ? lin("Fica no Brasil", "item que este modo não alcança, ou que sai mais caro lá", r.custoBr) : ""}
      ${lin("Imposto", impostoSub, r.imposto)}
      ${lin("Viagem", partesViagem.join(" · ") || "preencha os custos acima", r.viagem)}
      ${lin("Total", "", r.total, true)}
      <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:12px;color:var(--color-neutral-600);margin-top:2px">
        <span>vs comprar tudo no Brasil</span>${variacaoHtml(r.economia)}
      </div>
      ${r.excedente > 0 ? nota(`Sem declarar e pego na fiscalização: + ${brl(r.multa)} de multa.`, "margin-top:6px") : ""}
      ${r.avisos.map((a) => aviso(a, "alert-triangle", "var(--color-negativo)")).join("")}
      ${r.dicas.map((d) => aviso(d, "plane", "var(--color-neutral-600)")).join("")}
      ${quemLevaHtml(r, via)}
      <details style="margin-top:10px">
        <summary style="cursor:pointer;font-size:12.5px;color:var(--color-accent-400)">Por item</summary>
        ${r.linhas.map((l) => `
          <div style="display:flex;align-items:baseline;gap:10px;padding:7px 0;border-bottom:1px solid var(--color-divider)">
            <div style="flex:1;min-width:0">
              <div style="font-size:13px">${escapeHtml(l.item.nome || "Item")}${l.item.qtd > 1 ? ` × ${l.item.qtd}` : ""}</div>
              <div style="font-size:11px;color:var(--color-neutral-600)">${onde(l)}${l.imposto > 0.005 ? ` · imposto ${brl(l.imposto)}` : ""}${l.viagem > 0.005 ? ` · viagem ${brl(l.viagem)}` : ""}</div>
              <div style="font-size:11px;color:var(--color-neutral-600)">aqui ${brl(l.brasilRef)}${l.item.parcelas > 1 ? ` (${l.item.parcelas}x, a valor de hoje)` : ""} · trazendo ${brl(l.total)} · no combo ${variacaoHtml(l.marginal, 11)}</div>
            </div>
            ${variacaoHtml(l.economia, 12)}
          </div>`).join("")}
        ${nota("O número da direita é o rateio: imposto dividido pelo valor em dólar na bagagem de cada pessoa e viagem pelo quanto cada item custou pra trazer. \"No combo\" é quanto o total cai por ele estar no combo em vez de comprado aqui — é esse que diz se vale levá-lo.", "margin-top:6px")}
      </details>
      <button type="button" class="btn btn-secondary btn-block" style="justify-content:center;margin-top:12px" data-acao="registrar" data-modo="${m.key}">${icon("check", { size: 16 })}Comprei — registrar esta viagem</button>
    </div>`;
}

// ── registrar a viagem ──────────────────────────────────────────────────────
// Depois da viagem, transforma a simulação em dado: uma compra no Cartão por
// item, o imposto em Pagamentos (boleto AVULSO — sem `pontual`/`encerrado_apos`
// o boleto se repetiria todo mês) e os itens no Inventário, como origem
// internacional e ligados à compra do cartão (`lancamento_id`). Os valores vêm
// da simulação mas são editáveis: o que vale é o que foi cobrado de verdade.

// Palpite de categoria do Inventário pelo nome. Só um ponto de partida — a
// folha mostra o seletor.
function categoriaInventario(nome) {
  const n = (nome || "").toLowerCase();
  if (/ps[45]|playstation|xbox|nintendo|switch|console|controle|dualsense|joystick/.test(n)) return "VideoGame";
  if (/notebook|macbook|laptop/.test(n)) return "Notebooks";
  if (/iphone|celular|galaxy|ipad|tablet|smartwatch|apple watch|airpods|fone/.test(n)) return "Dispositivos Móveis";
  if (/placa|gpu|rtx|radeon|ssd|nvme|processador|ryzen|intel|mem[oó]ria|ram|fonte|gabinete/.test(n)) return "Peças PC";
  if (/monitor|teclado|mouse|headset|webcam/.test(n)) return "PC Desktop / Setup";
  return "Outros";
}

async function mesDaData(iso) {
  const [ano, mes] = iso.split("-").map(Number);
  const achar = (lista) => lista.find((m) => m.ano === ano && m.ordem === mes);
  let m = achar(await get("/api/months"));
  if (!m) {
    await post("/api/months", { ano });
    m = achar(await get("/api/months"));
  }
  return m;
}

function hojeIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function abrirRegistro(def, origem) {
  const { combo, ctx, pronto } = simularTudo();
  if (!pronto) { toast("Monte o combo antes de registrar", true); return; }
  const r = simularModo(modoCalc(def), combo, ctx, { marginal: false });
  const trazidos = r.linhas.filter((l) => l.qPy + l.qFs > 0);
  if (!trazidos.length) { toast("Nenhum item vem nesta viagem", true); return; }

  const lugarDe = (l) => [l.qPy ? "Paraguai" : "", l.qFs ? LUGAR_FS[viaDe(def)] : ""].filter(Boolean).join(" + ");
  const opcoesCartao = CATEGORIAS_APP.cartao.map((c) => `<option ${c === "Compras" ? "selected" : ""}>${escapeHtml(c)}</option>`).join("");
  const opcoesInv = (sel) => CATEGORIAS_APP.equipamento.map((c) => `<option ${c === sel ? "selected" : ""}>${escapeHtml(c)}</option>`).join("");
  const interruptor = (id, rotulo, sub, ligado) => `
    <label style="display:flex;align-items:center;gap:10px;margin-top:12px;font-size:13px;cursor:pointer">
      <span style="flex:1">${rotulo}${sub ? `<span style="display:block;font-size:11px;color:var(--color-neutral-600)">${sub}</span>` : ""}</span>
      <input type="checkbox" id="${id}" ${ligado ? "checked" : ""}>
    </label>`;

  const bodyHtml = `
    ${nota("Cria uma compra no Cartão por item, o imposto em Pagamentos e os itens no Inventário (origem internacional). Os valores vêm da simulação — troque pelo que foi cobrado de verdade.")}
    ${linha(
      `<div class="field" style="flex:1;min-width:0"><label>Data da compra</label><input class="input" type="date" id="rg-data" value="${hojeIso()}"></div>`,
      `<div class="field" style="flex:1;min-width:0"><label>Categoria no Cartão</label><select class="input" id="rg-cat">${opcoesCartao}</select></div>`,
    )}
    ${trazidos.map((l, k) => `
      <div style="border-top:1px solid var(--color-divider);margin-top:12px;padding-top:10px">
        <div style="font-size:13.5px;font-weight:600">${escapeHtml(l.item.nome || "Item")}${l.item.qtd > 1 ? ` × ${l.qPy + l.qFs}` : ""}
          <span style="font-weight:400;font-size:11.5px;color:var(--color-neutral-600)"> · ${lugarDe(l)}</span></div>
        ${linha(
          campo("Cobrado no cartão (R$)", `id="rg-valor-${k}"`, (l.custoPy + l.custoFs).toFixed(2)),
          `<div class="field" style="flex:1;min-width:0"><label>Categoria no Inventário</label><select class="input" id="rg-inv-cat-${k}">${opcoesInv(categoriaInventario(l.item.nome))}</select></div>`,
        )}
        ${interruptor(`rg-inv-${k}`, "Criar no Inventário", "", l.item.categoria !== "bebida")}
      </div>`).join("")}
    <div style="border-top:1px solid var(--color-divider);margin-top:12px;padding-top:2px">
      ${interruptor("rg-somar", "Somar imposto e viagem ao valor no Inventário", "o valor pago do item vira cartão + a parte dele no imposto e na viagem", true)}
      ${r.imposto > 0 ? `
        ${interruptor("rg-imp", "Lançar o imposto em Pagamentos", "boleto avulso, já pago, categoria Impostos", true)}
        ${linha(campo("Imposto pago (R$)", 'id="rg-imp-valor"', r.imposto.toFixed(2)))}` : ""}
      ${r.viagem > 0 ? interruptor("rg-viagem", `Lançar os custos da viagem (${brl(r.viagem)}) no Cartão`, "deixe desligado se passagem e hotel já estão lançados", false) : ""}
    </div>`;

  openModal({
    title: `Registrar — ${def.nome.toLowerCase()}`,
    bodyHtml,
    origem,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="rg-ok">Registrar</button>`,
    onMount: (el, close) => {
      const q = (s) => el.querySelector(s);
      q("#rg-ok").addEventListener("click", async (ev) => {
        const data = q("#rg-data").value;
        if (!data) { toast("Informe a data da compra", true); return; }
        const liberar = botaoOcupado(ev.currentTarget, "Registrando…");
        let lancados = 0, criados = 0;
        try {
          const mes = await mesDaData(data);
          if (!mes) throw new Error("mês não encontrado");
          const categoria = q("#rg-cat").value;
          const somar = q("#rg-somar").checked;
          const impostoInformado = q("#rg-imp-valor") ? num(q("#rg-imp-valor").value) : 0;
          // A parte de cada item no imposto acompanha o valor informado (a
          // Receita converte pela taxa dela, e o pago pode diferir do simulado).
          const escalaImposto = r.imposto > 0 ? impostoInformado / r.imposto : 0;

          for (const [k, l] of trazidos.entries()) {
            const valor = num(q(`#rg-valor-${k}`).value);
            const lugar = lugarDe(l);
            let lancamentoId = null;
            if (valor > 0) {
              lancamentoId = (await post("/api/lancamentos", {
                month_id: mes.id, tipo: "cartao", categoria, valor, data_compra: data,
                descricao: `${l.item.nome || "Compra"} (${lugar})`,
              })).id;
              lancados++;
            }
            if (q(`#rg-inv-${k}`).checked) {
              const extra = somar ? l.imposto * escalaImposto + l.viagem : 0;
              await post("/api/equipamentos", {
                item: l.item.nome || "Compra no Paraguai",
                categoria: q(`#rg-inv-cat-${k}`).value,
                qtd: l.qPy + l.qFs,
                valor_compra: Math.round((valor + extra) * 100) / 100,
                valor_unit: 0,
                data_compra: data,
                modalidade: "presencial",
                origem: "internacional",
                forma_pagamento: "cartao",
                lancamento_id: lancamentoId,
                loja: lugar,
                situacao: "em_uso",
                // Loja no Paraguai não dá a garantia legal brasileira (CDC); o
                // free shop e a loja franca ficam no Brasil e dão.
                garantia_legal_dias: l.qPy > 0 ? 0 : 90,
                obs: somar && extra > 0
                  ? `Registrado pelo simulador de compra no Paraguai. Valor pago = cartão ${fmtBRL(valor)} + imposto e viagem ${fmtBRL(extra)}.`
                  : "Registrado pelo simulador de compra no Paraguai.",
              });
              criados++;
            }
          }
          if (q("#rg-imp")?.checked && impostoInformado > 0) {
            await post("/api/lancamentos", {
              month_id: mes.id, tipo: "boleto", categoria: "Impostos", valor: impostoInformado,
              descricao: "Imposto de importação — bagagem (e-DBV)",
              dia_vencimento: Number(data.slice(8, 10)), forma_pagamento: "Boleto",
              pontual: 1, encerrado_apos: 1, pago: 1,
            });
            lancados++;
          }
          if (q("#rg-viagem")?.checked) {
            await post("/api/lancamentos", {
              month_id: mes.id, tipo: "cartao", categoria: "Transporte", valor: Math.round(r.viagem * 100) / 100,
              data_compra: data, descricao: `Viagem ao Paraguai (${def.nome.toLowerCase()})`,
            });
            lancados++;
          }
          close();
          toast(`Registrado: ${lancados} lançamento${lancados === 1 ? "" : "s"} e ${criados} ite${criados === 1 ? "m" : "ns"} no Inventário`);
        } catch (e) {
          liberar();
          const feito = lancados + criados;
          toast(feito ? `Parou no meio (${feito} registros feitos) — confira Cartão e Inventário antes de tentar de novo` : "Não deu pra registrar", true);
        }
      });
    },
  });
}
