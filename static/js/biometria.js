// A tranca de abertura do APK — Configurações → Conta → "Pedir digital ao abrir".
//
// Este módulo é minúsculo de propósito: TODO o trabalho é do Kotlin (Biometria.kt
// + o ciclo de vida em MainActivity.kt). O que sobra pro JS é uma pergunta só —
// "este aparelho consegue?" —, porque o interruptor grava uma preferência da
// CONTA (vale em qualquer aparelho, e é o APK que a lê) enquanto a resposta a essa
// pergunta é do APARELHO. As duas divergem, e é normal que divirjam: é o mesmo
// desenho do canal "Neste aparelho" das notificações, e pela mesma razão a tela
// nunca desabilita o interruptor — quem não consegue é este aparelho, e tirar o
// controle daqui tiraria a única porta pra ligar a tranca no celular.
//
// O que este módulo NÃO faz, e não deve passar a fazer: pedir a digital. A tranca
// existe pra que a WebView não apareça sem autenticação — um pedido partindo de
// dentro da WebView já seria tarde demais, porque a tela já estaria à mostra.

/**
 * O que o aparelho consegue, direto do Android:
 *
 *   "ok"           — tem digital (ou PIN) e dá pra trancar.
 *   "sem-cadastro" — tem o hardware, mas não há digital NEM PIN cadastrado.
 *   "sem-hardware" — não tem leitor.
 *   "indisponivel" — sensor ocupado ou estado que o Android não classifica.
 *   "sem-app"      — não é o APK: navegador, PWA ou desktop. A ponte não existe.
 */
export function estadoBiometria() {
  const ponte = window.CFNativo;
  if (typeof ponte?.biometriaEstado !== "function") return "sem-app";
  try {
    return ponte.biometriaEstado() || "indisponivel";
  } catch {
    // Ponte de versão anterior do APK (só notificação): o app é mais novo que o
    // APK instalado, e isso é um estado normal enquanto não se reinstala.
    return "sem-app";
  }
}
