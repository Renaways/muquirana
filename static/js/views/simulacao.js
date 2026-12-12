import { get } from "../api.js";
import { fmtBRL } from "../format.js";
import { ensureMonthsLoaded, currentMonth, getMonthById, monthIndex } from "../months.js";
import { linePoints, toPolylineStr, toAreaStr } from "../charts.js";
import { emptyState } from "../empty.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { renderParaguai } from "./simulador-paraguai.js";

const PERIODOS_ANOS = [1, 2, 3, 5, 7, 10];

// Tela "Simuladores": duas calculadoras sem registro, uma por aba. A chave da
// rota continua `simulacao` (atalhos salvos e o APK apontam pra ela). A aba vive
// no hash (`#simulacao?aba=paraguai`) pra sobreviver ao F5 e ao "voltar" — e é
// trocada por replaceState, porque mexer em location.hash re-renderizaria a tela.
const ABAS = [
  { key: "patrimonio", label: "Patrimônio" },
  { key: "paraguai", label: "Compra no Paraguai" },
];

export async function renderSimulacao(params = {}) {
  const root = document.getElementById("view-simulacao");
  root.innerHTML = shell();
  bindAcoesHeader(root);
  const scroll = root.querySelector(".scr-scroll");
  const aba = ABAS.some((a) => a.key === params.aba) ? params.aba : "patrimonio";
  scroll.innerHTML = `
    <div class="seg" role="tablist" style="display:flex;margin-bottom:14px">
      ${ABAS.map((a) => `<label class="seg-opt" style="flex:1;justify-content:center"><input type="radio" name="sim-aba" value="${a.key}" ${a.key === aba ? "checked" : ""}>${a.label}</label>`).join("")}
    </div>
    <div id="sim-corpo"></div>`;
  scroll.querySelectorAll('input[name="sim-aba"]').forEach((r) => r.addEventListener("change", () => {
    history.replaceState(null, "", r.value === "patrimonio" ? "#simulacao" : `#simulacao?aba=${r.value}`);
    montarAba(scroll, r.value);
  }));
  await montarAba(scroll, aba);
}

// Cada troca de aba ganha um contêiner NOVO: o simulador do Paraguai liga um
// listener de `input` no contêiner, e reaproveitá-lo empilharia um por troca.
async function montarAba(scroll, aba) {
  const velho = scroll.querySelector("#sim-corpo");
  const corpo = document.createElement("div");
  corpo.id = "sim-corpo";
  velho.replaceWith(corpo);
  if (aba === "paraguai") return renderParaguai(corpo);
  return renderPatrimonio(corpo);
}

async function renderPatrimonio(box) {
  await ensureMonthsLoaded();
  box.innerHTML = `<div class="loading-hint">Carregando…</div>`;
  const m = currentMonth();
  if (!m) { box.innerHTML = emptyState(null, "Nenhum mês cadastrado"); return; }

  const { salario, gasto, inicial, taxa } = await computeDefaults(m);
  if (!box.isConnected) return; // trocou de aba no meio da busca
  box.innerHTML = formHtml(salario, gasto, inicial, taxa);
  bindForm(box);
}

function shell() {
  return `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>Simuladores</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"></div>
  `;
}

// Trailing 3-month average of entradas/saídas + blended monthly return rate,
// mirroring "médias históricas" — computed from /api/dashboard history
// instead of a hand-entered assumption.
async function computeDefaults(m) {
  const dashCur = await get(`/api/dashboard?ano=${m.ano}`);
  let rows = dashCur.meses.map((r) => ({ ...r, idx: monthIndex(getMonthById(r.month_id) || { ano: r.ano, ordem: 1 }) }));
  const idxAtual = monthIndex(m);
  if (m.ordem <= 3) {
    const dashPrev = await get(`/api/dashboard?ano=${m.ano - 1}`);
    rows = rows.concat(dashPrev.meses.map((r) => ({ ...r, idx: monthIndex(getMonthById(r.month_id) || { ano: r.ano, ordem: 1 }) })));
  }
  // Só meses ANTERIORES ao escolhido e com algum dado: o mês em curso está pela
  // metade e um mês vazio entrava como zero, puxando as duas médias pra baixo.
  const janela = rows.filter((r) => r.idx < idxAtual && (r.entradas || r.saidas))
    .sort((a, b) => b.idx - a.idx).slice(0, 3);
  const n = janela.length || 1;
  const salario = janela.reduce((s, r) => s + r.entradas, 0) / n;
  const gasto = janela.reduce((s, r) => s + r.saidas, 0) / n;
  const atual = rows.find((r) => r.idx === idxAtual);
  const inicial = atual ? atual.total_investido : 0;
  // `rendimento` é a RENDA (juros líquidos + proventos), de propósito — a
  // valorização da renda variável (`r.valorizacao`) fica fora: um mês bom de bolsa
  // não é taxa, e na média projetaria um futuro que ninguém contratou.
  const taxas = janela.filter((r) => r.total_investido > 0).map((r) => r.rendimento / r.total_investido);
  const taxa = taxas.length ? taxas.reduce((s, t) => s + t, 0) / taxas.length : 0;
  return { salario, gasto, inicial, taxa };
}

function formHtml(salario, gasto, inicial, taxa) {
  return `
    <div class="card-kicker" style="margin-bottom:8px">Parâmetros (médias históricas)</div>
    <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:18px">
      <div class="field"><label>Salário médio mensal</label><input class="input" id="p-salario" type="number" step="0.01" value="${salario.toFixed(2)}"></div>
      <div class="field"><label>Gasto médio mensal</label><input class="input" id="p-gasto" type="number" step="0.01" value="${gasto.toFixed(2)}"></div>
      <div class="field"><label>Valor inicial investido</label><input class="input" id="p-inicial" type="number" step="0.01" value="${inicial.toFixed(2)}"></div>
      <div class="field"><label>Taxa média mensal (fração, ex: 0.009 = 0,90%)</label><input class="input" id="p-taxa" type="number" step="0.0001" value="${taxa.toFixed(4)}"></div>
      <button class="btn btn-primary btn-block" style="justify-content:center" id="btnRecalcular">Recalcular projeção</button>
    </div>
    <div id="resultado"></div>
  `;
}

function bindForm(scroll) {
  const recalc = () => {
    const salario = parseFloat(scroll.querySelector("#p-salario").value) || 0;
    const gasto = parseFloat(scroll.querySelector("#p-gasto").value) || 0;
    const inicial = parseFloat(scroll.querySelector("#p-inicial").value) || 0;
    const taxa = parseFloat(scroll.querySelector("#p-taxa").value) || 0;
    scroll.querySelector("#resultado").innerHTML = resultadoHtml(salario, gasto, inicial, taxa);
  };
  scroll.querySelector("#btnRecalcular").addEventListener("click", recalc);
  recalc();
}

function futureValue(principal, contribuicao, taxa, meses) {
  if (Math.abs(taxa) < 1e-9) return principal + contribuicao * meses;
  const fator = Math.pow(1 + taxa, meses);
  return principal * fator + contribuicao * ((fator - 1) / taxa);
}

function resultadoHtml(salario, gasto, inicial, taxa) {
  const contribuicao = salario - gasto;
  const pontosMeses = [0, ...PERIODOS_ANOS.map((a) => a * 12)];
  const valores = pontosMeses.map((n) => futureValue(inicial, contribuicao, taxa, n));

  const min = Math.min(...valores);
  const max = Math.max(...valores, min + 1);
  const pts = linePoints(valores, min, max, 300, 128, 8);
  const area = toAreaStr(pts, 300, 8, 128);
  const line = toPolylineStr(pts);

  return `
    <div class="card elev-sm" style="margin-bottom:14px">
      <div class="card-kicker">Projeção de patrimônio</div>
      <svg viewBox="0 0 300 128" width="100%" height="138" style="overflow:visible;margin-top:6px">
        <defs><linearGradient id="projFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--color-accent-400)" stop-opacity="0.35"></stop>
          <stop offset="100%" stop-color="var(--color-accent-400)" stop-opacity="0"></stop>
        </linearGradient></defs>
        <line x1="8" y1="34" x2="292" y2="34" stroke="var(--color-divider)" stroke-width="1" stroke-dasharray="2 3"></line>
        <line x1="8" y1="74" x2="292" y2="74" stroke="var(--color-divider)" stroke-width="1" stroke-dasharray="2 3"></line>
        <line x1="8" y1="112" x2="292" y2="112" stroke="var(--color-divider)" stroke-width="1"></line>
        <polygon points="${area}" fill="url(#projFill)"></polygon>
        <polyline pathLength="1" points="${line}" fill="none" stroke="var(--color-accent-400)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"></polyline>
        ${pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="3" fill="var(--color-accent-400)" stroke="var(--color-neutral-900)" stroke-width="1.5"></circle>`).join("")}
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--color-neutral-600);margin-top:2px">
        <span class="privacy-value">hoje · ${fmtBRL(valores[0])}</span>
        <span class="privacy-value">${PERIODOS_ANOS[PERIODOS_ANOS.length - 1]} anos · ${fmtBRL(valores[valores.length - 1])}</span>
      </div>
    </div>
    ${PERIODOS_ANOS.map((anos, i) => `<div class="row"><span style="flex:1;font-size:13.5px">${anos} ano${anos === 1 ? "" : "s"}</span><span class="privacy-value" style="font:700 13.5px var(--font-heading)">${fmtBRL(valores[i + 1])}</span></div>`).join("")}
  `;
}
