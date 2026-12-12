// Month/year bootstrap + the "‹ Agosto 2026 ›" selector used on Dashboard,
// Entradas, Cartão, Pagamentos and Investimentos — thin wrapper around
// GET/POST /api/months, sharing one loaded state.months/years across views.

import { get, post } from "./api.js";
import { state } from "./state.js";
import { icon } from "./icons.js";
import { openModal } from "./ui.js";

let loaded = false;

// All months across all years, keyed by id — needed for cross-year math
// (installment windows, the 12-month chart) independent of the currently
// selected year's state.months slice.
export const allMonthsById = new Map();

function cacheAll(rows) {
  for (const m of rows) allMonthsById.set(m.id, m);
}

export async function ensureMonthsLoaded() {
  if (loaded) return;
  const all = await get("/api/months");
  cacheAll(all);
  const years = [...new Set(all.map((m) => m.ano))].sort();
  state.years = years;
  const today = new Date();
  const realYear = years.includes(today.getFullYear()) ? today.getFullYear() : years[years.length - 1];
  state.year = realYear ?? today.getFullYear();
  if (!years.includes(state.year)) {
    await post("/api/months", { ano: state.year });
    const all2 = await get("/api/months");
    state.months = all2.filter((m) => m.ano === state.year).sort((a, b) => a.ordem - b.ordem);
  } else {
    state.months = all.filter((m) => m.ano === state.year).sort((a, b) => a.ordem - b.ordem);
  }
  const realMonth = state.months.find((m) => m.ordem === today.getMonth() + 1);
  state.monthId = (realMonth || state.months[state.months.length - 1] || {}).id ?? null;
  loaded = true;
}

export async function setYear(year) {
  if (!state.years.includes(year)) {
    await post("/api/months", { ano: year });
    state.years = [...new Set([...state.years, year])].sort();
  }
  const all = await get("/api/months");
  cacheAll(all);
  state.year = year;
  state.months = all.filter((m) => m.ano === year).sort((a, b) => a.ordem - b.ordem);
  state.monthId = (state.months[0] || {}).id ?? null;
}

export function currentMonth() {
  return state.months.find((m) => m.id === state.monthId) || null;
}

export function monthIndex(m) {
  return m.ano * 12 + m.ordem;
}

export function getMonthById(id) {
  return allMonthsById.get(id) || null;
}

// Steps to the previous/next month, crossing into the adjacent year (creating
// it via /api/months if it doesn't exist yet) — mirrors the mockup's chevrons.
export async function stepMonth(delta) {
  const idx = state.months.findIndex((m) => m.id === state.monthId);
  const nextIdx = idx + delta;
  if (nextIdx >= 0 && nextIdx < state.months.length) {
    state.monthId = state.months[nextIdx].id;
    return;
  }
  const targetYear = state.year + (nextIdx < 0 ? -1 : 1);
  await setYear(targetYear);
  state.monthId = delta < 0 ? state.months[state.months.length - 1].id : state.months[0].id;
}

export function monthSelectorHtml(idPrefix = "ms") {
  const m = currentMonth();
  const label = m ? `${m.nome}${m.ano !== new Date().getFullYear() ? ` ${m.ano}` : ""}` : "—";
  // Pílula do protótipo: o nome abre a grade de meses; as setas continuam pra andar de um em um.
  return `<div class="month-nav">
    <button class="month-pill" id="${idPrefix}-abrir" type="button" aria-label="Escolher mês">${label}${icon("chevron-down", { size: 15 })}</button>
    <button id="${idPrefix}-prev" aria-label="Mês anterior">${icon("chevron-left", { size: 17 })}</button>
    <button id="${idPrefix}-next" aria-label="Próximo mês">${icon("chevron-right", { size: 17 })}</button>
  </div>`;
}

export function bindMonthSelector(root, idPrefix, onChange) {
  root.querySelector(`#${idPrefix}-prev`)?.addEventListener("click", async () => { await stepMonth(-1); onChange(); });
  root.querySelector(`#${idPrefix}-next`)?.addEventListener("click", async () => { await stepMonth(1); onChange(); });
  root.querySelector(`#${idPrefix}-abrir`)?.addEventListener("click", (e) => escolherMes(e.currentTarget, onChange));
}

const CURTO = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

async function escolherMes(origem, onChange) {
  let ano = state.year;
  const hoje = new Date();
  openModal({
    title: "Escolher mês",
    origem,
    bodyHtml: `<div class="mp-ano"><button type="button" data-ano="-1" aria-label="Ano anterior">${icon("chevron-left", { size: 18 })}</button><b id="mpAno"></b><button type="button" data-ano="1" aria-label="Próximo ano">${icon("chevron-right", { size: 18 })}</button></div>
      <div class="mes-grid mp-grid" id="mpGrid"></div>`,
    onMount: (el, close) => {
      const pintar = () => {
        el.querySelector("#mpAno").textContent = ano;
        const atual = currentMonth();
        el.querySelector("#mpGrid").innerHTML = CURTO.map((n, i) => {
          const sel = atual && atual.ano === ano && atual.ordem === i + 1;
          const eHoje = hoje.getFullYear() === ano && hoje.getMonth() === i;
          return `<button type="button" data-ordem="${i + 1}" aria-pressed="${sel}"${eHoje ? ' class="mp-hoje"' : ""}>${n}</button>`;
        }).join("");
      };
      el.querySelectorAll("[data-ano]").forEach((b) => b.addEventListener("click", () => { ano += Number(b.dataset.ano); pintar(); }));
      el.querySelector("#mpGrid").addEventListener("click", async (e) => {
        const b = e.target.closest("[data-ordem]");
        if (!b) return;
        if (ano !== state.year) await setYear(ano);
        const m = state.months.find((x) => x.ordem === Number(b.dataset.ordem));
        if (m) state.monthId = m.id;
        close();
        onChange();
      });
      pintar();
    },
  });
}
