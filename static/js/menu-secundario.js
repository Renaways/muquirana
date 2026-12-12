import { post, del } from "./api.js";
import { toast } from "./ui.js";

// Itens que não cabem nas 5 abas principais. Ficam aqui, e não dentro de
// tabbar.js ou views/mais.js, porque OS DOIS precisam da mesma lista: a barra
// inferior os mostra ao expandir e a tela #mais continua listando-os. Duplicar
// significaria adicionar um item novo em um lugar e esquecer o outro.
//
// "Busca" NÃO entra aqui: a lupa passou a viver no cabeçalho de toda tela (ver
// header-acoes.js), e ter as duas era o mesmo ícone duas vezes na mesma tela.
// Em PJ a lista é outra: câmbio e simuladores são da vida pessoal, e a empresa
// ganha Notas fiscais, DAS MEI e DASN-SIMEI (o CNPJ mora no Dashboard). Os rótulos dizem o que cada
// tela É no CNPJ — "Entradas" de uma empresa é faturamento.
const MENU_PJ = [
  { label: "Notas fiscais", icon: "file-text", view: "notas" },
  { label: "Assinaturas", icon: "repeat", view: "assinaturas" },
  { label: "Salário", icon: "wallet", view: "salario" },
  { label: "DAS MEI", icon: "landmark", view: "das" },
  { label: "DASN-SIMEI", icon: "shield", view: "dasn" },
  { label: "Investimentos", icon: "trending-up", view: "investimentos" },
  { label: "Bens", icon: "box", view: "inventario" },
  { label: "Configurações", icon: "gear", view: "configuracoes" },
];

const MENU_PF = [
  { label: "Entradas", icon: "arrow-down-circle", view: "entradas" },
  { label: "Pagamentos", icon: "calendar", view: "pagamentos" },
  { label: "Cartão", icon: "credit-card", view: "cartao" },
  { label: "Assinaturas", icon: "repeat", view: "assinaturas" },
  { label: "Inventário", icon: "box", view: "inventario" },
  { label: "Câmbio", icon: "coins", view: "cambio" },
  { label: "Simuladores", icon: "calculator", view: "simulacao" },
  { label: "Configurações", icon: "gear", view: "configuracoes" },
];

// Troca PF ⇄ PJ: mora na gaveta (e na lateral do desktop), não no cabeçalho — é
// coisa que se faz de vez em quando, e no cabeçalho disputava espaço com o título.
// Só existe com o CNPJ ativado (Configurações → Empresa). `acao` em vez de `view`:
// não é destino, é um interruptor.
const EH_PJ_AQUI = document.body.dataset.pj === "1";
export const ITEM_PFPJ = document.body.dataset.cnpj === "1"
  ? { label: EH_PJ_AQUI ? "Ir pra PF" : "Ir pra PJ", labelLongo: EH_PJ_AQUI ? "Mudar pra pessoa física" : "Mudar pra empresa (PJ)",
      icon: EH_PJ_AQUI ? "user" : "building", acao: "pfpj" }
  : null;

// Trocar recarrega: o banco inteiro mudou por baixo do `state` da tela.
export async function trocarPfPj() {
  try { await (EH_PJ_AQUI ? del("/api/pj") : post("/api/pj")); location.reload(); }
  catch (e) { toast(e.message, true); }
}

const BASE = EH_PJ_AQUI ? MENU_PJ : MENU_PF;
// Entra logo antes de Configurações, que fica sempre por último.
export const MENU_SECUNDARIO = ITEM_PFPJ ? [...BASE.slice(0, -1), ITEM_PFPJ, BASE[BASE.length - 1]] : BASE;
