// Minimal hash router. Each screen is a pre-existing <section id="view-KEY">
// in index.html; registerView(key, fn) attaches the render function called
// every time that route becomes active. Params after "?" in the hash are
// handed to the render function (used e.g. to preset the lançamento type).

const routes = new Map();
let currentKey = null;

const EH_PJ = document.body.dataset.pj === "1";
const PRIMARY_TABS = new Set(EH_PJ
  ? ["dashboard", "entradas", "pagamentos", "cartao", "mais"]
  : ["dashboard", "movimentos", "investimentos", "mais"]);
const SECONDARY_TAB = {
  entradas: "mais", pagamentos: "mais", investimentos: "mais", salario: "mais", inventario: "mais", cambio: "mais",
  simulacao: "mais", configuracoes: "mais", busca: "mais", notas: "mais", das: "mais", dasn: "mais",
  cartao: "mais", assinaturas: "mais", movimentos: "mais",
};
// Rotas que mudaram de nome: o hash antigo pode estar num atalho salvo ou no
// histórico do navegador, e cair no Dashboard sem explicação seria pior que
// levar pra tela que a substituiu. "Patrimônio" virou "Inventário" (os itens de
// casa); a chave fica livre pra quando Patrimônio voltar como carros/imóveis.
// Em PJ assinatura é despesa e mora em Despesas (ver pagamentos.js).
const ROTAS_RENOMEADAS = { patrimonio: "inventario", empresa: "dashboard" };

export function registerView(key, renderFn) {
  routes.set(key, renderFn);
}

// Navegar pro MESMO destino em que já se está não muda o hash, e sem mudança de
// hash não há `hashchange` — a view ficava congelada. Isso não é caso raro: salvar
// um lançamento chama navigate() pra lista do tipo criado (ver addLancamento.js), e
// criar um pagamento estando em Pagamentos caía exatamente aqui — o item novo só
// aparecia depois de um F5. Mesmo destino = re-renderiza na mão.
export function navigate(key, params) {
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  const alvo = "#" + key + qs;
  if (location.hash === alvo) {
    applyRoute();
    return;
  }
  location.hash = key + qs;
}

export function getCurrentKey() {
  return currentKey;
}

function parseHash() {
  const raw = (location.hash || "#dashboard").slice(1) || "dashboard";
  const [key, qs] = raw.split("?");
  const params = Object.fromEntries(new URLSearchParams(qs || ""));
  return { key, params };
}

let onTabChange = null;
export function setTabBarRenderer(fn) {
  onTabChange = fn;
}

async function applyRoute() {
  const { key, params } = parseHash();
  if (ROTAS_RENOMEADAS[key]) {
    navigate(ROTAS_RENOMEADAS[key], Object.keys(params).length ? params : undefined);
    return;
  }
  if (!routes.has(key)) {
    navigate("dashboard");
    return;
  }
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  let el = document.getElementById("view-" + key);
  // Tela nova chega antes do index.html novo (o Flask guarda o template até reiniciar):
  // sem a <section>, a view renderizava no vazio e a aba "não abria".
  if (!el) {
    el = document.createElement("section");
    el.id = "view-" + key;
    el.className = "view";
    document.getElementById("app").appendChild(el);
  }
  el.classList.add("active");
  currentKey = key;

  const tabbarEl = document.getElementById("tabbar");
  const activeTab = PRIMARY_TABS.has(key) ? key : SECONDARY_TAB[key];
  if (activeTab) {
    tabbarEl.style.display = "";
    if (onTabChange) onTabChange(activeTab);
  } else {
    tabbarEl.style.display = "none";
  }

  window.scrollTo(0, 0);
  // Quem rola muda com a largura da tela: no celular é o .scr-scroll; no modo
  // desktop é a própria .view (ver css/desktop.css — um container de colunas com
  // altura definida pagina pro lado em vez de quebrar linha). Zerar os dois é
  // mais barato que perguntar qual está valendo, e o que não rola já está em 0.
  if (el) el.scrollTop = 0;
  const scroller = el && el.querySelector(".scr-scroll");
  if (scroller) scroller.scrollTop = 0;

  try {
    await routes.get(key)(params);
  } catch (e) {
    console.error(`[view:${key}]`, e);
  }
}

window.addEventListener("hashchange", applyRoute);

// Redesenha a rota atual sem mexer no hash. Existe pra tranca do PIN (pin.js):
// uma view que abriu com o servidor trancado (423 no meio do render) precisa
// ser montada de novo depois do PIN, com os mesmos parâmetros da URL — navigate()
// com a chave atual perderia o `?q=` da Busca.
export function reaplicarRota() {
  return applyRoute();
}

export function startRouter() {
  applyRoute();
}
