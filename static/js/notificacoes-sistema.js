// Notificação DO SISTEMA (a que aparece na barra do aparelho), que é um dos dois
// canais que Configurações → Notificações liga e desliga — o outro é o Telegram,
// que sai do servidor. Ver CANAIS_NOTIFICACAO em app.py.
//
// O que ela NÃO é: o sino do cabeçalho. Aquele é uma tela, só existe com o app
// aberto e mostra 7 dias; este é um aviso que chega sem ser chamado e usa a mesma
// janela curta do alerta de Telegram (3 dias, ver NOTIF_SISTEMA_DIAS).
//
// O texto vem PRONTO do servidor (`titulo`/`corpo`). Não é preguiça: o outro
// consumidor desta mesma rota é o Kotlin do APK (Notificacoes.kt), porque a
// WebView do Android não implementa a Notification API — e a mesma frase escrita
// nas duas linguagens divergiria na primeira correção.

import { get } from "./api.js";

const TAG = "cf-vencimentos";        // uma notificação só, que se substitui
const CHAVE_ULTIMA = "notifSistemaUltimaAssinatura";

// Notification e service worker só existem em contexto seguro — https ou
// localhost. Abrir o app pelo IP da máquina na rede local (http://192.168.x.x)
// NÃO é contexto seguro, e ali a API simplesmente não existe: o objeto some do
// window. Por isso a tela precisa saber disso e dizer, em vez de oferecer um
// interruptor que não faz nada. No APK quem notifica é o Android nativo, que não
// passa por aqui.
/**
 * A ponte nativa do APK (`window.CFNativo`, ver MainActivity.kt), ou null fora
 * dele. É o que permite a esta tela mostrar uma notificação no Android, onde a
 * Notification API não existe.
 */
export function ponteNativa() {
  return typeof window.CFNativo?.mostrar === "function" ? window.CFNativo : null;
}

export function suportaNotificacaoSistema() {
  return !!ponteNativa() || (typeof Notification !== "undefined" && window.isSecureContext);
}

/**
 * POR QUE não dá pra notificar aqui — os dois motivos pedem frases opostas, e
 * tratá-los como um só produzia a pior delas: dentro do APK a tela dizia "no app
 * instalado, funciona" pra quem já ESTAVA no app instalado.
 *
 *   "inseguro" — aberto pelo IP da rede local (http://192.168.x.x:5002). Aí o
 *                objeto `Notification` some do window por causa do contexto, e a
 *                saída real é abrir pelo app instalado ou por localhost.
 *   "sem-api"  — contexto seguro e mesmo assim sem `Notification`: é a WebView do
 *                Android, ou seja, o APK. Lá o aviso existe e é NATIVO
 *                (Notificacoes.kt) — quem não sabe notificar é a WebView, não o
 *                aparelho, e o canal precisa continuar ligado.
 */
export function motivoSemSuporte() {
  if (suportaNotificacaoSistema()) return null;
  return window.isSecureContext ? "sem-api" : "inseguro";
}

export function permissaoSistema() {
  const ponte = ponteNativa();
  // No APK quem decide é a permissão do ANDROID, não a do navegador — e ela não
  // tem o estado "default": ou o sistema já concedeu, ou não. Perguntar ao nativo
  // é o que evita a tela adivinhar (ver o comentário de PonteNotificacao.kt).
  if (ponte) return ponte.podeNotificar() ? "granted" : "denied";
  return suportaNotificacaoSistema() ? Notification.permission : "unsupported";
}

/**
 * Desenha uma notificação AGORA pelo caminho que existir neste aparelho — a
 * ponte nativa no APK, o service worker/Notification no navegador. Só o botão de
 * teste usa: o aviso de verdade no Android é desenhado pelo WorkManager, sem
 * passar por aqui. Devolve texto de status pra tela poder dizer o que houve.
 */
export async function mostrarAgora(titulo, corpo) {
  const ponte = ponteNativa();
  if (ponte) return ponte.mostrar(titulo, corpo);
  if (permissaoSistema() !== "granted") return "sem permissão de notificação";
  await mostrar(titulo, corpo);
  return "avisado";
}

// Só chamada a partir de um clique no interruptor. Pedir permissão sozinho no
// boot é o caminho mais curto pro "bloquear pra sempre": o navegador guarda a
// recusa e não pergunta de novo, e aí nem quem QUER ativar consegue.
export async function pedirPermissaoSistema() {
  if (!suportaNotificacaoSistema()) return "unsupported";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

async function registroSW() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

async function mostrar(titulo, corpo) {
  const opcoes = {
    body: corpo,
    tag: TAG,                 // substitui a anterior em vez de empilhar
    renotify: true,
    icon: "/static/icon.svg",
    badge: "/static/icon.svg",
    data: { url: "/" },
  };
  // No Android o construtor `new Notification()` é proibido numa página com
  // service worker registrado (lança TypeError); lá só vale a do registro. No
  // desktop as duas funcionam. Tenta a do registro primeiro por isso.
  const reg = await registroSW();
  if (reg) return reg.showNotification(titulo, opcoes);
  new Notification(titulo, opcoes);
}

async function fechar() {
  const reg = await registroSW();
  if (!reg?.getNotifications) return;
  try {
    (await reg.getNotifications({ tag: TAG })).forEach((n) => n.close());
  } catch { /* nada a fechar */ }
}

function ler(chave) { try { return localStorage.getItem(chave); } catch { return null; } }
function gravar(chave, valor) {
  try { valor === null ? localStorage.removeItem(chave) : localStorage.setItem(chave, valor); } catch { /* privada */ }
}

/**
 * Busca o que está pendente e notifica se — e só se — o CONJUNTO mudou desde a
 * última vez NESTE aparelho.
 *
 * A assinatura é o conjunto de chaves, não a contagem: pagar uma conta e outra
 * vencer no mesmo dia mantém "2 vencendo", e sem comparar as chaves o segundo
 * aviso nunca chegaria. E o "já mostrei" é por navegador (localStorage), não no
 * banco: dispensar no celular não pode apagar a notificação que está na barra do
 * computador — quem é compartilhado é o "visualizado" do sino, que o servidor já
 * aplica antes de responder.
 */
export async function sincronizarNotificacoesSistema() {
  if (permissaoSistema() !== "granted") return;
  let dados;
  try {
    dados = await get("/api/notificacoes/sistema/pendentes");
  } catch {
    return;   // sem rede: a notificação de hoje simplesmente não sai
  }
  if (!dados.canal || !dados.itens.length) {
    // Nada pendente (ou canal desligado): tira da barra o que já estava lá. Uma
    // notificação de conta já paga é pior que notificação nenhuma.
    gravar(CHAVE_ULTIMA, null);
    return fechar();
  }
  const assinatura = dados.itens.map((i) => i.chave).sort().join("|");
  if (assinatura === ler(CHAVE_ULTIMA)) return;
  gravar(CHAVE_ULTIMA, assinatura);
  await mostrar(dados.titulo, dados.corpo);
}

/**
 * Liga o canal no boot. Duas oportunidades de checar, as duas baratas: agora e
 * toda vez que o app volta pra frente. Não há timer: um app financeiro aberto o
 * dia inteiro numa aba não precisa reavaliar de minuto em minuto, e a volta do
 * segundo plano é justamente quando um celular reabre o app.
 */
export function iniciarNotificacoesSistema() {
  // No APK quem avisa é o WorkManager, uma vez por dia, com o app fechado. Deixar
  // este sync rodar por cima da ponte faria o aparelho notificar toda vez que o
  // app fosse ABERTO — com a pessoa já olhando pra tela, e com o sino ali do lado.
  // Aviso que chega enquanto você olha pra ele não é aviso, é ruído.
  if (ponteNativa()) return;
  if (permissaoSistema() !== "granted") return;
  sincronizarNotificacoesSistema();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sincronizarNotificacoesSistema();
  });
}
