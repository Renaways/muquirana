// App-shell cache — /api/* é sempre buscado ao vivo, nunca cacheado, pra que
// dado financeiro jamais seja servido velho.
//
// Estratégia: NETWORK-FIRST com timeout, para o app shell.
// Antes era cache-first, e isso tinha um efeito ruim: qualquer mudança em
// CSS/JS só chegava em quem já tinha o app instalado depois de subir o número
// do CACHE à mão — esquecer o bump significava um celular preso numa versão
// antiga pra sempre. Agora a rede vem primeiro e o cache é a rede de segurança:
// recarregar já mostra a versão nova, e sem conexão o app continua abrindo.
//
// O timeout é o que torna isso viável no celular: sem ele, estar fora de casa
// (servidor inalcançável, mas Wi-Fi/4G ativos) faria cada requisição esperar o
// timeout de TCP antes de cair no cache, e o app pareceria travado por vários
// segundos. Com 2,5s ele abre quase na hora, offline.
//
// O CACHE ainda existe e o activate ainda limpa versões antigas, mas subir esse
// número deixou de ser obrigatório a cada ajuste de design — só serve pra forçar
// uma limpeza geral. (v7 foi um desses: o Flask servia static/ com max-age de 12h
// por padrão, então o navegador nem chegava a perguntar ao servidor e ficava meio
// dia inteiro na versão antiga do JS/CSS. Corrigido em app.py com
// SEND_FILE_MAX_AGE_DEFAULT = 0; o bump aqui limpa o que já tinha sido guardado.)
const CACHE = "cf-shell-v7";
const TIMEOUT_REDE = 2500;
// TODOS os pares de tema entram na lista: qual deles o <head> vai pedir depende
// de uma preferência gravada no banco (ver TEMAS_UI em app.py), e o service
// worker não tem como saber disso na instalação. Guardar só um significaria abrir
// sem tema nenhum offline pra quem usa outro — alguns arquivos a mais é barato
// perto de um app sem CSS. Tema novo aqui em app.py entra aqui também.
const SHELL = [
  "/", "/static/css/tokens.css", "/static/css/base.css", "/static/css/layout.css",
  "/static/css/aurora-tokens.css", "/static/css/aurora-components.css",
  "/static/css/glass-tokens.css", "/static/css/glass-components.css",
  "/static/css/desktop.css", "/static/css/motion.css",
  "/static/js/app.js", "/static/manifest.json", "/static/icon.svg",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

// `cache: "no-cache"` obriga a ida ao servidor a PASSAR POR CIMA do cache HTTP do
// navegador — ele ainda usa o que tem guardado, mas só depois de confirmar com um
// If-Modified-Since. Sem isso, "network-first" era só meia verdade: o fetch() daqui
// passa pelo mesmo cache do navegador, e enquanto o Flask mandava max-age de 12h
// (ver SEND_FILE_MAX_AGE_DEFAULT em app.py) o service worker recebia a cópia velha
// achando que tinha ido à rede. Resultado: reiniciar o servidor não mudava nada na
// tela, em nenhum dispositivo, por até meio dia.
//
// Só pra GET de mesma origem que não seja navegação: `new Request(req, ...)` estoura
// em requisições com mode "navigate", e a casca de "/" não é o que fica velho.
function comRevalidacao(req) {
  if (req.mode === "navigate") return req;
  try {
    return new Request(req, { cache: "no-cache" });
  } catch {
    return req; // navegador que não aceita: segue com a requisição original
  }
}

function buscarComTimeout(req) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), TIMEOUT_REDE);
    fetch(comRevalidacao(req)).then(
      (res) => { clearTimeout(t); resolve(res); },
      (err) => { clearTimeout(t); reject(err); }
    );
  });
}

// Toque na notificação do sistema (ver js/notificacoes-sistema.js): traz pra
// frente a janela que já existe em vez de abrir uma segunda — no celular o app
// costuma estar aberto atrás, e uma aba nova por notificação viraria uma pilha
// delas. Só abre uma quando não há nenhuma.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const destino = e.notification.data?.url || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((janelas) => {
      for (const j of janelas) {
        if (j.url.includes(self.location.origin)) return j.focus();
      }
      return self.clients.openWindow(destino);
    })
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith("/api/") || e.request.method !== "GET") return;

  e.respondWith(
    buscarComTimeout(e.request)
      .then((res) => {
        // `opaque` são as respostas de outra origem sem CORS (o CSS do Google
        // Fonts cai aqui). Não dá pra ler o status delas, mas guardar é o que
        // mantém a tipografia funcionando offline — e é o que o cache-first
        // anterior já fazia, sem nem checar.
        if (res && (res.ok || res.type === "opaque")) {
          const copia = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copia)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(e.request).then((cached) => {
          if (cached) return cached;
          // Navegação sem nada no cache pro endereço exato: o app é uma SPA com
          // rota em hash, então a casca de "/" serve qualquer rota.
          if (e.request.mode === "navigate") return caches.match("/");
          return Response.error();
        })
      )
  );
});
