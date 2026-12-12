// PIN de abertura — o véu que cobre o app até o PIN ser digitado.
//
// É a tranca gêmea da biometria (biometria.js) pra onde a biometria não chega:
// navegador, PWA e desktop. Como lá, NÃO é um segundo login — não mexe na
// sessão, não sabe a senha — e não cifra nada. A diferença é que aqui a tranca
// existe também no servidor: exigir_pin() (app.py) recusa /api/* com 423 até
// /api/pin/verificar aceitar o PIN, então tirar este véu pelo inspetor mostra
// uma tela sem número nenhum. O PIN pertence ao BANCO (config.pin_hash), não ao
// navegador — trocar de arquivo por Restaurar ou pela demonstração troca o PIN
// junto, como o master password de um .kdbx.
//
// Três momentos sobem o véu, e os três acabam em trancar():
//   1. boot — a casca veio com um #pin-veu vazio (só vem depois da tolerância;
//      F5 e troca de tema dentro dela abrem direto), então o
//      primeiro quadro já é a tranca; app.js espera destrancar() antes de
//      iniciar o router, e por isso nenhuma view chega a pedir nada ao servidor.
//   2. voltar de escondido — um PWA "abre" sem recarregar a casca, então
//      "abrir" precisa ser também "ficou mais de PIN_TOLERANCIA_MS fora da
//      tela". A tolerância existe porque trocar de aba pra olhar um extrato e
//      voltar não é "abrir o app"; a tela de bloqueio do próprio aparelho cobre
//      o minuto que sobra.
//   3. 423 no meio de uma chamada (api.js) — outra aba recarregou a casca e
//      derrubou o flag da sessão. Depois do PIN a rota atual é montada de novo.
//
// O teclado é desenhado aqui, não no HTML, por um motivo só: existe uma cópia
// dele. A casca traz apenas a caixa vazia (a cor de fundo, o primeiro quadro);
// a caixa recebe o mesmo miolo que os casos 2 e 3, montado por este arquivo.
import { post } from "./api.js";
import { icon } from "./icons.js";
import { reaplicarRota } from "./router.js";

// Gêmeo de PIN_TOLERANCIA_S (app.py).
export const PIN_TOLERANCIA_MS = 15 * 60 * 1000;
const PIN_MAX = 8;

let ligado = !!document.body.dataset.pin;   // o banco ativo tem PIN?
let promessa = null;                        // a tranca de pé, se houver
let escondidoEm = 0;

export function pinLigado() {
  return ligado;
}

// Configurações chama ao definir/remover o PIN, pra que a re-tranca ao voltar
// de escondido (caso 2) passe a valer — ou deixe de valer — sem recarregar.
export function setPinLigado(valor) {
  ligado = !!valor;
  if (ligado) document.body.dataset.pin = "1";
  else delete document.body.dataset.pin;
}

/** Sobe o véu (idempotente) e resolve quando o PIN for aceito. */
export function trancar() {
  if (promessa) return promessa;
  promessa = new Promise((resolver) => montarVeu(resolver));
  return promessa;
}

export function iniciarPin() {
  window.addEventListener("cf:pin-trancado", () => {
    if (promessa) return;
    trancar().then(() => reaplicarRota());
  });
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "hidden") {
      escondidoEm = Date.now();
      return;
    }
    if (!ligado || promessa || !escondidoEm) return;
    if (Date.now() - escondidoEm < PIN_TOLERANCIA_MS) return;
    // Derruba o flag no servidor ANTES de subir o véu: sem isso o véu seria só
    // enfeite — qualquer chamada continuaria passando.
    try { await post("/api/pin/trancar"); } catch { /* sem rede: o véu sobe mesmo assim */ }
    trancar().then(() => reaplicarRota());
  });
}

// ---------------------------------------------------------------------------

function montarVeu(resolver) {
  let veu = document.getElementById("pin-veu");
  if (!veu) {
    veu = document.createElement("div");
    veu.id = "pin-veu";
    veu.className = "pin-veu";
    veu.innerHTML = `<div class="pin-caixa"></div>`;
    document.body.appendChild(veu);
  }
  const caixa = veu.querySelector(".pin-caixa");
  const teclas = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "apagar", "0", "ok"];
  caixa.innerHTML = `
    <div class="pin-icone">${icon("lock", { size: 26 })}</div>
    <div class="pin-kicker">Muquirana</div>
    <div class="pin-titulo">Digite seu PIN</div>
    <div class="pin-sub" id="pin-veu-sub">pra abrir o app</div>
    <div class="pin-pontos" id="pin-veu-pontos" aria-live="polite"></div>
    <div class="pin-teclado">
      ${teclas.map((t) => {
        if (t === "apagar") return `<button type="button" class="pin-tecla pin-tecla-func" data-tecla="apagar" aria-label="Apagar">${icon("backspace", { size: 22 })}</button>`;
        if (t === "ok") return `<button type="button" class="pin-tecla pin-tecla-ok" data-tecla="ok" aria-label="Confirmar">${icon("check", { size: 22, strokeWidth: 2.5 })}</button>`;
        return `<button type="button" class="pin-tecla" data-tecla="${t}">${t}</button>`;
      }).join("")}
    </div>
    <button type="button" class="pin-esqueci" id="pin-esqueci">Esqueci o PIN — entrar com a senha</button>
  `;

  let digitos = "";
  let ocupado = false;
  let bloqueadoAte = 0;
  const pontos = caixa.querySelector("#pin-veu-pontos");
  const sub = caixa.querySelector("#pin-veu-sub");

  const desenhar = () => {
    pontos.innerHTML = Array.from({ length: Math.max(4, digitos.length) }, (_, i) =>
      `<span class="pin-ponto${i < digitos.length ? " cheio" : ""}"></span>`).join("");
  };
  const avisar = (msg, erro = true) => {
    sub.textContent = msg;
    sub.classList.toggle("erro", erro);
  };

  const enviar = async () => {
    if (ocupado || digitos.length < 4) return;
    if (Date.now() < bloqueadoAte) return;
    ocupado = true;
    caixa.classList.add("ocupado");
    try {
      await post("/api/pin/verificar", { pin: digitos });
      veu.remove();
      promessa = null;
      resolver();
      return;
    } catch (err) {
      digitos = "";
      desenhar();
      caixa.classList.remove("treme");
      void caixa.offsetWidth;             // reinicia a animação
      caixa.classList.add("treme");
      // O servidor manda `espera` no 429; api.js só repassa a mensagem, então a
      // contagem regressiva sai do texto ("aguarde 30 s").
      const m = /aguarde (\d+) s/.exec(err.message || "");
      if (m) {
        bloqueadoAte = Date.now() + Number(m[1]) * 1000;
        contarRegressivo();
      } else {
        avisar(err.message || "PIN incorreto");
      }
    } finally {
      ocupado = false;
      caixa.classList.remove("ocupado");
    }
  };

  const contarRegressivo = () => {
    const restante = Math.ceil((bloqueadoAte - Date.now()) / 1000);
    if (restante <= 0) { avisar("pra abrir o app", false); return; }
    avisar(`Muitas tentativas — aguarde ${restante} s`);
    setTimeout(contarRegressivo, 1000);
  };

  const tecla = (t) => {
    if (ocupado) return;
    if (t === "apagar") digitos = digitos.slice(0, -1);
    else if (t === "ok") return enviar();
    else if (digitos.length < PIN_MAX) digitos += t;
    desenhar();
  };

  caixa.querySelector(".pin-teclado").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tecla]");
    if (b) tecla(b.dataset.tecla);
  });
  const onKey = (e) => {
    if (!document.body.contains(veu)) { document.removeEventListener("keydown", onKey); return; }
    if (/^[0-9]$/.test(e.key)) tecla(e.key);
    else if (e.key === "Backspace") tecla("apagar");
    else if (e.key === "Enter") tecla("ok");
    else return;
    e.preventDefault();
  };
  document.addEventListener("keydown", onKey);

  // A saída de quem esqueceu: a senha da conta é da instalação, não do arquivo,
  // e ela é a recuperação — /login com a senha, depois Configurações → Conta.
  caixa.querySelector("#pin-esqueci").addEventListener("click", async () => {
    try { await fetch("/logout", { method: "POST" }); } catch { /* vai pro login mesmo assim */ }
    location.href = "/login";
  });

  desenhar();
}
