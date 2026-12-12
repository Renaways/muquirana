// Small shared UI helpers: toast + overlay-based modal (the single pattern
// every add/edit/confirm flow below uses — inject a backdrop div, remove it
// on close/backdrop-click/Escape).

export function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 2400);
}

// `origem`: um elemento (na prática o botão "+") de onde a folha deve parecer
// nascer. Sem ele a folha sobe do rodapé, como antes.
export function openModal({ title, bodyHtml, actionsHtml = "", onMount, width, origem, centralizado = false }) {
  const backdrop = document.createElement("div");
  // Folha subindo do rodapé é o padrão; `centralizado` vira uma janela no meio
  // da tela, usada pelo menu de ações (ver acoes.js).
  backdrop.className = centralizado ? "dialog-backdrop centralizado" : "dialog-backdrop";
  backdrop.innerHTML = `
    <div class="dialog" style="${width ? `width:min(${width},100%)` : ""}">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <div class="dialog-title">${title}</div>
        <button class="btn btn-icon btn-secondary" data-close style="border:none">✕</button>
      </div>
      <div class="dialog-body">${bodyHtml}</div>
      ${actionsHtml ? `<div class="dialog-actions">${actionsHtml}</div>` : ""}
    </div>`;
  document.body.appendChild(backdrop);
  if (origem) nascerDe(backdrop.querySelector(".dialog"), origem);

  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  const onKey = (e) => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
  document.addEventListener("keydown", onKey);

  if (onMount) onMount(backdrop, close);
  return { el: backdrop, close };
}

// Mede a distância entre o centro do elemento de origem e o centro da folha, e
// entrega pro CSS em custom properties — a animação parte de lá, encolhida.
//
// O `animation = "none"` antes de medir não é supérfluo: a folha já entra com a
// animação padrão rodando, que a desloca 100% pra baixo, e getBoundingClientRect
// enxerga o transform. Medindo com a animação desligada obtemos a posição final,
// que é a referência certa pro cálculo.
function nascerDe(folha, origem) {
  if (!folha || !origem) return;
  folha.style.animation = "none";
  const f = folha.getBoundingClientRect();
  folha.style.animation = "";
  const o = origem.getBoundingClientRect();
  if (!o.width) return; // origem fora da tela: mantém a entrada padrão
  folha.style.setProperty("--origem-dx", `${((o.left + o.width / 2) - (f.left + f.width / 2)).toFixed(1)}px`);
  folha.style.setProperty("--origem-dy", `${((o.top + o.height / 2) - (f.top + f.height / 2)).toFixed(1)}px`);
  folha.classList.add("da-origem");
}

// Marca um botão como "trabalhando": spinner + rótulo próprio + desabilitado, e
// desabilita os irmãos da mesma fileira (o Cancelar ao lado, principalmente) pra
// que a folha inteira fique claramente travada. Devolve a função que desfaz tudo.
//
// Existe porque a análise de uma fatura em PDF leva vários segundos — no APK, onde
// o pdfplumber roda sobre o Chaquopy, bem mais — e até aqui o clique em "Analisar"
// não mudava NADA na tela: nem o botão, nem o cursor. Sem sinal nenhum, o segundo
// clique é inevitável, e ele mandava a mesma fatura pro servidor de novo.
//
// O `min-width` congela a largura medida ANTES da troca porque o rótulo ocupado
// costuma ser mais CURTO que o original ("Confirmar importação" -> "Importando…"), e
// sem ele o botão encolheria à metade no instante do clique, com a fileira inteira
// pulando junto. Ele é piso, não trava: um rótulo mais longo ainda alarga o botão,
// então vale escrevê-lo curto.
export function botaoOcupado(btn, texto) {
  const original = btn.innerHTML;
  const larguraMin = btn.style.minWidth;
  btn.style.minWidth = `${btn.getBoundingClientRect().width}px`;
  btn.innerHTML = `<span class="btn-spin"></span>${texto}`;
  const fileira = btn.closest(".dialog-actions");
  const irmaos = fileira ? [...fileira.querySelectorAll("button")] : [btn];
  const jaDesabilitados = new Set(irmaos.filter((b) => b.disabled));
  irmaos.forEach((b) => { b.disabled = true; });
  return () => {
    btn.innerHTML = original;
    btn.style.minWidth = larguraMin;
    irmaos.forEach((b) => { if (!jaDesabilitados.has(b)) b.disabled = false; });
  };
}

export function confirmDialog(message) {
  return new Promise((resolve) => {
    openModal({
      title: "Confirmar",
      bodyHtml: `<p style="margin:0">${message}</p>`,
      actionsHtml: `<button class="btn btn-secondary" data-cancel>Cancelar</button><button class="btn btn-primary" data-ok>Confirmar</button>`,
      onMount: (el, close) => {
        el.querySelector("[data-cancel]").addEventListener("click", () => { close(); resolve(false); });
        el.querySelector("[data-ok]").addEventListener("click", () => { close(); resolve(true); });
      },
    });
  });
}
