import { get, post } from "./api.js";
import { fmtBRL, escapeHtml, fmtDiasVencimento } from "./format.js";
import { icon } from "./icons.js";
import { openModal, toast } from "./ui.js";

// Central de notificações do sino (topo do Dashboard). A fonte é /api/notificacoes,
// que já devolve só o que ainda não foi dispensado — o "dispensar" é gravado no
// banco (tabela notificacoes_lidas), não no navegador, pra valer também quando você
// abre o app pelo celular.

export async function contarNotificacoes() {
  try {
    return (await get("/api/notificacoes")).length;
  } catch {
    return 0; // o sino não pode derrubar o Dashboard se a rota falhar
  }
}

function linhaHtml(n) {
  const atrasado = n.dias < 0;
  const cor = atrasado ? "var(--color-negativo)" : "var(--color-neutral-100)";
  // Inventário: garantia acabando ou prazo de arrependimento acabando (ver
  // notificacoes_inventario em app.py) — os dois com o ícone da tela de origem.
  const ico = n.tipo === "investimento" ? "trending-up"
    : n.tipo === "inventario" ? "box"
    : (n.subtipo === "assinatura" ? "repeat" : "building");
  return `
    <div class="notif-wrap" data-chave="${escapeHtml(n.chave)}">
      <div class="notif-acao">${icon("check", { size: 18, color: "#fff" })}<span>Visualizado</span></div>
      <div class="notif-card">
        ${icon(ico, { size: 18, color: cor })}
        <div style="flex:1;min-width:0">
          <div style="font:600 13.5px var(--font-body)">${escapeHtml(n.titulo)}</div>
          <div style="font-size:11.5px;color:${cor}">${fmtDiasVencimento(n.dias)}</div>
        </div>
        ${n.valor ? `<div class="privacy-value" style="font:700 13.5px var(--font-heading)">${fmtBRL(n.valor)}</div>` : ""}
      </div>
    </div>`;
}

export async function abrirNotificacoes(onFechar) {
  let itens = [];
  try {
    itens = await get("/api/notificacoes");
  } catch (e) {
    toast(e.message, true);
    return;
  }

  const { el, close } = openModal({
    title: `Notificações${itens.length ? ` (${itens.length})` : ""}`,
    width: "440px",
    bodyHtml: itens.length
      ? `<p class="text-muted" style="font-size:12px;margin:0 0 10px">Arraste um item para o lado para marcar como visualizado.</p>
         ${itens.map(linhaHtml).join("")}`
      : `<p style="margin:14px 0;text-align:center;color:var(--color-neutral-500)">Nada pendente por aqui.</p>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Fechar</button>`,
    onMount: (root) => bindArrastar(root),
  });

  // Recontagem só no fim: dispensar N itens não deve disparar N refreshes do header.
  el.addEventListener("click", (ev) => { if (ev.target.closest("[data-close]")) onFechar?.(); });
  return { el, close };
}

// Arrastar-para-dispensar. Ouve Pointer Events (cobre mouse e toque com o mesmo
// código) e só assume "arrasto" depois de 8px na horizontal — abaixo disso o gesto
// pode ser um scroll vertical da lista, e sequestrar isso trava a rolagem no celular.
function bindArrastar(root) {
  const LIMITE = 96;   // px pra confirmar o dispensar ao soltar
  const INICIO = 8;    // px pra decidir que é arrasto horizontal

  root.querySelectorAll(".notif-wrap").forEach((wrap) => {
    const card = wrap.querySelector(".notif-card");
    let x0 = 0, y0 = 0, dx = 0, arrastando = false, decidiu = false, id = null;

    const mover = (e) => {
      if (e.pointerId !== id) return;
      dx = e.clientX - x0;
      if (!decidiu) {
        if (Math.abs(dx) < INICIO && Math.abs(e.clientY - y0) < INICIO) return;
        decidiu = true;
        arrastando = Math.abs(dx) > Math.abs(e.clientY - y0);
        if (!arrastando) return;             // gesto vertical: deixa a lista rolar
        card.style.transition = "none";
      }
      if (!arrastando) return;
      e.preventDefault();
      card.style.transform = `translateX(${dx}px)`;
      wrap.classList.toggle("notif-armado", Math.abs(dx) >= LIMITE);
    };

    const soltar = async (e) => {
      if (e.pointerId !== id) return;
      window.removeEventListener("pointermove", mover);
      window.removeEventListener("pointerup", soltar);
      window.removeEventListener("pointercancel", soltar);
      id = null;
      if (!arrastando) return;
      card.style.transition = "";
      if (Math.abs(dx) < LIMITE) { card.style.transform = ""; wrap.classList.remove("notif-armado"); return; }

      // Anima pra fora e some — some da tela mesmo se a API falhar seria mentira,
      // então só remove depois que o servidor confirmou.
      card.style.transform = `translateX(${dx > 0 ? 1 : -1}00%)`;
      try {
        await post("/api/notificacoes/lida", { chave: wrap.dataset.chave });
        wrap.style.height = `${wrap.offsetHeight}px`;
        requestAnimationFrame(() => wrap.classList.add("notif-saindo"));
        setTimeout(() => wrap.remove(), 220);
      } catch (err) {
        card.style.transform = "";
        wrap.classList.remove("notif-armado");
        toast(err.message, true);
      }
    };

    card.addEventListener("pointerdown", (e) => {
      if (id !== null) return;
      id = e.pointerId; x0 = e.clientX; y0 = e.clientY; dx = 0;
      arrastando = false; decidiu = false;
      window.addEventListener("pointermove", mover, { passive: false });
      window.addEventListener("pointerup", soltar);
      window.addEventListener("pointercancel", soltar);
    });
  });
}
