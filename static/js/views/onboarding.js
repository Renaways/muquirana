// ---------------------------------------------------------------------------
// Primeiro uso — a tela que aparece uma vez, logo depois de criar a conta
// ---------------------------------------------------------------------------
// Existe porque tudo que este app precisa saber pra funcionar por inteiro (token
// da brapi, bot do Telegram, chave da OpenRouter, taxas do Banco Central) morava
// numa tela de Configurações que ninguém tem motivo pra abrir no primeiro
// minuto — e duas dessas chaves não tinham tela nenhuma. Quem instalava chegava
// no Dashboard com cotação parada, alerta mudo e assistente desligado, sem nada
// dizendo que faltava configurar.
//
// TRÊS REGRAS que a tela segue, e todas as três têm motivo:
//
// 1. NADA AQUI É OBRIGATÓRIO. Toda etapa tem saída, e o botão de avançar diz
//    "Pular esta etapa" enquanto o campo estiver vazio — em vez de um "Continuar"
//    que finge que o passo foi cumprido. O app funciona inteiro sem nenhuma
//    dessas chaves; o que elas ligam são recursos, não o básico.
//
// 2. "SEUS DADOS" É A PRIMEIRA ETAPA, e isso não é gosto: /api/restore substitui
//    o banco inteiro e preserva SÓ auth_usuario/auth_senha_hash/secret_key (ver a
//    rota em app.py). Restaurar um backup depois de escolher a cor e colar o
//    token do Telegram jogaria os dois fora sem avisar. Restaurando primeiro, o
//    que vem do backup é o ponto de partida das etapas seguintes.
//
// 3. AS FOLHAS DE APARÊNCIA SÃO AS MESMAS DE CONFIGURAÇÕES, importadas de lá em
//    vez de reescritas. A folha de cor carrega a lógica de prévia e desfazer que
//    o CLAUDE.md descreve em detalhe; uma segunda cópia dela divergiria na
//    primeira correção. O efeito colateral é bom: as duas linhas que a pessoa vê
//    aqui são as mesmas que ela vai reencontrar em Configurações depois.
//
// O passo em curso vive no hash (#onboarding?passo=telegram), e não numa
// variável: trocar de tema RECARREGA a página (ver openTemaUi), e sem o passo na
// URL a etapa de Aparência jogaria a pessoa de volta pro começo toda vez que ela
// experimentasse um tema.

import { get, put, post, postForm } from "../api.js";
import { icon } from "../icons.js";
import { escapeHtml } from "../format.js";
import { toast, confirmDialog } from "../ui.js";
import { navigate } from "../router.js";
import {
  openTemaUi, openCorDestaque, temaUiAtual, corAtual, nomeDaCor, mesFechado,
  secaoAssistenteHtml, bindSecaoAssistente,
  secaoTrancaHtml, bindTranca, avisoBackupHtml,
} from "./configuracoes.js";

const ICONE = { size: 15, color: "#fff", strokeWidth: 2.2 };

function linhaSeta() {
  return `<span class="ajuste-seta">${icon("chevron-right", { size: 15, color: "var(--color-neutral-500)" })}</span>`;
}

function linhaCampo({ id, rotulo, tint, nomeIcone, valor, placeholder, senha = false }) {
  return `<label class="ajuste-linha" style="--tint:${tint}">
    <span class="ajuste-icone">${icon(nomeIcone, ICONE)}</span>
    <span class="ajuste-rotulo">${rotulo}</span>
    <input class="ajuste-campo" id="${id}" ${senha ? 'type="password"' : ""}
           value="${escapeHtml(valor || "")}" placeholder="${placeholder}"
           autocomplete="off" spellcheck="false">
  </label>`;
}

function linhaAcao({ id, rotulo, tint, nomeIcone }) {
  return `<button class="ajuste-linha ajuste-acao" id="${id}" type="button" style="--tint:${tint}">
    <span class="ajuste-icone">${icon(nomeIcone, ICONE)}</span>
    <span class="ajuste-rotulo">${rotulo}</span>
  </button>`;
}

// Gêmeo do salvaAoSair() de configuracoes.js — mesma convenção (o campo vale ao
// perder o foco, sem botão Salvar), com um passo a mais: aqui o rodapé precisa
// reavaliar o próprio rótulo, porque preencher o campo é justamente o que troca
// "Pular esta etapa" por "Continuar".
function salvaAoSair(raiz, seletor, rota, msg, aoSalvar) {
  raiz.querySelector(seletor).addEventListener("change", async (e) => {
    try {
      await put(rota, { valor: e.target.value });
      toast(msg);
      if (aoSalvar) aoSalvar();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------------------
// As etapas
// ---------------------------------------------------------------------------
// `feito(ctx)` decide só o RÓTULO do botão de avançar — nunca se dá pra avançar.
// `chrome: true` marca abertura e fechamento, que não contam como etapa nem
// aparecem na contagem de pontinhos.

const PASSOS = [
  {
    id: "inicio",
    chrome: true,
    titulo: "Bem-vindo",
    icone: "wallet",
    tint: "var(--color-accent)",
    corpo() {
      // Derivada de PASSOS, e não escrita à mão: uma segunda lista envelheceria
      // sozinha na primeira etapa acrescentada ou removida. Cada linha já vem
      // com o ícone e a cor da etapa que ela anuncia, então a capa é a legenda
      // do que vai aparecer.
      const item = (p) => `<div class="ajuste-linha" style="--tint:${p.tint}">
        <span class="ajuste-icone">${icon(p.icone, ICONE)}</span>
        <span class="ajuste-rotulo">${escapeHtml(p.chamada)}</span>
      </div>`;
      const etapas = PASSOS.filter((p) => !p.chrome);
      return `
        <p class="onb-intro">
          Seu controle financeiro está pronto pra usar. Antes de começar,
          ${etapas.length} ajustes rápidos — <b>nenhum deles é obrigatório</b>, e o
          que você pular agora continua disponível em Configurações depois.
        </p>
        <section class="ajustes-secao">
          <div class="ajustes-titulo">O que vem pela frente</div>
          <div class="ajustes-grupo">${etapas.map(item).join("")}</div>
        </section>`;
    },
  },

  {
    id: "dados",
    titulo: "Seus dados",
    icone: "download",
    tint: "var(--color-accent-3)",
    chamada: "Restaurar um backup, se já tiver um",
    resumo: "Dados iniciais",
    // Chegar ao fim significa que NÃO houve restauração nesta passagem: restaurar
    // recarrega em "/" e recomeça. Dizer "Backup restaurado — Pronto" pra quem
    // começou do zero seria mentira, e é a única linha do resumo cujo "Pronto"
    // não vem de um campo preenchido.
    valorResumo: () => "Do zero",
    // Sempre "Continuar": começar do zero é uma resposta legítima à pergunta
    // desta etapa, não uma etapa pulada.
    feito: () => true,
    corpo() {
      return `
        <p class="onb-intro">
          Se você já usava este app em outro aparelho, traga tudo de uma vez pelo
          arquivo de backup. Se está começando agora, siga adiante — o app já criou
          os doze meses do ano pra você.
        </p>
        <section class="ajustes-secao">
          <div class="ajustes-titulo">Restaurar backup</div>
          <div class="ajustes-grupo">
            <label class="ajuste-linha" style="--tint:var(--color-accent-3)">
              <span class="ajuste-icone">${icon("file-text", ICONE)}</span>
              <span class="ajuste-rotulo">Arquivo</span>
              <span class="ajuste-valor" id="nome-arquivo">Escolher…</span>
              ${linhaSeta()}
              <input id="f-arquivo" type="file" accept=".db,application/octet-stream" hidden>
            </label>
            <label class="ajuste-linha" style="--tint:var(--color-neutral-500)">
              <span class="ajuste-icone">${icon("lock", ICONE)}</span>
              <span class="ajuste-rotulo">Sua senha</span>
              <input class="ajuste-campo" id="f-senha" type="password"
                     placeholder="A que você acabou de criar" autocomplete="current-password">
            </label>
            ${linhaAcao({ id: "btnRestaurar", rotulo: "Restaurar agora", tint: "var(--color-accent)", nomeIcone: "upload" })}
          </div>
          <p class="ajustes-nota">
            É a primeira etapa de propósito: restaurar substitui todas as
            configurações pelas do arquivo, então fazer isso depois apagaria o que
            você ajustar nas próximas telas. Seu usuário e sua senha continuam os
            desta instalação.
          </p>
        </section>`;
    },
    montar(scroll) {
      const campoArquivo = scroll.querySelector("#f-arquivo");
      campoArquivo.addEventListener("change", () => {
        const f = campoArquivo.files[0];
        scroll.querySelector("#nome-arquivo").textContent = f ? f.name : "Escolher…";
      });

      const btn = scroll.querySelector("#btnRestaurar");
      const rotulo = btn.querySelector(".ajuste-rotulo");
      btn.addEventListener("click", async () => {
        const arquivo = campoArquivo.files[0];
        const senha = scroll.querySelector("#f-senha").value;
        if (!arquivo) return toast("Escolha o arquivo .db do backup", true);
        if (!senha) return toast("Informe sua senha", true);
        if (!(await confirmDialog(`Trazer todos os dados de "${escapeHtml(arquivo.name)}" pra este app?`))) return;
        const fd = new FormData();
        fd.append("file", arquivo);
        fd.append("senha", senha);
        btn.disabled = true;
        rotulo.textContent = "Restaurando…";
        try {
          await postForm("/api/restore", fd);
          toast("Backup restaurado — recarregando");
          // Recarrega em "/" (sem hash) em vez de seguir pra próxima etapa: o banco
          // inteiro trocou por baixo, inclusive a marca de onboarding concluído. Quem
          // decide o que vem agora é o servidor — se o backup era de uma instalação
          // já configurada, o certo é abrir o app, não repetir a configuração dela.
          setTimeout(() => location.replace("/"), 900);
        } catch (err) {
          btn.disabled = false;
          rotulo.textContent = "Restaurar agora";
          toast(err.message, true);
        }
      });
    },
  },

  {
    id: "biometria",
    titulo: "Trancar o app",
    icone: "fingerprint",
    tint: "var(--color-accent-2)",
    chamada: "Digital ou PIN ao abrir",
    resumo: "Tranca ao abrir",
    feito: (ctx) => ctx.biometria || ctx.pin,
    valorResumo: (ctx) => [ctx.biometria && "Digital", ctx.pin && "PIN"].filter(Boolean).join(" e "),
    // A seção é a MESMA de Configurações (secaoTrancaHtml), não uma cópia: a
    // legenda da digital tem cinco estados que dependem do aparelho, e a do PIN
    // abre folhas com senha — escrevê-las duas vezes garantiria divergência na
    // primeira correção.
    corpo(ctx) {
      return `
        <p class="onb-intro">
          O app pode pedir algo antes de abrir — como um app de banco. No celular,
          a digital (só no aplicativo Android instalado); em qualquer lugar, um PIN.
          A senha continua existindo por trás: a tranca vem antes dela, não no
          lugar dela.
        </p>
        ${secaoTrancaHtml({ biometria: ctx.biometria, pin: ctx.pin })}`;
    },
    montar(scroll, ctx, { atualizarRodape }) {
      bindTranca(scroll, (campo, ligado) => {
        ctx[campo] = ligado;
        atualizarRodape();
      });
    },
  },

  {
    id: "aparencia",
    titulo: "Aparência",
    icone: "droplet",
    tint: "#8a5cff",
    chamada: "Aparência: tema e cor",
    resumo: "Aparência escolhida",
    valorResumo: (ctx) => temaUiAtual(ctx.tema).nome,
    feito: () => true,
    corpo(ctx) {
      return `
        <p class="onb-intro">
          Duas peles completas e uma cor de destaque que repinta o app inteiro.
          Dá pra trocar quantas vezes quiser, agora ou depois.
        </p>
        <section class="ajustes-secao">
          <div class="ajustes-titulo">Tema</div>
          <div class="ajustes-grupo">
            <button class="ajuste-linha" id="btnTemaUi" type="button" style="--tint:${temaUiAtual(ctx.tema).cor_efetiva}">
              <span class="ajuste-icone">${icon("sliders", ICONE)}</span>
              <span class="ajuste-rotulo">Tema</span>
              <span class="ajuste-valor">${escapeHtml(temaUiAtual(ctx.tema).nome)}</span>
              ${linhaSeta()}
            </button>
            <button class="ajuste-linha" id="btnCorDestaque" type="button" style="--tint:${corAtual(ctx.tema)}">
              <span class="ajuste-icone">${icon("droplet", ICONE)}</span>
              <span class="ajuste-rotulo">Cor de destaque</span>
              <span class="ajuste-valor" id="corNome">${escapeHtml(nomeDaCor(ctx.tema))}</span>
              <span class="amostra-cor" id="corAmostra" style="background:${corAtual(ctx.tema)}"></span>
              ${linhaSeta()}
            </button>
          </div>
          <p class="ajustes-nota">
            Trocar de tema recarrega a tela uma vez e volta pra cá. A cor é
            lembrada separadamente em cada tema — experimentar um não custa a
            escolha do outro. O verde de entrada e o vermelho de perigo nunca
            mudam: eles querem dizer alguma coisa.
          </p>
        </section>`;
    },
    montar(scroll, ctx) {
      scroll.querySelector("#btnTemaUi")
        .addEventListener("click", (e) => openTemaUi(ctx.tema, e.currentTarget));
      scroll.querySelector("#btnCorDestaque").addEventListener("click", (e) => {
        openCorDestaque(ctx.tema, e.currentTarget, () => {
          scroll.querySelector("#corNome").textContent = nomeDaCor(ctx.tema);
          scroll.querySelector("#corAmostra").style.background = corAtual(ctx.tema);
          scroll.querySelector("#btnCorDestaque").style.setProperty("--tint", corAtual(ctx.tema));
        });
      });
    },
  },

  {
    id: "indices",
    titulo: "CDI e IPCA",
    icone: "landmark",
    tint: "var(--color-accent)",
    chamada: "Índices CDI e IPCA",
    resumo: "CDI e IPCA buscados",
    // Já "feito" se os meses fechados do ano têm taxa — a busca automática do boot
    // pode ter resolvido isto sozinha antes de a pessoa chegar aqui.
    feito: (ctx) => ctx.indices.fechados > 0 && ctx.indices.comTaxa >= ctx.indices.fechados,
    corpo(ctx) {
      const { fechados, comTaxa } = ctx.indices;
      const emDia = fechados > 0 && comTaxa >= fechados;
      return `
        <p class="onb-intro">
          O CDI e o IPCA de cada mês são o que transforma um CDB em rendimento na
          tela de Investimentos. Vêm do Banco Central, de graça e sem cadastro.
        </p>
        <section class="ajustes-secao">
          <div class="ajustes-titulo">${ctx.ano}</div>
          <div class="ajustes-grupo">
            <div class="ajuste-linha" style="--tint:var(--color-accent-2)">
              <span class="ajuste-icone">${icon("calendar", ICONE)}</span>
              <span class="ajuste-texto">
                <span class="ajuste-rotulo">Meses já fechados</span>
                <span class="ajuste-sub" id="sub-indices">${
                  fechados === 0
                    ? "Nenhum ainda — o ano acabou de começar"
                    : `${comTaxa} de ${fechados} com CDI e IPCA preenchidos`
                }</span>
              </span>
              <span class="ajuste-valor" id="val-indices">${emDia ? "Em dia" : "—"}</span>
            </div>
            ${linhaAcao({ id: "btnIndices", rotulo: "Buscar no Banco Central", tint: "var(--color-accent)", nomeIcone: "repeat" })}
          </div>
          <p class="ajustes-nota">
            Depois disto o app busca sozinho, no máximo uma vez por dia. Só mês já
            fechado é sobrescrito — o mês em curso e as projeções ficam como estão.
          </p>
        </section>`;
    },
    montar(scroll, ctx, { atualizarRodape }) {
      const btn = scroll.querySelector("#btnIndices");
      const rotulo = btn.querySelector(".ajuste-rotulo");
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        rotulo.textContent = "Buscando…";
        try {
          const r = await post("/api/months/atualizar_taxas", { ano: ctx.ano });
          const meses = (await get("/api/months")).filter((m) => m.ano === ctx.ano);
          const hoje = new Date();
          const fechados = meses.filter((m) => mesFechado(m, hoje));
          ctx.indices = {
            fechados: fechados.length,
            comTaxa: fechados.filter((m) => m.cdi && m.ipca).length,
          };
          scroll.querySelector("#sub-indices").textContent =
            `${ctx.indices.comTaxa} de ${ctx.indices.fechados} com CDI e IPCA preenchidos`;
          scroll.querySelector("#val-indices").textContent =
            ctx.indices.comTaxa >= ctx.indices.fechados && ctx.indices.fechados > 0 ? "Em dia" : "—";
          atualizarRodape();
          if (r.falhas.length) {
            toast(`Banco Central indisponível para ${r.falhas.map((f) => f.campo.toUpperCase()).join(" e ")}`, true);
          } else if (!r.mudancas.length) {
            toast("Índices já estavam em dia");
          } else {
            toast(`${r.mudancas.length} índice${r.mudancas.length > 1 ? "s atualizados" : " atualizado"}`);
          }
        } catch (err) {
          toast(err.message, true);
        } finally {
          btn.disabled = false;
          rotulo.textContent = "Buscar no Banco Central";
        }
      });
    },
  },

  {
    id: "cotacoes",
    titulo: "Cotações",
    icone: "trending-up",
    tint: "var(--color-accent-2)",
    chamada: "Cotações da bolsa",
    resumo: "Token da brapi.dev",
    feito: (ctx) => !!ctx.brapi,
    corpo(ctx) {
      return `
        <p class="onb-intro">
          Preço de ação, FII e ETF vem da brapi.dev. Sem o token, a tela de
          Investimentos continua funcionando — só não atualiza a cotação sozinha.
        </p>
        <section class="ajustes-secao">
          <div class="ajustes-titulo">brapi.dev</div>
          <div class="ajustes-grupo">
            ${linhaCampo({
              id: "f-brapi", rotulo: "Token", tint: "var(--color-accent-2)",
              nomeIcone: "key", valor: ctx.brapi, placeholder: "Cole aqui", senha: true,
            })}
            ${linhaAcao({ id: "btnTestarBrapi", rotulo: "Testar com PETR4", tint: "var(--color-accent-3)", nomeIcone: "check" })}
          </div>
          <p class="ajustes-nota">
            O token é gratuito: crie uma conta em brapi.dev e copie o token do
            painel. Salva sozinho ao sair do campo.
          </p>
        </section>`;
    },
    montar(scroll, ctx, { atualizarRodape }) {
      salvaAoSair(scroll, "#f-brapi", "/api/config/brapi_token", "Token salvo", () => {
        ctx.brapi = scroll.querySelector("#f-brapi").value.trim();
        atualizarRodape();
      });
      const btn = scroll.querySelector("#btnTestarBrapi");
      const rotulo = btn.querySelector(".ajuste-rotulo");
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        rotulo.textContent = "Consultando…";
        try {
          const r = await get("/api/mercado/cotacao/PETR4");
          toast(`${r.nome} — R$ ${Number(r.preco).toFixed(2).replace(".", ",")}`);
        } catch (err) {
          toast(err.message, true);
        } finally {
          btn.disabled = false;
          rotulo.textContent = "Testar com PETR4";
        }
      });
    },
  },

  {
    id: "telegram",
    titulo: "Alertas",
    icone: "bell",
    tint: "#8a5cff",
    chamada: "Alertas no Telegram",
    resumo: "Alertas no Telegram",
    feito: (ctx) => !!(ctx.botToken && ctx.chatId),
    corpo(ctx) {
      return `
        <p class="onb-intro">
          O app avisa no Telegram o que está pra vencer e o que já atrasou. Sem
          isso, os mesmos avisos continuam aparecendo no sino, dentro do app.
        </p>
        <section class="ajustes-secao">
          <div class="ajustes-titulo">Telegram</div>
          <div class="ajustes-grupo">
            ${linhaCampo({
              id: "f-bot", rotulo: "Bot token", tint: "#8a5cff",
              nomeIcone: "key", valor: ctx.botToken, placeholder: "Cole aqui", senha: true,
            })}
            ${linhaCampo({
              id: "f-chat", rotulo: "Chat ID", tint: "var(--color-accent-2)",
              nomeIcone: "user", valor: ctx.chatId, placeholder: "Cole aqui",
            })}
            ${linhaAcao({ id: "btnTestarTelegram", rotulo: "Enviar alerta de teste", tint: "var(--color-accent-3)", nomeIcone: "mail" })}
          </div>
          <p class="ajustes-nota">
            O bot token sai de uma conversa com o @BotFather no Telegram; o chat ID,
            do @userinfobot. Cada campo salva sozinho ao sair dele.
          </p>
        </section>`;
    },
    montar(scroll, ctx, { atualizarRodape }) {
      const sincronizar = () => {
        ctx.botToken = scroll.querySelector("#f-bot").value.trim();
        ctx.chatId = scroll.querySelector("#f-chat").value.trim();
        atualizarRodape();
      };
      salvaAoSair(scroll, "#f-bot", "/api/config/telegram_bot_token", "Bot token salvo", sincronizar);
      salvaAoSair(scroll, "#f-chat", "/api/config/telegram_chat_id", "Chat ID salvo", sincronizar);

      const btn = scroll.querySelector("#btnTestarTelegram");
      const rotulo = btn.querySelector(".ajuste-rotulo");
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        rotulo.textContent = "Enviando…";
        try {
          await post("/api/notificacoes/telegram/testar");
          toast("Alerta enviado — confira o Telegram");
        } catch (err) {
          toast(err.message, true);
        } finally {
          btn.disabled = false;
          rotulo.textContent = "Enviar alerta de teste";
        }
      });
    },
  },

  {
    id: "assistente",
    titulo: "Assistente",
    icone: "zap",
    tint: "var(--color-accent-3)",
    chamada: "Assistente por IA",
    resumo: "Assistente por IA",
    feito: (ctx) => !!ctx.openrouterKey,
    // A seção é a MESMA que Configurações mostra (secaoAssistenteHtml em
    // configuracoes.js) — dois campos e um teste que não podem divergir entre as
    // duas telas. Aqui só o parágrafo de abertura é próprio da etapa.
    corpo(ctx) {
      return `
        <p class="onb-intro">
          Última etapa, e a mais dispensável de todas: o app funciona inteiro sem
          assistente nenhum. Se quiser experimentar, é aqui.
        </p>
        ${secaoAssistenteHtml({ chave: ctx.openrouterKey, modelo: ctx.openrouterModel })}`;
    },
    montar(scroll, ctx, { atualizarRodape }) {
      bindSecaoAssistente(scroll, () => {
        ctx.openrouterKey = scroll.querySelector("#f-or-key").value.trim();
        atualizarRodape();
      });
    },
  },

  {
    id: "fim",
    chrome: true,
    titulo: "Tudo pronto",
    icone: "check",
    tint: "var(--color-accent-3)",
    corpo(ctx) {
      const linha = (passo) => {
        const ok = passo.feito(ctx);
        const valor = ok ? (passo.valorResumo ? passo.valorResumo(ctx) : "Pronto") : "Pulado";
        return `<div class="ajuste-linha" style="--tint:${ok ? "var(--color-accent-3)" : "var(--color-neutral-600)"}">
          <span class="ajuste-icone">${icon(ok ? "check" : "dot", ICONE)}</span>
          <span class="ajuste-rotulo"${ok ? "" : ' style="color:var(--color-neutral-500)"'}>${passo.resumo}</span>
          <span class="ajuste-valor">${escapeHtml(valor)}</span>
        </div>`;
      };
      const pulados = PASSOS.filter((p) => !p.chrome && !p.feito(ctx));
      return `
        <p class="onb-intro">
          Seu app está configurado${pulados.length ? " no que você quis configurar" : ""}.
          Ele já está pronto pra receber o primeiro lançamento.
        </p>
        ${avisoBackupHtml(null, { setup: true })}
        <section class="ajustes-secao">
          <div class="ajustes-titulo">Resumo</div>
          <div class="ajustes-grupo">
            ${PASSOS.filter((p) => !p.chrome).map(linha).join("")}
          </div>
          ${pulados.length ? `<p class="ajustes-nota">
            O que ficou de fora está em <b>Configurações</b>, na barra de baixo —
            nada aqui é definitivo, e ligar depois não custa nada.
          </p>` : ""}
        </section>`;
    },
  },
];

const porId = (id) => PASSOS.findIndex((p) => p.id === id);

// ---------------------------------------------------------------------------

async function carregarContexto() {
  const [tema, brapi, botToken, chatId, orKey, orModel, meses, biometria, pin] = await Promise.all([
    get("/api/tema"),
    get("/api/config/brapi_token"),
    get("/api/config/telegram_bot_token"),
    get("/api/config/telegram_chat_id"),
    get("/api/config/openrouter_api_key"),
    get("/api/config/openrouter_model"),
    get("/api/months"),
    get("/api/config/biometria_ligada"),
    get("/api/pin"),
  ]);
  const hoje = new Date();
  const ano = hoje.getFullYear();
  const fechados = meses.filter((m) => m.ano === ano && mesFechado(m, hoje));
  return {
    tema,
    ano,
    brapi: brapi.valor || "",
    botToken: botToken.valor || "",
    chatId: chatId.valor || "",
    openrouterKey: orKey.valor || "",
    openrouterModel: orModel.valor || "",
    biometria: biometria.valor === "1",
    pin: pin.ligado,
    indices: {
      fechados: fechados.length,
      comTaxa: fechados.filter((m) => m.cdi && m.ipca).length,
    },
  };
}

async function concluir() {
  try {
    await put("/api/config/onboarding_concluido", { valor: "1" });
  } catch (err) {
    // Falhar aqui só significa ver esta tela de novo na próxima abertura — não é
    // motivo pra prender ninguém nela.
    toast(err.message, true);
  }
  delete document.body.dataset.onboarding;
  navigate("dashboard");
}

export async function renderOnboarding(params = {}) {
  const root = document.getElementById("view-onboarding");
  const indice = Math.max(0, porId(params.passo || "inicio"));
  const passo = PASSOS[indice];
  const configuraveis = PASSOS.filter((p) => !p.chrome);
  const posicao = configuraveis.indexOf(passo);

  root.innerHTML = `
    <div class="scr-header">
      <div>
        <div class="scr-kicker">PRIMEIROS PASSOS</div>
        <h3>${escapeHtml(passo.titulo)}</h3>
      </div>
    </div>
    <div class="scr-scroll"><div class="loading-hint">Carregando…</div></div>
  `;
  const scroll = root.querySelector(".scr-scroll");

  let ctx;
  try {
    ctx = await carregarContexto();
  } catch (err) {
    scroll.innerHTML = `<p class="onb-intro">Não deu pra carregar as configurações: ${escapeHtml(err.message)}</p>`;
    return;
  }

  const pontos = configuraveis
    .map((p, i) => `<span class="onb-passo${i === posicao ? " atual" : i < posicao || posicao < 0 ? " feito" : ""}"></span>`)
    .join("");

  scroll.innerHTML = `
    <div class="onb-topo">
      <span class="onb-hero" style="--tint:${passo.tint}">${icon(passo.icone, { size: 26, color: "#fff", strokeWidth: 2 })}</span>
      ${passo.chrome ? "" : `<div class="onb-passos">${pontos}</div>
      <div class="onb-contagem">Etapa ${posicao + 1} de ${configuraveis.length}</div>`}
    </div>
    ${passo.corpo(ctx)}
    <div class="onb-rodape">
      ${indice > 0 && passo.id !== "fim" ? `<button class="btn btn-ghost" id="btnVoltar" type="button">Voltar</button>` : ""}
      <button class="btn btn-primary" id="btnAvancar" type="button"></button>
      ${passo.id === "inicio" ? `<button class="btn btn-ghost btn-block" id="btnPularTudo" type="button">Pular tudo e ir pro app</button>` : ""}
    </div>
  `;

  const avancar = scroll.querySelector("#btnAvancar");

  // O rótulo é recalculado (e não fixo no HTML) porque preencher um campo desta
  // etapa muda a resposta: "Pular esta etapa" é uma promessa que só vale enquanto
  // ela estiver de fato vazia.
  const atualizarRodape = () => {
    if (passo.id === "fim") { avancar.textContent = "Ir pro app"; return; }
    if (passo.id === "inicio") { avancar.textContent = "Começar"; return; }
    avancar.textContent = passo.feito(ctx) ? "Continuar" : "Pular esta etapa";
  };
  atualizarRodape();

  if (passo.montar) passo.montar(scroll, ctx, { atualizarRodape });

  avancar.addEventListener("click", () => {
    if (passo.id === "fim") return concluir();
    navigate("onboarding", { passo: PASSOS[indice + 1].id });
  });

  const voltar = scroll.querySelector("#btnVoltar");
  if (voltar) voltar.addEventListener("click", () => navigate("onboarding", { passo: PASSOS[indice - 1].id }));

  const pularTudo = scroll.querySelector("#btnPularTudo");
  if (pularTudo) pularTudo.addEventListener("click", concluir);
}
