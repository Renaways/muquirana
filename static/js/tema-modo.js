import { get } from "./api.js";

// Claro/escuro (Configurações → Aparência → Modo). Quem decide no primeiro quadro é o
// <script> inline do index.html, com o valor carimbado pelo servidor. Este módulo é a
// rede quando a página veio de um servidor que ainda não carimba (aberto antes da
// atualização): aí o modo chega um instante depois, pela rota genérica de config.
export function aplicarModoTema(modo) {
  if (window.aplicarModoTema) return window.aplicarModoTema(modo);
  const h = document.documentElement;
  h.dataset.temaEscolhido = modo;
  const claro = modo === "claro" || (modo === "sistema" && window.matchMedia("(prefers-color-scheme: light)").matches);
  h.dataset.tema = claro ? "claro" : "escuro";
  window.CFNativo?.corDasBarras?.(claro);
}

export async function garantirModoTema() {
  // Só o tema padrão tem modo claro; o Vidro é escuro por natureza.
  if (document.documentElement.dataset.temaEscolhido || !document.querySelector('link[href*="aurora-components"]')) return;
  try {
    const r = await get("/api/config/tema_modo");
    aplicarModoTema(r?.valor || "escuro");
  } catch { /* sem rede: fica no escuro, que é o padrão */ }
}
