// Busca / notificações / privacidade — os três botões do canto direito do
// cabeçalho, iguais em TODA tela.
//
// Antes eles existiam só no Dashboard, e um deles (a engrenagem) duplicava um
// destino que a barra de baixo já tem em "Mais". O resultado prático era que
// esconder valores ou ver o que está vencendo exigia voltar pro Início primeiro —
// justamente quando você está numa lista cheia de valores na tela.
//
// Fica num módulo só, e não copiado em cada view, porque as três ligações têm
// estado: o olho precisa trocar o próprio ícone ao alternar, e o sino precisa
// repintar o contador quando o painel fecha (itens podem ter sido dispensados lá
// dentro). Repetir isso em nove telas seria nove chances de esquecer uma.
import { icon } from "./icons.js";
import { state, setPrivacy } from "./state.js";
import { navigate } from "./router.js";
import { abrirNotificacoes, contarNotificacoes } from "./notificacoes.js";

const SEM_MOLDURA = "border:none;padding:0;background:none";

function olho() {
  return icon(state.privacyOn ? "eye-off" : "eye", { size: 19, color: "var(--color-text)" });
}

// A etiqueta que diz que os números da tela são inventados (Configurações →
// Demonstração). Entra AQUI, junto dos três botões, porque este é o único ponto
// por onde passa o cabeçalho de todas as telas — e é preciso que passe por todas:
// alguém que esqueceu a demonstração ligada e vai lançar uma conta de verdade
// precisa ver o aviso na tela em que está, não só em Configurações.
//
// Ela fica FORA DO FLUXO (absoluta, pendurada abaixo dos ícones — ver .demo-tag em
// base.css) porque no cabeçalho não sobra um pixel: medido, bastam 10px a mais na
// fileira pra "Fatura do cartão" passar de duas linhas pra três ("Fatura / do /
// cartão"). O bloco do título é `flex:1; min-width:0`, então tudo que se põe ao
// lado dos ícones sai da largura dele.
//
// O estado vem do <body> (o servidor o carimba em index()), e não de um fetch: a
// etiqueta nasce junto com a tela, sem o quadro em que o app aparece sem ela.
function etiquetaDemo() {
  if (document.body.dataset.demo === "1") {
    return `<span class="demo-tag" title="Dados inventados — modo demonstração ligado">Demo</span>`;
  }
  // Em PJ, uma etiqueta passiva pelo mesmo motivo da de demonstração: lançar uma
  // conta pessoal no CNPJ por engano é o erro que ela evita, então fica em toda
  // tela. A TROCA mora na gaveta "Mais" (ITEM_PFPJ em menu-secundario.js).
  if (document.body.dataset.pj !== "1") return "";
  return `<span class="demo-tag pj-tag" title="Você está nas contas da empresa">PJ</span>`;
}

/**
 * HTML dos botões. Coloque como último filho do `.scr-header` da view.
 * `busca: false` esconde a lupa (a tela de Busca já é a busca).
 * `extraHtml` entra depois dos três (o "Limpar filtros" da Busca).
 */
export function acoesHeaderHtml({ busca = true, extraHtml = "" } = {}) {
  // `position:relative` inline, e não numa folha: a etiqueta de demonstração se
  // pendura AQUI por baixo (ver etiquetaDemo), e o inline é o único jeito de
  // garantir a âncora sem depender de qual dos três temas está carregado.
  return `<div style="display:flex;align-items:center;gap:14px;position:relative">
    ${etiquetaDemo()}
    ${busca ? `<button data-hdr="busca" class="btn btn-icon" title="Buscar" style="${SEM_MOLDURA}">${icon("search", { size: 19, color: "var(--color-text)" })}</button>` : ""}
    <button data-hdr="sino" class="btn btn-icon" title="Notificações" style="${SEM_MOLDURA};position:relative">${icon("bell", { size: 19, color: "var(--color-text)" })}</button>
    <button data-hdr="olho" class="btn btn-icon" title="Ocultar valores" style="${SEM_MOLDURA}">${olho()}</button>
    ${extraHtml}
  </div>`;
}

/** Liga os três botões. Chame uma vez por render da view, depois do innerHTML. */
export function bindAcoesHeader(root) {
  root.querySelector('[data-hdr="busca"]')?.addEventListener("click", () => navigate("busca"));

  const btnOlho = root.querySelector('[data-hdr="olho"]');
  btnOlho?.addEventListener("click", () => {
    // Só troca o ícone: quem borra os valores é a classe no <body> (ver
    // setPrivacy + body.privacy-on no index.html), então não há o que redesenhar.
    setPrivacy(!state.privacyOn);
    btnOlho.innerHTML = olho();
  });

  const sino = root.querySelector('[data-hdr="sino"]');
  if (!sino) return;
  const pintarBadge = async () => {
    const n = await contarNotificacoes();
    sino.querySelector(".notif-badge")?.remove();
    if (n) sino.insertAdjacentHTML("beforeend", `<span class="notif-badge">${n > 9 ? "9+" : n}</span>`);
  };
  sino.addEventListener("click", () => abrirNotificacoes(pintarBadge));
  pintarBadge(); // sem await: a tela não espera o contador pra desenhar
}
