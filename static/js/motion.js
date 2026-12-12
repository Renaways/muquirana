// Movimento extra — a metade em JS da camada descrita em css/motion.css.
//
// (Houve um "deslizar na direção da aba" aqui, tirado no primeiro uso real: a
// tela inteira apagando e voltando a cada troca lia como piscada, não como
// deslize. A entrada das views continua sendo a do tema, só opacidade.)
//
// Quatro coisas, todas ligadas por um único `iniciarMovimento()` no boot e todas
// desligáveis por <body data-movimento="0"> (Configurações → Aparência), lido
// no instante de cada evento — nada é registrado de novo ao trocar o interruptor:
//
//   1. onda de toque       — pointerdown em linha/botão/aba desenha uma onda
//   2. números que contam  — os valores grandes sobem de zero ao chegar na tela
//   4. fundo que acompanha — rolagem e giroscópio movem as blobs do Vidro
//   5. festa               — moedas sobem ao salvar uma entrada (celebrar())
//
// Nenhuma view sabe que isto existe: (2) observa o DOM, (1)/(4) ouvem
// eventos no document, e só (5) é chamada de fora, por addLancamento.js. É o
// mesmo contrato dos temas — o JS das telas não muda quando a camada sai.

import { fmtBRL } from "./format.js";

function ligado() {
  return document.body.dataset.movimento !== "0";
}

function semMovimento() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// ---------------------------------------------------------------------------
// 1. Onda de toque
//    A onda vive numa caixa `position: fixed` com o retângulo e o raio do alvo
//    (ver css/motion.css §1) — o alvo não recebe classe nem estilo nenhum.
//    O atraso de 70ms é o do Android: quem encosta pra ROLAR também dispara
//    pointerdown, e uma onda a cada começo de rolagem cansa em dez segundos.
//    Movimento antes do prazo cancela; soltar antes do prazo (toque rápido)
//    desenha na hora.
// ---------------------------------------------------------------------------
const ALVOS_ONDA = [
  '.row[style*="cursor:pointer"]', ".tabbar-btn", ".ajuste-linha", ".btn:not(.btn-icon)",
  ".fab", ".month-nav button", ".chip",
].join(", ");
const ATRASO_ONDA_MS = 70;
const TOLERANCIA_MOVE_PX = 6;

function desenharOnda(host, x, y) {
  const r = host.getBoundingClientRect();
  if (!r.width) return;
  const cs = getComputedStyle(host);
  const caixa = document.createElement("div");
  caixa.className = "mv-onda-caixa";
  caixa.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-radius:${cs.borderRadius};color:${cs.color}`;
  const px = x - r.left, py = y - r.top;
  // Raio até o canto mais distante: a onda cobre o alvo inteiro antes de sumir.
  const alcance = Math.hypot(Math.max(px, r.width - px), Math.max(py, r.height - py));
  const onda = document.createElement("span");
  onda.className = "mv-onda";
  onda.style.cssText = `left:${px}px;top:${py}px;--mv-onda-escala:${(alcance * 2 / 20).toFixed(2)}`;
  caixa.appendChild(onda);
  document.body.appendChild(caixa);
  const tirar = () => caixa.remove();
  onda.addEventListener("animationend", tirar, { once: true });
  setTimeout(tirar, 900);          // rede de segurança: reduced-motion não dispara animationend
}

function iniciarOnda() {
  document.addEventListener("pointerdown", (e) => {
    if (!ligado() || semMovimento() || e.button !== 0) return;
    const host = e.target.closest?.(ALVOS_ONDA);
    if (!host) return;
    const x0 = e.clientX, y0 = e.clientY;
    let feito = false;
    const disparar = () => { if (!feito) { feito = true; limpar(); desenharOnda(host, x0, y0); } };
    const cancelar = () => { feito = true; limpar(); };
    const mover = (ev) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > TOLERANCIA_MOVE_PX) cancelar(); };
    const t = setTimeout(disparar, ATRASO_ONDA_MS);
    function limpar() {
      clearTimeout(t);
      document.removeEventListener("pointermove", mover);
      document.removeEventListener("pointerup", disparar);
      document.removeEventListener("pointercancel", cancelar);
    }
    document.addEventListener("pointermove", mover, { passive: true });
    document.addEventListener("pointerup", disparar, { once: true });
    document.addEventListener("pointercancel", cancelar, { once: true });
  }, { passive: true });
}

// ---------------------------------------------------------------------------
// 2. Números que contam
//    Só os valores GRANDES — .stat-value e os que nascem com font:800 inline
//    (saldo do mês, total investido, total da fatura). Contar os R$ de cada
//    linha de lista seria trinta números pulando ao mesmo tempo.
//    O texto é lido de volta ("R$ 1.234,56", "-R$ 647,85") em vez de receber
//    o número, porque as views não sabem que isto existe. A observação é um
//    MutationObserver em #app: as views trocam innerHTML inteiro, então a
//    chamada chega uma vez por render, como microtarefa, ANTES da pintura — o
//    primeiro quadro já sai em zero, sem o valor final piscar antes.
//    Com a privacidade ligada não conta: está desfocado, ninguém veria.
// ---------------------------------------------------------------------------
const ALVOS_CONTAGEM = '.stat-value.privacy-value, .privacy-value[style*="font:800"]';
const RE_BRL = /^([+\-−]?)\s*R\$\s?([\d.]+),(\d{2})$/;
const DUR_CONTAGEM_MS = 420;

function contar(el) {
  const m = RE_BRL.exec(el.textContent.trim());
  if (!m) return;
  const valor = parseFloat(m[2].replace(/\./g, "") + "." + m[3]);
  if (!valor) return;
  const sinal = m[1] === "−" ? "-" : m[1];
  const final = el.textContent;
  const t0 = performance.now();
  const passo = (t) => {
    if (!el.isConnected) return;
    const p = Math.min(1, (t - t0) / DUR_CONTAGEM_MS);
    const e = 1 - Math.pow(1 - p, 3);          // desacelera no fim, como um hodômetro parando
    el.textContent = p >= 1 ? final : sinal + fmtBRL(valor * e);
    if (p < 1) requestAnimationFrame(passo);
  };
  el.textContent = sinal + fmtBRL(0);
  requestAnimationFrame(passo);
}

export function contarValores(raiz) {
  if (!ligado() || semMovimento() || document.body.classList.contains("privacy-on")) return;
  raiz.querySelectorAll(ALVOS_CONTAGEM).forEach((el) => {
    if (el.dataset.mvContado) return;
    el.dataset.mvContado = "1";
    contar(el);
  });
}

function iniciarContagem() {
  const app = document.getElementById("app");
  if (!app) return;
  let agendado = false;
  new MutationObserver((registros) => {
    // As próprias trocas de texto da contagem também chegam aqui (trocar o
    // textContent substitui o nó de texto); ignorá-las evita varrer o #app a
    // cada quadro enquanto um número conta.
    if (agendado || registros.every((r) => r.target.dataset?.mvContado)) return;
    agendado = true;
    queueMicrotask(() => { agendado = false; contarValores(app); });
  }).observe(app, { childList: true, subtree: true });
}

// ---------------------------------------------------------------------------
// 4. Fundo que acompanha
//    Rolagem: o scroll não borbulha, mas capturar no document pega o de
//    qualquer elemento — inclusive o .scr-scroll da view ativa e a .view do
//    modo desktop, sem perguntar qual dos dois está rolando.
//    Giroscópio: só onde o evento chega sem pedir permissão (Android, APK). No
//    iOS o requestPermission exige um toque e um diálogo, e um diálogo de
//    "permitir movimento" por causa de um fundo decorativo não se justifica.
//    Só roda quando há blob visível — nos outros temas as blobs são
//    display:none e não haveria nada pra mover.
// ---------------------------------------------------------------------------
function iniciarFundo() {
  const blob = document.querySelector(".app-blob");
  if (!blob || getComputedStyle(blob).display === "none") return;
  const raiz = document.documentElement;
  let rolagem = 0, tiltX = 0, tiltY = 0, agendado = false;

  const aplicar = () => {
    agendado = false;
    if (!ligado()) { raiz.style.removeProperty("--mv-px"); raiz.style.removeProperty("--mv-py"); return; }
    const teto = Math.min(window.innerHeight, window.innerWidth) * 0.045;
    const py = Math.max(-teto, Math.min(teto, -rolagem * 0.05 + tiltY));
    const px = Math.max(-teto, Math.min(teto, tiltX));
    raiz.style.setProperty("--mv-px", `${px.toFixed(1)}px`);
    raiz.style.setProperty("--mv-py", `${py.toFixed(1)}px`);
  };
  const pedir = () => { if (!agendado) { agendado = true; requestAnimationFrame(aplicar); } };

  document.addEventListener("scroll", (e) => {
    const alvo = e.target;
    if (!(alvo instanceof Element)) return;
    if (!alvo.matches(".scr-scroll, .view")) return;
    rolagem = alvo.scrollTop;
    pedir();
  }, { capture: true, passive: true });

  if ("DeviceOrientationEvent" in window && typeof DeviceOrientationEvent.requestPermission !== "function") {
    window.addEventListener("deviceorientation", (e) => {
      if (e.gamma == null || e.beta == null) return;
      // gamma: inclinação lateral (±90). beta: frente/trás; 45° é "segurando
      // o celular pra ler", então é o zero. Amortecido pra não tremer na mão.
      tiltX += ((Math.max(-30, Math.min(30, e.gamma)) * 0.45) - tiltX) * 0.15;
      tiltY += ((Math.max(-30, Math.min(30, e.beta - 45)) * 0.35) - tiltY) * 0.15;
      pedir();
    }, { passive: true });
  }
}

// ---------------------------------------------------------------------------
// 5. Festa
//    Chamada por addLancamento.js ao salvar uma ENTRADA. Dezoito partículas
//    em três cores (verde de "entrou", acento, dourado de moeda), com
//    tamanho, arco e atraso sorteados — o CSS faz o arco (css/motion.css §7).
// ---------------------------------------------------------------------------
export function celebrar() {
  if (!ligado() || semMovimento()) return;
  const festa = document.createElement("div");
  festa.className = "mv-festa";
  const cores = ["var(--color-positivo)", "var(--color-accent)", "#f5c542"];
  let html = "";
  for (let i = 0; i < 18; i++) {
    // Leque de ±72° em volta da vertical, com alcance de 90–200px: cabe numa
    // tela de 375px sem moeda saindo pela lateral.
    const ang = (-Math.PI / 2) + (Math.random() - 0.5) * Math.PI * 0.8;
    const forca = 90 + Math.random() * 110;
    const moeda = Math.random() < 0.6;
    html += `<span class="mv-moeda" style="--mv-cor:${cores[i % 3]};--mv-dx:${(Math.cos(ang) * forca).toFixed(0)}px;--mv-dy:${(Math.sin(ang) * forca).toFixed(0)}px;--mv-tam:${(5 + Math.random() * 6).toFixed(0)}px;--mv-raio:${moeda ? "50%" : "2px"};--mv-t:${(0.8 + Math.random() * 0.5).toFixed(2)}s;--mv-atraso:${(Math.random() * 0.12).toFixed(2)}s"></span>`;
  }
  festa.innerHTML = html;
  document.body.appendChild(festa);
  setTimeout(() => festa.remove(), 1600);
}

// ---------------------------------------------------------------------------
// 6. Espiar: com a privacidade ligada, segurar o dedo num valor o revela
//    enquanto o dedo estiver lá (css/motion.css §6). 350ms é o suficiente pra
//    distinguir de um toque que ia rolar a lista. O contextmenu é engolido
//    só enquanto se espia — um toque longo no Android abriria o menu de
//    seleção por cima do número.
// ---------------------------------------------------------------------------
function iniciarEspiar() {
  let espiando = null;
  document.addEventListener("contextmenu", (e) => { if (espiando) e.preventDefault(); });
  document.addEventListener("pointerdown", (e) => {
    if (!ligado() || !document.body.classList.contains("privacy-on")) return;
    const valor = e.target.closest?.(".privacy-value");
    if (!valor) return;
    const t = setTimeout(() => { espiando = valor; valor.classList.add("mv-espiar"); }, 350);
    const soltar = () => {
      clearTimeout(t);
      valor.classList.remove("mv-espiar");
      setTimeout(() => { if (espiando === valor) espiando = null; }, 0);
      document.removeEventListener("pointerup", soltar);
      document.removeEventListener("pointercancel", soltar);
    };
    document.addEventListener("pointerup", soltar);
    document.addEventListener("pointercancel", soltar);
  }, { passive: true });
}

export function iniciarMovimento() {
  iniciarOnda();
  iniciarContagem();
  iniciarFundo();
  iniciarEspiar();
}
