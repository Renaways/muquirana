// Atualização OTA (ver /api/atualizacao em app.py e instalarAtualizacao em
// MainActivity.kt). Só o APK instala sozinho; no navegador a tela só informa.
import { get } from "./api.js";
import { escapeHtml } from "./format.js";
import { toast } from "./ui.js";

const DISPENSADA = "atualizacao.dispensada";

export function podeInstalar() {
  return typeof window.CFNativo?.instalarAtualizacao === "function";
}

export function verificarAtualizacao(forcar = false) {
  return get(`/api/atualizacao${forcar ? "?forcar=1" : ""}`);
}

export function instalar(info) {
  if (!podeInstalar()) {
    if (info.pagina) window.open(info.pagina, "_blank", "noopener");
    return;
  }
  // O Kotlin baixa numa thread e abre o instalador do Android; o retorno só diz se começou.
  const r = window.CFNativo.instalarAtualizacao(info.url_apk);
  if (r === "permissao") toast("Permita instalar apps desta fonte e toque em Atualizar de novo");
  else if (r !== "ok") toast(`Não deu pra atualizar: ${r}`, true);
  else toast("Baixando a atualização…");
}

/** No boot: aviso no topo da tela quando há versão nova. Só no APK, e só se o
 *  interruptor de Configurações → Atualizações não foi desligado. */
export async function iniciarAtualizacao() {
  if (!podeInstalar()) return;
  try {
    const auto = await get("/api/config/atualizacao_auto");
    if (auto.valor === "0") return;
    const info = await verificarAtualizacao();
    if (!info.ok || !info.disponivel || localStorage.getItem(DISPENSADA) === info.ultima) return;
    mostrarFaixa(info);
  } catch { /* sem rede: tenta na próxima abertura */ }
}

function mostrarFaixa(info) {
  const faixa = document.createElement("div");
  faixa.className = "ota-faixa";
  faixa.setAttribute("role", "status");
  faixa.innerHTML = `
    <div class="ota-texto"><b>Nova versão ${escapeHtml(info.ultima)}</b><span>Você está na ${escapeHtml(info.atual)}. Seus dados ficam.</span></div>
    <button type="button" class="btn btn-secondary" data-depois>Depois</button>
    <button type="button" class="btn btn-primary" data-atualizar>Atualizar</button>`;
  document.body.appendChild(faixa);
  faixa.querySelector("[data-depois]").addEventListener("click", () => {
    localStorage.setItem(DISPENSADA, info.ultima);
    faixa.remove();
  });
  faixa.querySelector("[data-atualizar]").addEventListener("click", () => { instalar(info); faixa.remove(); });
}
