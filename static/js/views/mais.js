import { icon } from "../icons.js";
import { navigate } from "../router.js";
import { MENU_SECUNDARIO as MENU, trocarPfPj } from "../menu-secundario.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";

// Esta tela deixou de ser o caminho normal pros itens secundários — hoje eles
// abrem direto na barra inferior, que se expande ao tocar em "Mais" (ver
// tabbar.js). Ela continua registrada porque #mais ainda é uma URL válida
// (histórico do navegador, atalho salvo) e porque é o fallback se a barra não
// renderizar.

export async function renderMais() {
  const root = document.getElementById("view-mais");
  root.innerHTML = `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>Mais</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll">
      ${MENU.map((m) => `<div class="row" ${m.acao ? `data-acao="${m.acao}"` : `data-view="${m.view}"`} style="cursor:pointer">
        <div class="badge" style="background:var(--color-neutral-700)">${icon(m.icon, { size: 18, color: "#fff" })}</div>
        <span style="flex:1;font:600 14.5px var(--font-body)">${m.label}</span>
        ${icon("chevron-right", { size: 16, color: "var(--color-neutral-500)" })}
      </div>`).join("")}
    </div>
  `;
  bindAcoesHeader(root);
  root.querySelectorAll("[data-view]").forEach((el) => {
    el.addEventListener("click", () => navigate(el.dataset.view));
  });
  root.querySelector('[data-acao="pfpj"]')?.addEventListener("click", trocarPfPj);
}
