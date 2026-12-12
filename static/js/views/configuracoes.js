import { get, put, post, del, postForm } from "../api.js";
import { aplicarModoTema } from "../tema-modo.js";
import { icon } from "../icons.js";
import { escapeHtml, fmtPct } from "../format.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { ensureMonthsLoaded } from "../months.js";
import { state } from "../state.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import {
  suportaNotificacaoSistema, motivoSemSuporte, permissaoSistema,
  pedirPermissaoSistema, sincronizarNotificacoesSistema, ponteNativa, mostrarAgora,
} from "../notificacoes-sistema.js";
import { estadoBiometria } from "../biometria.js";
import { setPinLigado } from "../pin.js";
import { verificarAtualizacao, instalar, podeInstalar } from "../atualizacao.js";

// A tela segue o formato de lista agrupada dos Ajustes do iOS: seção com título
// discreto, linhas dentro de um único bloco de vidro, e a explicação como rodapé
// do bloco. As classes (.ajuste-*) estão na seção 18 de glass-components.css.
//
// Um detalhe de comportamento veio junto do formato: não existe botão "Salvar"
// em nenhuma seção. Nos Ajustes do iOS um campo vale assim que se sai dele, e
// era assim que o token da brapi já funcionava aqui — os campos do Telegram
// agora fazem o mesmo, cada um salvando o seu, em vez de dependerem de um botão
// que só valia pros dois juntos.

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

// Duas linhas clicáveis, e a diferença entre elas é a mesma que o iOS faz:
// AÇÃO acontece ali mesmo (rótulo no acento, sem seta — a seta prometeria uma
// tela que não vem); NAVEGAÇÃO leva a outro lugar (rótulo branco + seta).
// Distingui-las também é o que salva o vermelho de "Sair da conta": com toda
// linha clicável pintada de acento, o destrutivo virava mais um salmão no meio
// de vários — o acento deste app é laranja, e não o azul do iOS.
function linhaAcao({ id, rotulo, tint, nomeIcone, href }) {
  const tag = href ? "a" : "button";
  const attrs = href ? `href="${href}"` : `type="button"`;
  return `<${tag} class="ajuste-linha ajuste-acao" id="${id}" ${attrs} style="--tint:${tint}">
    <span class="ajuste-icone">${icon(nomeIcone, ICONE)}</span>
    <span class="ajuste-rotulo">${rotulo}</span>
  </${tag}>`;
}

// Linha com interruptor. O <input type="checkbox"> já nasce switch nos DOIS
// temas (glass-components.css e oneui-components.css estilizam a tag crua), então
// não há classe nova pra manter em dois arquivos — a linha é um <label>, e por
// isso o toque em qualquer ponto dela alterna.
function linhaSwitch({ id, rotulo, sub, tint, nomeIcone, ligado }) {
  return `<label class="ajuste-linha" style="--tint:${tint}">
    <span class="ajuste-icone">${icon(nomeIcone, ICONE)}</span>
    <span class="ajuste-texto">
      <span class="ajuste-rotulo">${rotulo}</span>
      <span class="ajuste-sub" id="${id}-sub">${sub}</span>
    </span>
    <input type="checkbox" id="${id}"${ligado ? " checked" : ""}>
  </label>`;
}

function linhaNavegacao({ id, rotulo, tint, nomeIcone, valor }) {
  return `<button class="ajuste-linha" id="${id}" type="button" style="--tint:${tint}">
    <span class="ajuste-icone">${icon(nomeIcone, ICONE)}</span>
    <span class="ajuste-rotulo">${rotulo}</span>
    ${valor ? `<span class="ajuste-valor">${escapeHtml(valor)}</span>` : ""}
    ${linhaSeta()}
  </button>`;
}

// O aviso mais importante do app, por isso no TOPO e não no meio da lista: não há
// nuvem, e as cópias automáticas das 3h ficam dentro do próprio celular — somem
// junto com ele. Só o arquivo baixado e guardado fora salva o histórico.
// `setup`: a versão do Primeiro uso — o banco ainda está vazio, então ensina o
// hábito em vez de oferecer um backup de nada, e fica no âmbar (não é atraso ainda).
export function avisoBackupHtml(ultimo, { setup = false } = {}) {
  const dias = ultimo ? Math.round((new Date() - new Date(ultimo + "T12:00")) / 864e5) : null;
  const quando = dias == null ? "Você ainda não fez nenhum backup."
    : dias <= 0 ? "Último backup: hoje."
    : `Último backup: há ${dias} dia${dias > 1 ? "s" : ""}.`;
  return `
    <section class="aviso-backup${!setup && (dias == null || dias > 30) ? " urgente" : ""}" role="alert">
      <div class="aviso-backup-titulo">${icon("alert-triangle", { size: 26, color: "currentColor", strokeWidth: 2.2 })}
        <span>Seus dados existem só neste aparelho</span></div>
      <p>Não há nuvem nem conta online. Se o celular for <b>perdido, roubado, trocado, formatado</b> ou se o app for <b>desinstalado</b>, todo o histórico some e não tem como recuperar.</p>
      <p>Baixe um backup com frequência e guarde <b>fora do celular</b>: Google Drive, e-mail pra você mesmo ou computador.</p>
      ${setup ? `<p class="aviso-backup-quando">Depois de lançar suas coisas, baixe o primeiro backup em <b>Configurações</b>, no topo da tela. Repita uma vez por mês.</p>` : `
      <p class="aviso-backup-quando" id="aviso-backup-quando">${quando}</p>
      <a class="btn btn-primary btn-block" id="btnBackupAviso" href="/api/backup">${icon("download", { size: 16, color: "currentColor" })} Baixar backup agora</a>`}
    </section>`;
}

function bindAvisoBackup(raiz) {
  const marcar = () => {
    raiz.querySelector("#aviso-backup-quando").textContent = "Último backup: hoje.";
    raiz.querySelector(".aviso-backup").classList.remove("urgente");
  };
  raiz.querySelector("#btnBackupAviso").addEventListener("click", marcar);
  raiz.querySelector("#btnBackup")?.addEventListener("click", marcar);
}

function secaoAtualizacoesHtml(auto) {
  return `
    <section class="ajustes-secao">
      <div class="ajustes-titulo">Atualizações</div>
      <div class="ajustes-grupo">
        <div class="ajuste-linha" style="--tint:var(--color-neutral-500)">
          <span class="ajuste-icone">${icon("hash", ICONE)}</span>
          <span class="ajuste-rotulo">Versão instalada</span>
          <span class="ajuste-valor" id="ota-atual">…</span>
        </div>
        ${linhaSwitch({
          id: "ota-auto", rotulo: "Procurar ao abrir o app", tint: "var(--color-accent-2)", nomeIcone: "repeat",
          ligado: auto !== "0", sub: "Consulta o GitHub. Não envia nenhum dado seu.",
        })}
        ${linhaAcao({ id: "btnOta", rotulo: "Procurar atualização agora", tint: "var(--color-accent-3)", nomeIcone: "download" })}
      </div>
      <div id="ota-resultado"></div>
      <p class="ajustes-nota">Atualizar mantém todos os seus dados. Na primeira vez, o Android pede pra permitir instalar apps "desta fonte": é o próprio app se atualizando.</p>
    </section>`;
}

function bindSecaoAtualizacoes(raiz) {
  const res = raiz.querySelector("#ota-resultado");
  const mostrar = (info) => {
    raiz.querySelector("#ota-atual").textContent = info.atual;
    if (!info.ok) { res.innerHTML = `<p class="ajustes-nota">${escapeHtml(info.error)}</p>`; return; }
    if (!info.disponivel) { res.innerHTML = `<p class="ajustes-nota">Você está na versão mais recente.</p>`; return; }
    res.innerHTML = `
      <div class="ota-card">
        <b>Versão ${escapeHtml(info.ultima)} disponível</b>${info.publicada ? ` <small>(${escapeHtml(info.publicada)})</small>` : ""}
        ${info.notas ? `<pre class="ota-notas">${escapeHtml(info.notas)}</pre>` : ""}
        <button class="btn btn-primary btn-block" id="btnOtaInstalar" type="button">${podeInstalar() ? "Atualizar agora" : "Abrir no GitHub"}</button>
      </div>`;
    res.querySelector("#btnOtaInstalar").addEventListener("click", () => instalar(info));
  };
  // Com o interruptor desligado, abrir esta tela também não fala com o GitHub.
  const auto = raiz.querySelector("#ota-auto").checked;
  get(auto ? "/api/atualizacao" : "/api/atualizacao?local=1")
    .then((i) => (i.local ? (raiz.querySelector("#ota-atual").textContent = i.atual) : mostrar(i))).catch(() => {});
  raiz.querySelector("#btnOta").addEventListener("click", async () => {
    res.innerHTML = `<p class="ajustes-nota">Procurando…</p>`;
    try { mostrar(await verificarAtualizacao(true)); } catch (err) { toast(err.message, true); }
  });
  raiz.querySelector("#ota-auto").addEventListener("change", async (e) => {
    try { await put("/api/config/atualizacao_auto", { valor: e.target.checked ? "1" : "0" }); }
    catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
  });
}

export async function renderConfiguracoes() {
  const root = document.getElementById("view-configuracoes");
  root.innerHTML = `
    <div class="scr-header"><div><div class="scr-kicker">MUQUIRANA</div><h3>Configurações</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll"><div class="loading-hint">Carregando…</div></div>
  `;
  bindAcoesHeader(root);
  const scroll = root.querySelector(".scr-scroll");
  await ensureMonthsLoaded();
  const ano = state.year || new Date().getFullYear();
  // /api/months é relido aqui (e não via state.months) porque a busca automática do boot
  // pode ter mexido no CDI/IPCA depois que o state foi montado.
  const [brapi, botToken, chatId, orKey, orModel, usuario, ultimaBusca, todosMeses, tema, canais, biometria, pin, movimento, ultimoBackup, autoUpdate] = await Promise.all([
    get("/api/config/brapi_token"),
    get("/api/config/telegram_bot_token"),
    get("/api/config/telegram_chat_id"),
    get("/api/config/openrouter_api_key"),
    get("/api/config/openrouter_model"),
    get("/api/config/auth_usuario"),
    get("/api/config/taxas_ultima_busca"),
    get("/api/months"),
    get("/api/tema"),
    get("/api/notificacoes/canais"),
    get("/api/config/biometria_ligada"),
    get("/api/pin"),
    get("/api/config/movimento_extra"),
    get("/api/config/ultimo_backup"),
    get("/api/config/atualizacao_auto"),
  ]);
  let mesesDoAno = todosMeses.filter((m) => m.ano === ano).sort((a, b) => a.ordem - b.ordem);

  scroll.innerHTML = `
    ${avisoBackupHtml(ultimoBackup.valor)}

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Aparência</div>
      <div class="ajustes-grupo">
        <button class="ajuste-linha" id="btnTemaUi" type="button" style="--tint:${temaUiAtual(tema).cor_efetiva}">
          <span class="ajuste-icone">${icon("sliders", ICONE)}</span>
          <span class="ajuste-rotulo">Tema</span>
          <span class="ajuste-valor">${escapeHtml(temaUiAtual(tema).nome)}</span>
          ${linhaSeta()}
        </button>
        ${tema.ui === "aurora" ? `<div class="ajuste-linha">
          <span class="ajuste-icone">${icon("eye", ICONE)}</span>
          <span class="ajuste-rotulo">Modo</span>
          <span class="ln-tipo modo-tema" role="group" aria-label="Claro ou escuro" style="--n:3">
            ${[["escuro", "Escuro"], ["claro", "Claro"], ["sistema", "Automático"]].map(([v, r]) =>
              `<button type="button" data-modo="${v}" aria-pressed="${(document.documentElement.dataset.temaEscolhido || "escuro") === v}">${r}</button>`).join("")}
          </span>
        </div>` : ""}
        <button class="ajuste-linha" id="btnCorDestaque" type="button" style="--tint:${corAtual(tema)}${tema.ui === "aurora" ? ";display:none" : ""}">
          <span class="ajuste-icone">${icon("droplet", ICONE)}</span>
          <span class="ajuste-rotulo">Cor de destaque</span>
          <span class="ajuste-valor" id="corNome">${escapeHtml(nomeDaCor(tema))}</span>
          <span class="amostra-cor" id="corAmostra" style="background:${corAtual(tema)}"></span>
          ${linhaSeta()}
        </button>
        ${linhaSwitch({
          id: "mv-extra", rotulo: "Movimento extra", tint: "var(--color-accent-3)", nomeIcone: "zap",
          ligado: movimento.valor !== "0",
          sub: "Números que contam, onda ao toque, telas que deslizam na direção da aba.",
        })}
      </div>
      <p class="ajustes-nota">A cor vale no app inteiro e em qualquer aparelho — botões, gráficos e o fundo —, e é lembrada SEPARADAMENTE por tema: cada um nasce do próprio acento. O verde de entrada e o vermelho de perigo não mudam em tema nenhum: eles querem dizer alguma coisa.</p>
    </section>

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Cotações</div>
      <div class="ajustes-grupo">
        ${linhaCampo({
          id: "f-brapi", rotulo: "brapi.dev", tint: "var(--color-accent-2)",
          nomeIcone: "trending-up", valor: brapi.valor, placeholder: "Sem token", senha: true,
        })}
      </div>
      <p class="ajustes-nota">Token usado pra buscar o preço dos ativos de renda variável. Salva sozinho ao sair do campo.</p>
    </section>

    ${secaoIndicesHtml(ano, ultimaBusca.valor)}

    ${secaoNotificacoesHtml(canais)}

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Telegram</div>
      <div class="ajustes-grupo">
        ${linhaCampo({
          id: "f-bot", rotulo: "Bot token", tint: "#8a5cff",
          nomeIcone: "key", valor: botToken.valor, placeholder: "Sem token", senha: true,
        })}
        ${linhaCampo({
          id: "f-chat", rotulo: "Chat ID", tint: "var(--color-accent-2)",
          nomeIcone: "bell", valor: chatId.valor, placeholder: "Sem ID",
        })}
        ${linhaAcao({ id: "btnTestarTelegram", rotulo: "Enviar alerta de teste", tint: "var(--color-accent-3)", nomeIcone: "mail" })}
      </div>
      <p class="ajustes-nota">Os alertas de vencimento chegam por aqui. Cada campo salva sozinho ao sair dele. <b>Ao configurar, descrição, valor e data das contas passam pelos servidores do Telegram, fora do Brasil.</b></p>
    </section>

    ${secaoAssistenteHtml({ chave: orKey.valor, modelo: orModel.valor })}

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Backup</div>
      <div class="ajustes-grupo">
        ${linhaAcao({ id: "btnBackup", rotulo: "Baixar backup agora", tint: "var(--color-accent-3)", nomeIcone: "download", href: "/api/backup" })}
        ${linhaAcao({ id: "btnRestaurar", rotulo: "Restaurar de um arquivo", tint: "var(--color-accent)", nomeIcone: "upload" })}
      </div>
      <p class="ajustes-nota">Baixa uma cópia do banco inteiro — todo o histórico, num arquivo só. É o único backup que existe: guarde fora deste aparelho. Restaurar substitui todos os dados pelos do arquivo (usuário e senha desta instalação são preservados).</p>
    </section>

    ${secaoEmpresaHtml()}

    ${secaoDemoHtml(demoLigado())}

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Diagnóstico</div>
      <div class="ajustes-grupo">
        ${linhaAcao({
          id: "btnDiagnostico", rotulo: "Baixar diagnóstico", tint: "var(--color-neutral-500)",
          nomeIcone: "file-text", href: "/api/diagnostico",
        })}
      </div>
      <p class="ajustes-nota">${NOTA_DIAGNOSTICO}</p>
    </section>

    ${secaoAtualizacoesHtml(autoUpdate.valor)}

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Privacidade</div>
      <div class="ajustes-grupo">
        ${linhaAcao({ id: "btnPrivacidade", rotulo: "Política de privacidade (LGPD)", tint: "var(--color-neutral-500)", nomeIcone: "shield", href: "/privacidade" })}
      </div>
      <p class="ajustes-nota">Tudo fica neste aparelho; ninguém mais tem acesso, nem quem fez o app. Só saem dados quando você liga uma integração (Telegram, assistente, cotações), e a política diz exatamente o quê e pra onde.</p>
    </section>

    <section class="ajustes-secao">
      <div class="ajustes-titulo">Conta</div>
      <div class="ajustes-grupo">
        <div class="ajuste-linha" style="--tint:var(--color-neutral-500)">
          <span class="ajuste-icone">${icon("user", ICONE)}</span>
          <span class="ajuste-rotulo">Usuário</span>
          <span class="ajuste-valor">${escapeHtml(usuario.valor || "—")}</span>
        </div>
        ${linhaNavegacao({ id: "btnAlterarSenha", rotulo: "Alterar senha", tint: "var(--color-accent)", nomeIcone: "lock" })}
        ${linhasTrancaHtml({ biometria: biometria.valor === "1", pin: pin.ligado })}
      </div>
      <p class="ajustes-nota">${NOTA_TRANCA}</p>
    </section>

    <section class="ajustes-secao">
      <div class="ajustes-grupo">
        <button class="ajuste-linha ajuste-perigo" id="btnSair" type="button">Sair da conta</button>
      </div>
      <p class="ajustes-rodape">Muquirana<br>${ano}</p>
    </section>
  `;

  bindTranca(scroll);
  bindAvisoBackup(scroll);
  bindSecaoAtualizacoes(scroll);
  bindDiagnostico(scroll);
  bindSecaoDemo(scroll);
  bindSecaoEmpresa(scroll);
  salvaAoSair(scroll, "#f-brapi", "/api/config/brapi_token", "Token salvo");
  salvaAoSair(scroll, "#f-bot", "/api/config/telegram_bot_token", "Bot token salvo");
  salvaAoSair(scroll, "#f-chat", "/api/config/telegram_chat_id", "Chat ID salvo");
  bindSecaoAssistente(scroll);
  bindSecaoNotificacoes(scroll);

  scroll.querySelector("#btnTestarTelegram").addEventListener("click", async () => {
    toast("Enviando…");
    try { await post("/api/notificacoes/telegram/testar"); toast("Alerta enviado — confira o Telegram"); }
    catch (err) { toast(err.message, true); }
  });
  scroll.querySelector("#btnIndices").addEventListener("click", (e) => openIndices({
    meses: mesesDoAno,
    ano,
    origem: e.currentTarget,
    // A folha atualizou as taxas, e duas coisas aqui fora ficaram velhas: o
    // carimbo (que é justamente o que se lê pra saber se estão em dia) e a lista
    // capturada no render — sem reatribuí-la, fechar e reabrir a folha mostraria
    // de novo os valores de antes da busca.
    aoAtualizar: (carimbo, novosMeses) => {
      mesesDoAno = novosMeses;
      scroll.querySelector("#nota-indices").innerHTML = notaIndicesHtml(carimbo);
    },
  }));
  scroll.querySelector("#btnTemaUi").addEventListener("click", (e) => openTemaUi(tema, e.currentTarget));
  // Claro/escuro vale na hora (só variáveis de CSS mudam) e fica gravado na conta.
  scroll.querySelectorAll("[data-modo]").forEach((b) => b.addEventListener("click", async () => {
    const antes = document.documentElement.dataset.temaEscolhido || "escuro";
    const modo = b.dataset.modo;
    const marcar = (v) => scroll.querySelectorAll("[data-modo]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.modo === v)));
    aplicarModoTema(modo); marcar(modo);
    try { await put("/api/config/tema_modo", { valor: modo }); }
    catch (err) { aplicarModoTema(antes); marcar(antes); toast(err.message, true); }
  }));
  // Vale na hora, sem recarregar: tudo em css/motion.css e js/motion.js lê o
  // atributo do <body> no instante do evento (ausente = ligado, ver app.py).
  scroll.querySelector("#mv-extra").addEventListener("change", async (e) => {
    const on = e.target.checked;
    try {
      await put("/api/config/movimento_extra", { valor: on ? "1" : "0" });
      if (on) delete document.body.dataset.movimento; else document.body.dataset.movimento = "0";
    } catch (err) { e.target.checked = !on; toast(err.message, true); }
  });
  scroll.querySelector("#btnCorDestaque").addEventListener("click", (e) => openCorDestaque(tema, e.currentTarget, () => {
    // A folha já pintou o app e já atualizou `tema`; aqui só a linha de trás fica em
    // dia, senão continuaria mostrando o nome e a bolinha da cor anterior.
    scroll.querySelector("#corNome").textContent = nomeDaCor(tema);
    scroll.querySelector("#corAmostra").style.background = corAtual(tema);
    scroll.querySelector("#btnCorDestaque").style.setProperty("--tint", corAtual(tema));
  }));
  scroll.querySelector("#btnRestaurar").addEventListener("click", (e) => openRestaurar(e.currentTarget));
  scroll.querySelector("#btnAlterarSenha").addEventListener("click", openAlterarSenha);
  scroll.querySelector("#btnSair").addEventListener("click", async () => {
    if (!(await confirmDialog("Sair da conta?"))) return;
    await fetch("/logout", { method: "POST" });
    location.href = "/login";
  });
}

// ---------------------------------------------------------------------------
// Cor de destaque — Configurações → Aparência
// ---------------------------------------------------------------------------
// A conta que transforma UMA cor na escala inteira (100–900) vive no servidor
// (escala_accent em app.py) e NÃO é refeita aqui: as duas contas divergiriam com o
// tempo, e o resultado seria a tela mostrando um tom e o próximo carregamento
// outro. A folha só aplica o que o servidor devolve — os presets já vêm com a
// escala pronta em /api/tema, então tocar numa bolinha pinta na hora, sem ida ao
// servidor; só a cor personalizada precisa de um PUT.

// ---------------------------------------------------------------------------
// Tema (a "pele") — Configurações → Aparência
// ---------------------------------------------------------------------------
// Duas peles: Vidro (o material translúcido do iOS) e One UI (a linguagem da
// Samsung). Cada uma é um par de CSS que o SERVIDOR escolhe no <head> — ver
// TEMAS_UI e index() em app.py. Por isso trocar recarrega a página: as folhas são
// <link> renderizados, e trocá-las em tempo de execução exigiria injetar e remover
// CSS com a tela montada, convivendo com quadros pintados meio a meio.
//
// A cor de destaque é lembrada por tema (ver _chave_cor em app.py), então voltar
// pro outro tema devolve a cor que estava nele — trocar pra experimentar não custa
// a escolha anterior.

export function temaUiAtual(tema) {
  return tema.uis.find((u) => u.id === tema.ui) || tema.uis[0];
}

// Miniatura de cada opção. Vale mais que um ícone aqui porque a escolha É visual:
// o retângulo mostra fundo, superfície e formato (bolinha redonda no vidro,
// quadrado arredondado no One UI) além do acento que a pele tem gravado.
function previaTema(u) {
  const vidro = u.id === "glass";
  return `<span style="flex:none;position:relative;width:44px;height:44px;border-radius:13px;overflow:hidden;
      background:${vidro ? "linear-gradient(150deg,#3a2340,#12203a)" : "#000"};
      box-shadow:inset 0 0 0 1px rgba(255,255,255,${vidro ? "0.22" : "0.12"})">
    <span style="position:absolute;left:6px;right:6px;top:8px;height:13px;border-radius:${vidro ? "7px" : "5px"};
      background:${vidro ? "rgba(255,255,255,0.24)" : "#26262b"}"></span>
    <span style="position:absolute;left:6px;bottom:7px;width:14px;height:14px;border-radius:${vidro ? "50%" : "4px"};
      background:${u.cor_efetiva}"></span>
  </span>`;
}

export function openTemaUi(tema, origem) {
  const linha = (u) => `
    <button class="ajuste-linha" type="button" data-tema="${u.id}">
      ${previaTema(u)}
      <span class="ajuste-texto">
        <span class="ajuste-rotulo">${escapeHtml(u.nome)}</span>
        <span class="ajuste-sub">${escapeHtml(u.descricao)}</span>
      </span>
      ${u.id === tema.ui ? `<span class="ajuste-seta" style="opacity:1">${icon("check", { size: 18, color: "var(--color-accent)" })}</span>` : ""}
    </button>`;

  openModal({
    title: "Tema",
    origem,
    bodyHtml: `
      <div class="ajustes-grupo">${tema.uis.map(linha).join("")}</div>
      <p class="ajustes-nota" style="margin-top:10px">
        Trocar recarrega a tela uma vez. Os dados, a senha e todo o resto continuam iguais — muda só a aparência.
      </p>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button>`,
    onMount: (el, fechar) => {
      el.querySelectorAll("[data-tema]").forEach((b) => b.addEventListener("click", async () => {
        if (b.dataset.tema === tema.ui) return fechar();
        // Sem toast: o recarregamento levaria a mensagem embora antes de ela ser
        // lida. O feedback é a tela inteira mudando, que é difícil de não notar.
        b.disabled = true;
        try {
          await put("/api/tema/ui", { tema: b.dataset.tema });
          location.reload();
        } catch (err) { b.disabled = false; toast(err.message, true); }
      }));
    },
  });
}

export function corAtual(tema) {
  return tema.cor || tema.padrao;
}

export function nomeDaCor(tema) {
  const p = tema.presets.find((x) => x.cor.toLowerCase() === corAtual(tema).toLowerCase());
  return p ? p.nome : corAtual(tema).toUpperCase();
}

// Pinta o app inteiro trocando as custom properties no <html>. É o mesmo conjunto
// de variáveis que o servidor injeta no index.html a cada carregamento — aqui é só
// pra não precisar recarregar a página no meio da escolha.
//
// Voltar ao padrão REMOVE as propriedades em vez de escrever as calculadas. Não é
// preciosismo: sem escolha o servidor não injeta nada e valem os valores dos
// arquivos CSS, então escrever aqui a versão calculada deixava a tela num tom e o
// próximo F5 em outro — o negativo saía #ffa597 agora e #ff8f7d depois de
// recarregar. Remover é o único jeito de a tela mostrar exatamente o que ela vai
// mostrar na próxima abertura.
function aplicarVars(vars, ehPadrao = false) {
  for (const [nome, valor] of Object.entries(vars)) {
    if (ehPadrao) document.documentElement.style.removeProperty(nome);
    else document.documentElement.style.setProperty(nome, valor);
  }
}

export function openCorDestaque(tema, origem, aoEscolher) {
  const original = { cor: tema.cor, vars: tema.vars };
  let escolhida = corAtual(tema);
  let varsEscolhidas = tema.vars;
  // Arrastar o seletor personalizado grava no servidor a cada passo (é assim que a
  // prévia sai da conta única, no Python). Se a folha for cancelada depois disso, o
  // servidor precisa voltar atrás — a tela sozinha não basta.
  let gravouNoServidor = false;

  // A bolinha mostra o tom DERIVADO (vars["--color-accent"]), não o hex do preset:
  // tons no limite da faixa legível são clareados pelo servidor, e pintar a bolinha
  // com o valor cru fazia ela prometer um verde um pouco mais escuro do que o que
  // ia aparecer no app.
  const bolinhas = (sel) => tema.presets.map((p) => `
    <button type="button" class="cor-opcao${p.cor.toLowerCase() === sel.toLowerCase() ? " on" : ""}"
            data-cor="${p.cor}" title="${escapeHtml(p.nome)}" aria-label="${escapeHtml(p.nome)}">
      <span style="background:${p.vars["--color-accent"]}"></span>
    </button>`).join("");

  const { close } = openModal({
    title: "Cor de destaque",
    origem,
    bodyHtml: `
      <div class="cores-grade" id="coresGrade">${bolinhas(escolhida)}</div>
      <div class="ajustes-grupo" style="margin-top:14px">
        <label class="ajuste-linha" style="cursor:pointer">
          <span class="ajuste-icone" style="--tint:var(--color-accent)">${icon("droplet", ICONE)}</span>
          <span class="ajuste-rotulo">Personalizada</span>
          <input type="color" id="f-cor" value="${escolhida}" class="ajuste-cor">
        </label>
      </div>
      <p class="ajustes-nota" style="margin-top:10px">
        Tons muito escuros ou apagados são clareados o suficiente pra continuarem legíveis sobre o fundo escuro.
      </p>
    `,
    actionsHtml: `
      <button class="btn btn-secondary" id="btn-padrao">Padrão</button>
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-ok">Usar esta cor</button>`,
    onMount: (el, fechar) => {
      const marcar = () => el.querySelectorAll("[data-cor]").forEach((b) =>
        b.classList.toggle("on", b.dataset.cor.toLowerCase() === escolhida.toLowerCase()));

      el.querySelectorAll("[data-cor]").forEach((b) => b.addEventListener("click", () => {
        escolhida = b.dataset.cor;
        varsEscolhidas = tema.presets.find((p) => p.cor === escolhida).vars;
        aplicarVars(varsEscolhidas);          // prévia imediata, sem servidor
        el.querySelector("#f-cor").value = escolhida;
        marcar();
      }));

      // `input` (e não `change`) pra a prévia acompanhar o dedo no seletor. Cada
      // passo é um PUT, mas só grava — a folha ainda pode ser cancelada, e aí o
      // valor original volta a ser gravado no fechamento.
      let pendente = null;
      el.querySelector("#f-cor").addEventListener("input", (ev) => {
        escolhida = ev.target.value;
        marcar();
        clearTimeout(pendente);
        pendente = setTimeout(async () => {
          try {
            const r = await put("/api/tema", { cor: escolhida });
            gravouNoServidor = true;
            varsEscolhidas = r.vars;
            aplicarVars(r.vars);
          } catch (err) { toast(err.message, true); }
        }, 120);
      });

      // `tema` é a fonte de verdade que sobrevive ao fechamento da folha — atualizar
      // as DUAS chaves é obrigatório. Só `cor` deixava `tema.vars` congelado no que
      // veio no carregamento da página, e a próxima abertura da folha tratava a cor
      // velha como "original": fechar sem mexer repintava o app de volta pra ela.
      const aplicado = (r) => {
        tema.cor = r.cor;
        tema.vars = r.vars;
        aplicarVars(r.vars, !r.cor);
      };

      el.querySelector("#btn-padrao").addEventListener("click", async () => {
        try {
          const r = await put("/api/tema", { cor: "" });   // "" = volta ao padrão
          aplicado(r);
          fechar(); toast("Cor padrão restaurada"); aoEscolher(r.cor);
        } catch (err) { toast(err.message, true); }
      });

      el.querySelector("#btn-ok").addEventListener("click", async () => {
        try {
          const r = await put("/api/tema", { cor: escolhida });
          aplicado(r);
          fechar(); toast("Cor aplicada"); aoEscolher(r.cor);
        } catch (err) { toast(err.message, true); }
      });

      // Sair sem confirmar (Cancelar, ✕, Escape, clique no fundo) desfaz a prévia.
      // Repintar é SEMPRE necessário — as variáveis já estão no <html> desde o
      // primeiro toque numa bolinha. Regravar no servidor, só se o seletor
      // personalizado chegou a gravar; um preset nunca grava até o "Usar esta cor".
      let confirmado = false;
      const desfazer = async () => {
        if (confirmado) return;
        aplicarVars(original.vars, !original.cor);
        if (!gravouNoServidor) return;
        try { await put("/api/tema", { cor: original.cor || "" }); } catch { /* silencioso */ }
      };
      el.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", desfazer));
      el.addEventListener("click", (ev) => { if (ev.target === el) desfazer(); });
      document.addEventListener("keydown", function esc(ev) {
        if (ev.key !== "Escape") return;
        document.removeEventListener("keydown", esc);
        desfazer();
      });
      // Marcadas como confirmadas pra que o desfazer do fechamento não as atropele.
      el.querySelector("#btn-ok").addEventListener("click", () => { confirmado = true; }, true);
      el.querySelector("#btn-padrao").addEventListener("click", () => { confirmado = true; }, true);
    },
  });
  return close;
}

// Sem botão "Salvar": o campo vale ao perder o foco, como nos Ajustes do iOS.
//
// `aoSalvar` é opcional e só a tela de primeiro uso o usa: lá, preencher o campo
// é o que troca o rótulo do botão de avançar de "Pular esta etapa" pra
// "Continuar", e sem um aviso daqui ele continuaria oferecendo pular uma etapa
// que acabou de ser cumprida.
function salvaAoSair(scroll, seletor, rota, msg, aoSalvar) {
  scroll.querySelector(seletor).addEventListener("change", async (e) => {
    try {
      await put(rota, { valor: e.target.value });
      toast(msg);
      if (aoSalvar) aoSalvar();
    } catch (err) { toast(err.message, true); }
  });
}

// Contraparte de "Baixar backup agora". O endpoint (/api/restore) já existia e já
// faz o trabalho pesado — valida que o arquivo é mesmo um banco deste app, guarda
// uma cópia do banco atual em .bak-pre-restore-<data> antes de sobrescrever e
// preserva usuário/senha/chave de sessão desta instalação. Só faltava a porta na
// tela: sem ela o backup era um beco sem saída (dava pra baixar, não pra voltar).
//
// A senha é pedida aqui e não é firula: restaurar apaga o histórico financeiro
// inteiro e é irreversível pela tela (a cópia .bak fica no servidor, fora do app).
function openRestaurar(origem, { empresa = false } = {}) {
  openModal({
    title: empresa ? "Restaurar backup da empresa" : "Restaurar backup",
    origem,
    bodyHtml: `
      <p class="text-muted" style="font-size:12.5px;margin:0 0 12px">
        ${empresa ? "Todos os dados da empresa (PJ) serão substituídos pelos do arquivo. As contas pessoais não mudam."
          : "Todos os dados financeiros deste app serão substituídos pelos do arquivo."}
        Seu usuário e senha continuam os mesmos. Uma cópia do banco atual é guardada
        no servidor antes de sobrescrever.
      </p>
      <div class="ajustes-grupo">
        <label class="ajuste-linha"><span class="ajuste-rotulo">Arquivo</span>
          <input class="ajuste-campo" id="f-arquivo" type="file" accept=".db,application/octet-stream" style="text-align:right"></label>
        <label class="ajuste-linha"><span class="ajuste-rotulo">Sua senha</span>
          <input class="ajuste-campo" id="f-senha" type="password" placeholder="Confirme com a senha" autocomplete="current-password"></label>
      </div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-danger" id="btn-go">Restaurar</button>`,
    onMount: (el, close) => {
      const btn = el.querySelector("#btn-go");
      btn.addEventListener("click", async () => {
        const arquivo = el.querySelector("#f-arquivo").files[0];
        const senha = el.querySelector("#f-senha").value;
        if (!arquivo) { toast("Escolha o arquivo .db do backup", true); return; }
        if (!senha) { toast("Informe sua senha", true); return; }
        if (!(await confirmDialog(`Substituir TODOS os dados ${empresa ? "da empresa " : ""}pelos de "${escapeHtml(arquivo.name)}"? Não dá pra desfazer daqui.`))) return;
        const fd = new FormData();
        fd.append("file", arquivo);
        fd.append("senha", senha);
        btn.disabled = true;
        btn.textContent = "Restaurando…";
        try {
          await postForm(empresa ? "/api/restore?banco=pj" : "/api/restore", fd);
          close();
          toast("Backup restaurado — recarregando");
          // Recarrega em vez de re-renderizar: o banco inteiro trocou por baixo, e
          // todo `state` em memória (meses, ano, listas já buscadas) virou do banco
          // antigo. Um F5 é o único jeito honesto de voltar coerente.
          setTimeout(() => location.reload(), 900);
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "Restaurar";
          toast(err.message, true);
        }
      });
    },
  });
}

function openAlterarSenha() {
  openModal({
    title: "Alterar senha",
    bodyHtml: `
      <div class="ajustes-grupo">
        <label class="ajuste-linha"><span class="ajuste-rotulo">Atual</span><input class="ajuste-campo" id="f-atual" type="password" placeholder="Senha atual"></label>
        <label class="ajuste-linha"><span class="ajuste-rotulo">Nova</span><input class="ajuste-campo" id="f-nova" type="password" placeholder="Mínimo 4 caracteres"></label>
        <label class="ajuste-linha"><span class="ajuste-rotulo">Confirmar</span><input class="ajuste-campo" id="f-conf" type="password" placeholder="Repita a nova senha"></label>
      </div>
    `,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Salvar</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const nova = el.querySelector("#f-nova").value;
        const conf = el.querySelector("#f-conf").value;
        if (nova !== conf) { toast("As senhas não coincidem", true); return; }
        if (nova.length < 4) { toast("Senha muito curta (mínimo 4)", true); return; }
        try {
          await put("/api/auth/senha", { senha_atual: el.querySelector("#f-atual").value, senha_nova: nova });
          close(); toast("Senha alterada");
        } catch (err) { toast(err.message, true); }
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Assistente por IA (OpenRouter) — Configurações → Assistente
// ---------------------------------------------------------------------------
// `openrouter_api_key` e `openrouter_model` passaram um tempo sem tela nenhuma:
// existiam em `config`, o backend as lia (ver processar_mensagem_assistente em
// app.py), e a única forma de gravá-las era um PUT direto na API. Quem instalava
// o app não tinha como descobrir que o assistente existia.
//
// A seção é EXPORTADA porque a tela de primeiro uso (views/onboarding.js) mostra
// exatamente estes dois campos e este mesmo teste. Escrever a seção duas vezes
// garantiria que uma das duas ficasse pra trás na primeira mudança — é a mesma
// razão pela qual as folhas de tema e cor daqui são importadas de lá, e não
// copiadas.
//
// Vem logo depois do Telegram de propósito: o assistente responde POR LÁ, então
// uma chave sem bot configurado liga metade da coisa.
const NOTA_ASSISTENTE = `Com uma chave da OpenRouter dá pra perguntar em português — "quanto gastei esse mês?", "marca a internet como paga" — e o assistente responde e registra por você. Deixe o modelo em branco pra usar <b>openrouter/free</b>. Ele conversa pelo Telegram, então também precisa do bot configurado. <b>Suas perguntas e os dados financeiros usados na resposta são enviados à OpenRouter e ao provedor do modelo, fora do Brasil.</b>`;

// ---------------------------------------------------------------------------
// Notificações — por onde o aviso de vencimento chega
// ---------------------------------------------------------------------------
// Dois canais independentes (ver CANAIS_NOTIFICACAO em app.py): a notificação do
// próprio aparelho e a mensagem do Telegram. O sino do cabeçalho não entra aqui
// de propósito — ele não "chega", ele fica esperando dentro do app, e desligá-lo
// seria esconder uma tela.
//
// O interruptor de "Neste aparelho" grava uma preferência DA CONTA, não deste
// navegador: é ela que o APK também lê. Por isso ele nunca fica desabilitado,
// nem num navegador que não sabe notificar — quem não sabe é este navegador, e
// desabilitar o controle aqui tiraria do usuário a única porta pra ligar o canal
// no celular. O que muda é a legenda, que diz a verdade sobre ESTE aparelho.

const NOTA_NOTIFICACOES =
  "O aviso é o mesmo nos dois canais: contas e investimentos vencendo nos próximos dias. " +
  "Desligar um não afeta o outro, e o sino aqui de cima continua mostrando tudo de qualquer jeito.";

// A legenda de "Neste aparelho" é a única parte da tela que fala do navegador, e
// não da conta. Cada estado tem uma frase que diz o que falta fazer — "ligado mas
// silencioso" é o pior desfecho possível e é justamente o que acontece com a
// permissão em "default".
function subSistema(ligado) {
  if (!ligado) return "Aviso na barra do aparelho, sem depender do Telegram.";
  const nativo = !!ponteNativa();
  switch (permissaoSistema()) {
    case "granted": return nativo ? "Ligado — o aviso vem do Android." : "Ligado neste aparelho.";
    // Onde liberar é outro lugar em cada plataforma, e mandar pro lugar errado
    // gasta a paciência de quem já está tentando consertar.
    case "denied": return nativo
      ? "Bloqueado — libere as notificações deste app nos ajustes do Android."
      : "Bloqueado neste navegador — libere nas permissões do site.";
    case "unsupported":
      // Sobra pro navegador sem a API: pelo IP da rede o contexto é inseguro. O
      // caso "WebView sem Notification" não cai mais aqui — lá existe a ponte.
      return motivoSemSuporte() === "sem-api"
        ? "Este navegador não sabe notificar. No app instalado, o aviso vem do Android."
        : "Abrindo pelo IP da rede o navegador bloqueia o aviso. No app instalado ou por localhost, funciona.";
    default: return "Falta permitir neste navegador — toque no interruptor.";
  }
}

export function secaoNotificacoesHtml(canais) {
  return `
    <section class="ajustes-secao">
      <div class="ajustes-titulo">Notificações</div>
      <div class="ajustes-grupo">
        ${linhaSwitch({
          id: "notif-sistema", rotulo: "Neste aparelho", tint: "var(--color-accent)",
          nomeIcone: "bell", ligado: canais.sistema, sub: subSistema(canais.sistema),
        })}
        ${linhaSwitch({
          id: "notif-telegram", rotulo: "Telegram", tint: "#8a5cff",
          nomeIcone: "mail", ligado: canais.telegram,
          sub: "Mensagem no bot, mesmo com o app fechado.",
        })}
        ${linhaAcao({ id: "btnTestarNotif", rotulo: "Mostrar notificação de teste", tint: "var(--color-accent-3)", nomeIcone: "bell" })}
      </div>
      <p class="ajustes-nota">${NOTA_NOTIFICACOES}</p>
    </section>`;
}

export function bindSecaoNotificacoes(raiz) {
  const sistema = raiz.querySelector("#notif-sistema");
  const telegram = raiz.querySelector("#notif-telegram");
  const legenda = raiz.querySelector("#notif-sistema-sub");

  const gravar = async (canal, valor, controle) => {
    try {
      await put("/api/notificacoes/canais", { [canal]: valor });
    } catch (err) {
      controle.checked = !valor;     // o servidor recusou: a tela volta atrás
      toast(err.message, true);
      return false;
    }
    return true;
  };

  sistema.addEventListener("change", async () => {
    // Pede a permissão do navegador ANTES de gravar, e só ao LIGAR: é o único
    // momento em que existe um dedo do usuário na tela pedindo o recurso, que é
    // o que o navegador exige. A gravação acontece de qualquer forma, inclusive
    // se a permissão for negada — a chave vale pra conta, e o APK notifica por
    // conta própria mesmo quando este navegador não pode.
    if (sistema.checked && suportaNotificacaoSistema()) await pedirPermissaoSistema();
    if (!(await gravar("sistema", sistema.checked, sistema))) return;
    legenda.textContent = subSistema(sistema.checked);
    if (sistema.checked) sincronizarNotificacoesSistema();
  });

  telegram.addEventListener("change", () => gravar("telegram", telegram.checked, telegram));

  raiz.querySelector("#btnTestarNotif").addEventListener("click", async () => {
    if (!suportaNotificacaoSistema()) {
      return toast("Este navegador não sabe notificar. No app instalado, funciona.", true);
    }
    // No APK a permissão é do Android e já foi pedida na abertura; só o navegador
    // precisa ser perguntado aqui.
    if (!ponteNativa() && (await pedirPermissaoSistema()) !== "granted") {
      return toast("Permissão de notificação negada", true);
    }
    // Mostra o que está pendente DE VERDADE. Só quando não há nada é que o
    // servidor devolve um exemplo (`exemplo=1`, marcado como tal no título) —
    // senão o botão não responderia a única pergunta que ele existe pra
    // responder, que é "a notificação chega neste aparelho?".
    try {
      const dados = await get("/api/notificacoes/sistema/pendentes?exemplo=1");
      if (!dados.canal) return toast("Ligue o canal deste aparelho primeiro", true);
      const status = await mostrarAgora(dados.titulo, dados.corpo);
      if (status !== "avisado") return toast(status, true);
      toast(dados.exemplo ? "Exemplo enviado — nada vencendo de verdade agora" : "Notificação enviada");
    } catch (err) {
      toast(err.message, true);
    }
  });
}


// ---------------------------------------------------------------------------
// Tranca de abertura (Conta → "Pedir digital ao abrir")
// ---------------------------------------------------------------------------
// NÃO é um segundo login: não troca a senha por digital, não mexe na sessão e
// não vale fora do APK. É uma tranca por cima da tela, no Kotlin — ver
// Biometria.kt. O buraco que ela fecha é o que a sessão de 7 dias abre justamente
// por durar 7 dias: quem pega o celular destravado abre o app e lê tudo, sem
// nunca ver uma tela de senha.
//
// A chave (`biometria_ligada`) nasce AUSENTE = DESLIGADA, o contrário dos canais
// de notificação — e é por isso que aqui basta a /api/config genérica, enquanto
// lá foi preciso uma rota própria: com o default no falso, `null` já quer dizer a
// coisa certa e a tela não precisa reinventar regra nenhuma.
//
// Interruptor nunca desabilitado, pelo mesmo motivo do canal "Neste aparelho": a
// preferência é da CONTA e é o APK que a lê; quem pode ou não pode é ESTE
// aparelho, e quem diz isso é a legenda.

const NOTA_TRANCA =
  "A digital vale só no aplicativo Android instalado, e começa a valer na próxima vez que ele abrir. " +
  "O PIN vale em qualquer lugar — navegador, computador e app — e pertence a este banco de dados: " +
  "um backup restaurado traz o PIN dele. Nenhum dos dois substitui a senha, que continua sendo pedida " +
  "quando a sessão expira, a cada 7 dias, e é o que destrava um PIN esquecido.";

// ---------------------------------------------------------------------------
// Demonstração — mostrar o app sem abrir o extrato de verdade
// ---------------------------------------------------------------------------
// Liga um SEGUNDO banco, cheio de dados inventados (ver DB_DEMO_PATH e
// criar_db_demo.py). Não é restaurar um backup de mentira por cima do seu: o
// banco de verdade não é sequer aberto enquanto isto está ligado, e desligar é
// apagar um arquivo de marca — nada do que for mexido durante a apresentação
// chega perto do histórico.
//
// Por isso não pede senha, ao contrário de "Restaurar de um arquivo": ali a
// senha existe porque o histórico é destruído e não dá pra desfazer pela tela.
// Aqui não há nada a destruir, e uma senha no caminho só atrapalharia na única
// hora em que este botão é usado — com alguém do lado, esperando.
//
// O estado vem do <body data-demo> (carimbado pelo servidor em index()), o mesmo
// lugar de onde a etiqueta do cabeçalho o lê. Perguntar por /api/demo daria a
// mesma resposta, uma ida ao servidor depois.

const NOTA_DEMO =
  "Troca o app inteiro por dois anos de dados inventados, pra mostrar as telas sem abrir " +
  "as suas. Seus dados não são tocados: eles voltam inteiros quando você desligar, e o " +
  "que for mexido durante a demonstração é descartado. Ligar sempre gera dados novos, " +
  "com contas vencendo nos próximos dias. Enquanto estiver ligado, \"Baixar backup agora\" " +
  "continua baixando o banco de verdade, e restaurar fica bloqueado.";

function demoLigado() {
  return document.body.dataset.demo === "1";
}

function subDemo(ligado) {
  return ligado
    ? "Ligado — os números na tela são inventados."
    : "Dados falsos, pra mostrar o app pra alguém.";
}

function secaoDemoHtml(ligado) {
  return `<section class="ajustes-secao">
      <div class="ajustes-titulo">Demonstração</div>
      <div class="ajustes-grupo">
        ${linhaSwitch({
          id: "sw-demo", rotulo: "Modo demonstração", tint: "#8a5cff",
          nomeIcone: "monitor", ligado, sub: subDemo(ligado),
        })}
      </div>
      <p class="ajustes-nota">${NOTA_DEMO}</p>
    </section>`;
}

// Recarrega em vez de re-renderizar, pelo mesmo motivo do restore: o banco inteiro
// trocou por baixo e todo `state` em memória (meses, ano, listas já buscadas) é do
// banco anterior. E é o recarregamento que traz o <body data-demo> novo, que é de
// onde a etiqueta do cabeçalho sai.
function bindSecaoDemo(raiz) {
  const sw = raiz.querySelector("#sw-demo");
  sw.addEventListener("change", async () => {
    const ligando = sw.checked;
    const confirmado = await confirmDialog(ligando
      ? "Entrar no modo demonstração? O app passa a mostrar dados inventados. Os seus ficam guardados e voltam quando você desligar."
      : "Sair do modo demonstração e voltar aos seus dados? O que foi mexido na demonstração é descartado.");
    if (!confirmado) { sw.checked = !ligando; return; }
    sw.disabled = true;
    // Gerar os dois anos leva alguns segundos num celular, e um interruptor que
    // fica parado sem dizer nada durante esse tempo parece travado.
    toast(ligando ? "Preparando a demonstração…" : "Voltando aos seus dados…");
    try {
      if (ligando) await post("/api/demo"); else await del("/api/demo");
      location.reload();
    } catch (err) {
      sw.disabled = false;
      sw.checked = !ligando;
      raiz.querySelector("#sw-demo-sub").textContent = subDemo(!ligando);
      toast(err.message, true);
    }
  });
}

// ---------------------------------------------------------------------------
// Empresa (CNPJ) — um segundo banco com o app inteiro (ver DB_PJ_PATH em app.py)
// ---------------------------------------------------------------------------
// Ativar só faz a chave PF | PJ aparecer no topo de toda tela; é ela que troca.
// Desativar esconde a chave e volta pro PF, mas não apaga nada da empresa.
function secaoEmpresaHtml() {
  const ativo = document.body.dataset.cnpj === "1";
  return `<section class="ajustes-secao">
      <div class="ajustes-titulo">Empresa (CNPJ)</div>
      <div class="ajustes-grupo">
        ${linhaSwitch({
          id: "sw-cnpj", rotulo: "Tenho CNPJ", tint: "#4fd1c5", nomeIcone: "briefcase", ligado: ativo,
          sub: ativo ? "A chave PF | PJ está no topo de toda tela." : "Liga a chave PF | PJ no topo pra separar as contas da empresa.",
        })}
        ${ativo ? linhaAcao({ id: "btnBackupPj", rotulo: "Baixar backup da empresa", tint: "var(--color-accent-3)", nomeIcone: "download", href: "/api/backup?banco=pj" }) : ""}
        ${ativo ? linhaAcao({ id: "btnRestaurarPj", rotulo: "Restaurar backup da empresa", tint: "var(--color-accent-3)", nomeIcone: "upload" }) : ""}
      </div>
      <p class="ajustes-nota">Em PJ, o app mostra só as contas da empresa: faturamento, notas fiscais, cartão corporativo, assinaturas, DAS e a tela Empresa (dados do CNPJ, DASN-SIMEI e transferência pra PF). Os avisos automáticos (Telegram, notificação das 8h) olham só o PF.</p>
    </section>`;
}

function bindSecaoEmpresa(raiz) {
  raiz.querySelector("#btnRestaurarPj")?.addEventListener("click", (e) => openRestaurar(e.currentTarget, { empresa: true }));
  const sw = raiz.querySelector("#sw-cnpj");
  sw.addEventListener("change", async () => {
    try {
      await put("/api/pj/habilitar", { ligado: sw.checked });
      location.reload();
    } catch (err) {
      sw.checked = !sw.checked;
      toast(err.message, true);
    }
  });
}

// ---------------------------------------------------------------------------
// Diagnóstico — o log vira arquivo que dá pra mandar
// ---------------------------------------------------------------------------
// Pra quem usa o app longe de quem o escreveu: "deu erro" não é reproduzível, e
// sem cabo não existe `adb logcat`. O botão baixa um .txt com o log e um
// cabeçalho de contexto. A promessa de privacidade é do servidor
// (CONFIG_SO_PRESENCA em app.py), não daqui — mas ela é dita AQUI, porque quem
// vai tocar no botão é quem precisa saber o que está mandando.
//
// `tela=` vai na URL porque a largura de viewport é a única coisa relevante que o
// servidor não consegue deduzir sozinho do User-Agent — e neste app ela explica
// bug de layout de verdade (o S23 Ultra reporta ~690px, não 1440).
const NOTA_DIAGNOSTICO =
  "Baixa um arquivo de texto com os últimos erros e o básico do aparelho, pra mandar " +
  "pra quem cuida do app. Não vai valor, descrição de lançamento nem senha: das chaves " +
  "configuradas sai só se estão preenchidas, nunca o conteúdo.";

// A medida da tela é tirada no CLIQUE, não na montagem do HTML. Renderizada com a
// aba em segundo plano, `innerWidth` volta 0 — e um diagnóstico que informa
// "0x0" é pior que um sem o campo: manda quem for ler atrás de um bug de layout
// que não existe.
function bindDiagnostico(raiz) {
  const link = raiz.querySelector("#btnDiagnostico");
  link.addEventListener("click", () => {
    const l = window.innerWidth, a = window.innerHeight, d = window.devicePixelRatio || 1;
    link.href = `/api/diagnostico?tela=${l}x${a}@${d}`;
  });
}

function linhaBiometriaHtml(ligado) {
  return linhaSwitch({
    id: "biometria", rotulo: "Pedir digital ao abrir", tint: "var(--color-accent-2)",
    nomeIcone: "fingerprint", ligado, sub: subBiometria(ligado),
  });
}

// ---------------------------------------------------------------------------
// PIN de abertura (Conta → "Pedir PIN ao abrir" / "Trocar PIN")
// ---------------------------------------------------------------------------
// A tranca gêmea da digital, pra onde a digital não chega (navegador, PWA e
// desktop) — ver pin.js pro véu e exigir_pin() em app.py pra tranca de verdade,
// que é no servidor. O que esta tela faz é só a preferência: o interruptor abre
// a folha de DEFINIR (que pede a senha da conta, porque quem liga uma tranca
// tem que provar que é o dono) ou a de REMOVER (PIN atual ou senha); "Trocar
// PIN" só existe com o PIN ligado, e pede o atual ou a senha. A senha serve nos
// três porque ela é a recuperação: o PIN é do arquivo, a senha é da instalação.
//
// Interruptor sem folha = interruptor mentindo: ligar sem definir um PIN não
// tranca nada, então cancelar a folha devolve o interruptor pra onde estava.

function linhaPinHtml(ligado) {
  return linhaSwitch({
    id: "pin", rotulo: "Pedir PIN ao abrir", tint: "var(--color-accent)",
    nomeIcone: "hash", ligado, sub: subPin(ligado),
  }) + `<div id="pin-trocar-linha"${ligado ? "" : " hidden"}>${linhaNavegacao({
    id: "btnTrocarPin", rotulo: "Trocar PIN", tint: "var(--color-accent)", nomeIcone: "key",
  })}</div>`;
}

function subPin(ligado) {
  return ligado
    ? "Pede o PIN sempre que o app abre — em qualquer aparelho."
    : "Trave o app com um PIN de 4 a 8 dígitos.";
}

// As duas trancas juntas, na ordem em que a tela de Conta e a etapa de Primeiro
// uso as mostram. Uma só função porque as duas telas mostram o mesmo grupo.
function linhasTrancaHtml({ biometria, pin }) {
  return linhaBiometriaHtml(biometria) + linhaPinHtml(pin);
}

// A etapa de Primeiro uso usa ESTA seção, não uma cópia — mesma regra do
// Assistente. Lá a linha precisa de moldura própria; aqui ela mora dentro de
// "Conta", encostada em "Alterar senha", que é a vizinha certa.
export function secaoTrancaHtml({ biometria, pin }) {
  return `
    <section class="ajustes-secao">
      <div class="ajustes-titulo">Entrar no app</div>
      <div class="ajustes-grupo">${linhasTrancaHtml({ biometria, pin })}</div>
      <p class="ajustes-nota">${NOTA_TRANCA}</p>
    </section>`;
}

function subBiometria(ligado) {
  switch (estadoBiometria()) {
    case "ok": return ligado
      ? "Pede a digital sempre que o app abre."
      : "Trave o app com a digital ou o PIN do aparelho.";
    // Sem digital NEM PIN cadastrado o APK não tranca, mesmo com isto ligado —
    // trancar ali deixaria a pessoa do lado de fora do próprio histórico, sem
    // caminho de volta. Dizer ONDE se resolve é o que evita "liguei e não fez
    // nada".
    case "sem-cadastro": return "Cadastre uma digital ou um PIN na tela de bloqueio do Android para isto funcionar.";
    case "sem-hardware": return "Este aparelho não tem leitor de digital.";
    case "indisponivel": return "O leitor de digital está indisponível neste aparelho agora.";
    // Navegador/PWA/desktop: a preferência é gravada do mesmo jeito, porque é da
    // conta e é o celular que vai lê-la. Prometer que "vale aqui" seria mentira.
    default: return ligado
      ? "Ligada — vale no aplicativo Android, não neste navegador."
      : "Trave o aplicativo Android com a digital do celular.";
  }
}

// `aoSalvar(campo, ligado)` é opcional e só o Primeiro uso o usa: lá o que
// muda o rótulo do botão de avançar é qualquer uma das duas trancas ligar.
export function bindTranca(raiz, aoSalvar) {
  const controle = raiz.querySelector("#biometria");
  const legenda = raiz.querySelector("#biometria-sub");
  controle.addEventListener("change", async () => {
    try {
      await put("/api/config/biometria_ligada", { valor: controle.checked ? "1" : "0" });
    } catch (err) {
      controle.checked = !controle.checked;   // o servidor recusou: a tela volta atrás
      return toast(err.message, true);
    }
    legenda.textContent = subBiometria(controle.checked);
    // A preferência é lida na ABERTURA do APK (o véu precisa estar de pé antes do
    // primeiro quadro), então ligar agora não tranca a tela que já está aberta.
    // Dizer isso é a diferença entre "não funcionou" e "ainda não".
    if (controle.checked) toast("Vale na próxima vez que o app abrir");
    if (aoSalvar) aoSalvar("biometria", controle.checked);
  });

  const pin = raiz.querySelector("#pin");
  const pinSub = raiz.querySelector("#pin-sub");
  const trocar = raiz.querySelector("#pin-trocar-linha");
  const refletir = (ligado) => {
    pin.checked = ligado;
    pinSub.textContent = subPin(ligado);
    trocar.hidden = !ligado;
    setPinLigado(ligado);
    if (aoSalvar) aoSalvar("pin", ligado);
  };
  pin.addEventListener("change", () => {
    const queria = pin.checked;
    // A folha decide; até ela decidir, o interruptor fica onde ESTAVA.
    pin.checked = !queria;
    if (queria) openDefinirPin({ aoConcluir: () => refletir(true) });
    else openRemoverPin({ aoConcluir: () => refletir(false) });
  });
  raiz.querySelector("#btnTrocarPin").addEventListener("click", () => openDefinirPin({ trocar: true }));
}

function camposPinHtml({ trocar }) {
  const atual = trocar
    ? `<label class="ajuste-linha"><span class="ajuste-rotulo">PIN atual</span><input class="ajuste-campo" id="f-pin-atual" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" placeholder="ou deixe vazio e use a senha"></label>`
    : "";
  return `
    <div class="ajustes-grupo">
      ${atual}
      <label class="ajuste-linha"><span class="ajuste-rotulo">${trocar ? "ou senha" : "Senha"}</span><input class="ajuste-campo" id="f-pin-senha" type="password" placeholder="${trocar ? "Senha da conta" : "Senha da conta, para confirmar"}"></label>
      <label class="ajuste-linha"><span class="ajuste-rotulo">${trocar ? "Novo PIN" : "PIN"}</span><input class="ajuste-campo" id="f-pin-novo" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" placeholder="4 a 8 dígitos"></label>
      <label class="ajuste-linha"><span class="ajuste-rotulo">Confirmar</span><input class="ajuste-campo" id="f-pin-conf" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" placeholder="Repita o PIN"></label>
    </div>
    <p class="ajustes-nota">${trocar ? "" : "O PIN é deste banco de dados: um backup restaurado traz o PIN dele. Se esquecer, a senha da conta remove ou troca o PIN."}</p>`;
}

function openDefinirPin({ trocar = false, aoConcluir } = {}) {
  openModal({
    title: trocar ? "Trocar PIN" : "Definir PIN",
    bodyHtml: camposPinHtml({ trocar }),
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-primary" id="btn-go">Salvar</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const novo = el.querySelector("#f-pin-novo").value;
        const conf = el.querySelector("#f-pin-conf").value;
        if (!/^\d{4,8}$/.test(novo)) { toast("O PIN tem de 4 a 8 dígitos", true); return; }
        if (novo !== conf) { toast("Os PINs não coincidem", true); return; }
        const corpo = { pin: novo, senha: el.querySelector("#f-pin-senha").value };
        if (trocar) corpo.pin_atual = el.querySelector("#f-pin-atual").value;
        try {
          await put("/api/pin", corpo);
          close(); toast(trocar ? "PIN alterado" : "PIN definido");
          if (aoConcluir) aoConcluir();
        } catch (err) { toast(err.message, true); }
      });
    },
  });
}

function openRemoverPin({ aoConcluir } = {}) {
  openModal({
    title: "Desligar o PIN",
    bodyHtml: `
      <div class="ajustes-grupo">
        <label class="ajuste-linha"><span class="ajuste-rotulo">PIN atual</span><input class="ajuste-campo" id="f-pin-atual" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" placeholder="ou deixe vazio e use a senha"></label>
        <label class="ajuste-linha"><span class="ajuste-rotulo">ou senha</span><input class="ajuste-campo" id="f-pin-senha" type="password" placeholder="Senha da conta"></label>
      </div>`,
    actionsHtml: `<button class="btn btn-secondary" data-close>Cancelar</button><button class="btn btn-danger" id="btn-go">Desligar</button>`,
    onMount: (el, close) => {
      el.querySelector("#btn-go").addEventListener("click", async () => {
        const corpo = {
          pin_atual: el.querySelector("#f-pin-atual").value,
          senha: el.querySelector("#f-pin-senha").value,
        };
        try {
          await del("/api/pin", corpo);
          close(); toast("PIN desligado");
          if (aoConcluir) aoConcluir();
        } catch (err) { toast(err.message, true); }
      });
    },
  });
}

export function secaoAssistenteHtml({ chave, modelo }) {
  return `
    <section class="ajustes-secao">
      <div class="ajustes-titulo">Assistente</div>
      <div class="ajustes-grupo">
        ${linhaCampo({
          id: "f-or-key", rotulo: "Chave da API", tint: "var(--color-accent-3)",
          nomeIcone: "key", valor: chave, placeholder: "sk-or-…", senha: true,
        })}
        ${linhaCampo({
          id: "f-or-model", rotulo: "Modelo", tint: "var(--color-neutral-500)",
          nomeIcone: "sliders", valor: modelo, placeholder: "openrouter/free",
        })}
        ${linhaAcao({ id: "btnTestarIA", rotulo: "Fazer uma pergunta de teste", tint: "var(--color-accent-3)", nomeIcone: "mail" })}
      </div>
      <p class="ajustes-nota" id="nota-ia">${NOTA_ASSISTENTE}</p>
    </section>`;
}

// `aoSalvar` existe pro onboarding, onde preencher a chave é o que troca o rótulo
// do botão de avançar de "Pular esta etapa" pra "Continuar". Em Configurações não
// há nada pra reavaliar, e o parâmetro fica de fora.
export function bindSecaoAssistente(raiz, aoSalvar) {
  salvaAoSair(raiz, "#f-or-key", "/api/config/openrouter_api_key", "Chave salva", aoSalvar);
  salvaAoSair(raiz, "#f-or-model", "/api/config/openrouter_model", "Modelo salvo");

  const btn = raiz.querySelector("#btnTestarIA");
  const rotulo = btn.querySelector(".ajuste-rotulo");
  btn.addEventListener("click", async () => {
    if (!raiz.querySelector("#f-or-key").value.trim()) {
      return toast("Cole a chave da OpenRouter primeiro", true);
    }
    btn.disabled = true;
    rotulo.textContent = "Perguntando…";
    try {
      const r = await post("/api/assistente/mensagem", { texto: "Quanto eu gastei neste mês?" });
      // A resposta é longa demais pro toast (uma linha, 2,4s) e é justamente o que
      // prova que a chave funciona — ocupa a nota até a tela ser redesenhada.
      raiz.querySelector("#nota-ia").innerHTML =
        `<b>Resposta do assistente:</b><br>${escapeHtml(r.resposta || "(vazio)")}`;
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      rotulo.textContent = "Fazer uma pergunta de teste";
    }
  });
}


// ---------------------------------------------------------------------------
// Índices do mês (CDI/IPCA) — vêm do SGS do Banco Central via /api/months/atualizar_taxas.
// Antes disso não havia nem tela pra ver essas taxas nem nada que chamasse a busca, então
// elas ficavam congeladas no que veio da planilha (o IPCA de julho/2026 chegou a ficar em
// 0,67% quando o real era 0,07%) e todo ativo indexado calculava rendimento errado.
// ---------------------------------------------------------------------------
export function mesFechado(m, hoje) {
  return m.ano < hoje.getFullYear() || (m.ano === hoje.getFullYear() && m.ordem < hoje.getMonth() + 1);
}

function fmtUltimaBusca(iso) {
  if (!iso) return "";
  const [d, h] = String(iso).split("T");
  const [a, mes, dia] = d.split("-");
  return `${dia}/${mes}/${a}${h ? ` às ${h.slice(0, 5)}` : ""}`;
}

function linhaIndice(m, hoje) {
  const fechado = mesFechado(m, hoje);
  const atual = m.ano === hoje.getFullYear() && m.ordem === hoje.getMonth() + 1;
  const nota = fechado ? "Banco Central" : atual ? "mês em curso" : "projeção";
  return `<div class="ajuste-linha">
    <span class="ajuste-texto">
      <span class="ajuste-rotulo">${escapeHtml(m.nome)}</span>
      <span class="ajuste-sub${fechado ? "" : " destaque"}">${nota}</span>
    </span>
    <span class="ajuste-metricas">
      <span class="ajuste-metrica"><b>${fmtPct(m.cdi || 0)}</b><span>CDI</span></span>
      <span class="ajuste-metrica"><b>${fmtPct(m.ipca || 0)}</b><span>IPCA</span></span>
    </span>
  </div>`;
}

// Doze meses × duas taxas era metade da tela de Configurações — e é a coisa que
// menos se mexe aqui. Vira uma linha só; a lista abre numa folha por cima, que é
// o que o iOS faz com sub-lista longa saindo dos Ajustes (lá é um push de tela;
// aqui a folha é o equivalente que o app já tem, com pega e fundo desfocado).
function secaoIndicesHtml(ano, ultimaBusca) {
  return `
    <section class="ajustes-secao">
      <div class="ajustes-titulo">Índices do mês</div>
      <div class="ajustes-grupo">
        ${linhaNavegacao({
          id: "btnIndices", rotulo: "CDI e IPCA", tint: "var(--color-accent)",
          nomeIcone: "landmark", valor: String(ano),
        })}
      </div>
      <p class="ajustes-nota" id="nota-indices">${notaIndicesHtml(ultimaBusca)}</p>
    </section>
  `;
}

// Fica na tela (e não só dentro da folha) porque é a resposta pra pergunta que se
// faz sem querer abrir nada: as taxas estão em dia?
function notaIndicesHtml(ultimaBusca) {
  const carimbo = fmtUltimaBusca(ultimaBusca);
  return `Vêm sozinhos do Banco Central, uma vez por dia.${carimbo ? ` Última busca: ${carimbo}.` : ""}`;
}

function openIndices({ meses, ano, origem, aoAtualizar }) {
  const hoje = new Date();
  openModal({
    title: `Índices do mês — ${ano}`,
    origem,
    bodyHtml: `
      <div class="ajustes-grupo">
        <div id="lista-indices">${meses.map((m) => linhaIndice(m, hoje)).join("")}</div>
        ${linhaAcao({ id: "btnAtualizarIndices", rotulo: "Atualizar do Banco Central", tint: "var(--color-accent)", nomeIcone: "repeat" })}
      </div>
      <p class="ajustes-nota">
        Só meses já fechados são sobrescritos — o mês em curso e as projeções ficam como estão.
      </p>
    `,
    onMount: (el) => {
      // A folha inteira rolando levaria embora a pega e o título junto com a
      // lista; com a classe, só o corpo rola e o cabeçalho fica onde está.
      el.querySelector(".dialog").classList.add("folha-rolavel");
      el.querySelector("#btnAtualizarIndices")
        .addEventListener("click", () => atualizarIndices(el, ano, aoAtualizar));
    },
  });
}

async function atualizarIndices(folha, ano, aoAtualizar) {
  const btn = folha.querySelector("#btnAtualizarIndices");
  const rotulo = btn.querySelector(".ajuste-rotulo");
  const textoOriginal = rotulo.textContent;
  btn.disabled = true;
  rotulo.textContent = "Buscando no Banco Central…";
  try {
    const r = await post("/api/months/atualizar_taxas", { ano });
    const meses = (await get("/api/months")).filter((m) => m.ano === ano).sort((a, b) => a.ordem - b.ordem);
    folha.querySelector("#lista-indices").innerHTML = meses.map((m) => linhaIndice(m, new Date())).join("");
    if (aoAtualizar) aoAtualizar((await get("/api/config/taxas_ultima_busca")).valor, meses);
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
    rotulo.textContent = textoOriginal;
  }
}
