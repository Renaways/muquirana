// Small shared app state — no framework, just a plain object + a couple of
// helpers views import directly. `months`/`year`/`monthId` mirror the
// convention already used by /api/months and /api/dashboard?ano=.

// Esta aba está nas contas da EMPRESA (chave PF | PJ do topo). Vem do <body>,
// carimbado pelo servidor, e trocar recarrega a página — então é constante.
export const EH_PJ = document.body.dataset.pj === "1";

export const state = {
  months: [],           // all months of state.year, ordered
  years: [],             // distinct years available
  year: null,
  monthId: null,
  privacyOn: localStorage.getItem("privacyOn") === "1",
};

export function setPrivacy(on) {
  state.privacyOn = on;
  localStorage.setItem("privacyOn", on ? "1" : "0");
  document.body.classList.toggle("privacy-on", on);
}
