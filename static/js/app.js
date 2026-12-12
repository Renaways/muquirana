import { registerView, startRouter, setTabBarRenderer } from "./router.js";
import { renderTabBar } from "./tabbar.js";
import { setPrivacy, state } from "./state.js";
import { post } from "./api.js";
import { iniciarNotificacoesSistema } from "./notificacoes-sistema.js";
import { iniciarAtualizacao } from "./atualizacao.js";
import { iniciarPin, trancar } from "./pin.js";
import { iniciarMovimento } from "./motion.js";
import { garantirModoTema } from "./tema-modo.js";

import { renderDashboard } from "./views/dashboard.js";
import { renderMovimentos } from "./views/movimentos.js";
import { renderEntradas } from "./views/entradas.js";
import { renderCartao } from "./views/cartao.js";
import { renderPagamentos } from "./views/pagamentos.js";
import { renderAssinaturas } from "./views/assinaturas.js";
import { renderInvestimentos } from "./views/investimentos.js";
import { renderInventario } from "./views/inventario.js";
import { renderCambio } from "./views/cambio.js";
import { renderSimulacao } from "./views/simulacao.js";
import { renderBusca } from "./views/busca.js";
import { renderMais } from "./views/mais.js";
import { renderConfiguracoes } from "./views/configuracoes.js";
import { renderOnboarding } from "./views/onboarding.js";
import { renderNotas } from "./views/notas.js";
import { renderDas, renderDasn, renderSalario } from "./views/empresa.js";

setTabBarRenderer(renderTabBar);
setPrivacy(state.privacyOn); // apply persisted privacy toggle on boot

registerView("dashboard", renderDashboard);
registerView("movimentos", renderMovimentos);
registerView("entradas", renderEntradas);
registerView("cartao", renderCartao);
registerView("pagamentos", renderPagamentos);
registerView("assinaturas", renderAssinaturas);
registerView("investimentos", renderInvestimentos);
registerView("inventario", renderInventario);
registerView("cambio", renderCambio);
registerView("simulacao", renderSimulacao);
registerView("busca", renderBusca);
registerView("mais", renderMais);
registerView("configuracoes", renderConfiguracoes);
registerView("onboarding", renderOnboarding);
registerView("notas", renderNotas);
registerView("salario", renderSalario);
registerView("das", renderDas);
registerView("dasn", renderDasn);

// Primeiro uso: enquanto a conta não tiver passado pela tela de boas-vindas, ela
// é o destino — o Dashboard de uma instalação recém-criada não tem nada pra
// mostrar, e as chaves que ligam cotação, alerta e assistente estavam escondidas
// numa tela que ninguém abre no primeiro minuto. A marca vem do servidor, no
// <body> (ver index() em app.py).
//
// `history.replaceState` e não `location.hash =`: mexer no hash aqui dispararia
// um `hashchange` que chega DEPOIS do startRouter() logo abaixo, e a tela seria
// montada duas vezes (o mesmo motivo pelo qual busca.js espelha os filtros por
// replaceState). De quebra não sobra entrada no histórico — o começo do
// onboarding não é lugar pra onde o botão "voltar" deva levar.
//
// A condição olha o hash pra não atropelar quem já está navegando dentro do
// próprio onboarding: trocar de tema recarrega a página no meio dele.
if (document.body.dataset.onboarding && !location.hash.startsWith("#onboarding")) {
  history.replaceState(null, "", "#onboarding");
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/static/sw.js").catch(() => {});
  });
}

// PIN de abertura (pin.js): com #pin-veu no HTML a casca já chegou coberta
// pelo véu, e NADA abaixo roda antes de o PIN ser aceito — o servidor recusaria
// com 423 de qualquer forma, e cada view tentando montar por cima do véu viraria
// uma fileira de toasts de erro. O service worker fica acima porque é estático.
iniciarPin();
// Movimento extra (css/motion.css + js/motion.js): ouve o document e observa o
// #app, então precisa existir ANTES da primeira view montar — senão o primeiro
// Dashboard chegaria sem os números contando.
iniciarMovimento();
garantirModoTema();
(async () => {
  if (document.getElementById("pin-veu")) await trancar();

  startRouter();

  // CDI/IPCA de mês fechado vêm do SGS do Banco Central. O servidor faz no máximo uma busca
  // por dia (o throttle vive em /api/months/atualizar_taxas_auto, não aqui, pra valer também
  // se outro dispositivo abrir o app no mesmo dia). Fire-and-forget de propósito: é rede
  // lenta, nada na tela depende dela pra renderizar, e sem isso as taxas ficavam paradas no
  // que veio da planilha — o rendimento de todo ativo indexado saía errado.
  post("/api/months/atualizar_taxas_auto").catch(() => {});

  // Notificação do sistema (Configurações → Notificações). Sai calada quando a
  // permissão não foi concedida — nunca pede nada no boot: o navegador guarda a
  // primeira recusa e não pergunta de novo, então uma pergunta feita na hora errada
  // custa o recurso pra sempre. Quem pede é o interruptor, com o dedo do usuário
  // nele. Depois do registro do service worker de propósito: a notificação sai pelo
  // registro dele no Android.
  iniciarNotificacoesSistema();
  iniciarAtualizacao();
})();
