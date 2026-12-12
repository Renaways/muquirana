// Revisão de faturas: o que as faturas importadas mostraram sobre as assinaturas e
// ainda espera uma decisão sua. Toda a detecção é do servidor
// (GET /api/assinaturas/revisao, seção "REVISÃO DE FATURAS" do app.py); aqui só se
// mostra e se responde. Cada resposta tira o cartão da tela na hora, sem redesenhar
// a folha, pra dar pra passar por várias seguidas.
import { get, post, put } from "../api.js";
import { fmtBRL, fmtPct, escapeHtml } from "../format.js";
import { openModal, toast } from "../ui.js";
import { badgeHtml } from "../badge-color.js";
import { icon } from "../icons.js";

export async function contarRevisao() {
  try {
    const r = await get("/api/assinaturas/revisao");
    return r.novas.length + r.precos.length + r.cancelamentos.length + r.nao_identificadas.length;
  } catch { return 0; }
}

// assinaturas = séries vivas (pra "Associar a…"); abrirCancelar/abrirDuplicatas vêm
// da tela de Assinaturas, que é dona desses fluxos.
export async function abrirRevisao({ assinaturas, abrirCancelar, abrirDuplicatas, aoFechar }) {
  let r, dups;
  try {
    [r, dups] = await Promise.all([get("/api/assinaturas/revisao"), get("/api/lancamentos/assinaturas_duplicadas").catch(() => ({ grupos: [] }))]);
  } catch (e) { toast(e.message, true); return; }
  let mudou = false;
  const sinal = (v) => `${v >= 0 ? "+" : "−"}${fmtBRL(Math.abs(v))}`;
  const opcoesAssin = assinaturas.map((a) => `<option value="${a.id}">${escapeHtml(a.descricao)}</option>`).join("");

  const secao = (titulo, ajuda, itens, cartao) => itens.length ? `<section class="rv-sec">
      <h4>${titulo} <span>${itens.length}</span></h4><p class="rv-ajuda">${ajuda}</p>
      ${itens.map(cartao).join("")}</section>` : "";

  const preco = (p) => `<div class="rv-card" data-chave="${escapeHtml(p.chave)}">
      <div class="rv-topo">${badgeHtml(p.descricao, 34)}<div class="rv-txt"><b>${escapeHtml(p.descricao)}</b>
        <small>${escapeHtml(p.mes)}${p.banco ? ` · ${escapeHtml(p.banco)}` : ""}</small></div>
        <div class="rv-val"><span class="privacy-value">${fmtBRL(p.anterior)} → <b>${fmtBRL(p.novo)}</b></span>
        <small class="${p.diferenca >= 0 ? "neg" : "pos"} privacy-value">${sinal(p.diferenca)}${p.pct != null ? ` (${p.pct >= 0 ? "+" : ""}${fmtPct(p.pct, 2)})` : ""}</small></div></div>
      ${p.aguardando ? `<p class="rv-nota">A cobrança deste mês já está no app com o valor novo. Os próximos meses continuam com ${fmtBRL(p.anterior)} até você decidir.</p>` : ""}
      <div class="rv-acoes">
        <button class="btn btn-primary" data-acao="confirmar">Usar ${fmtBRL(p.novo)}</button>
        <button class="btn btn-secondary" data-acao="ignorar" data-anterior="${p.anterior}">Foi atípica</button>
        <button class="btn btn-secondary" data-acao="corrigir">Outro valor</button>
      </div>
      <div class="rv-form" hidden><input class="input" type="number" step="0.01" min="0" placeholder="Valor dos próximos meses"><button class="btn btn-primary" data-enviar="corrigir">Salvar</button></div>
    </div>`;

  const nova = (n) => `<div class="rv-card" data-chave="${escapeHtml(n.chave)}" data-ids="${n.ids.join(",")}">
      <div class="rv-topo">${badgeHtml(n.descricao, 34)}<div class="rv-txt"><b>${escapeHtml(n.descricao)}</b>
        <small>${n.periodicidade} · ${escapeHtml(n.meses.join(", "))}${n.banco ? ` · ${escapeHtml(n.banco)}` : ""}</small></div>
        <div class="rv-val"><b class="privacy-value">${fmtBRL(n.valor)}</b><small>${n.periodicidade === "anual" ? "por ano" : "por mês"}</small></div></div>
      <div class="rv-form rv-form-nome"><label>Nome</label><input class="input" data-nome value="${escapeHtml(n.descricao)}"></div>
      <div class="rv-acoes">
        <button class="btn btn-primary" data-acao="confirmar" data-per="${n.periodicidade}">É assinatura</button>
        ${opcoesAssin ? `<button class="btn btn-secondary" data-acao="associar">Já cadastrada</button>` : ""}
        <button class="btn btn-secondary" data-acao="ignorar">Não é</button>
      </div>
      ${opcoesAssin ? `<div class="rv-form" hidden><select class="input">${opcoesAssin}</select><button class="btn btn-primary" data-enviar="associar">Juntar</button></div>` : ""}
    </div>`;

  const cancel = (c) => `<div class="rv-card" data-chave="${escapeHtml(c.chave)}" data-id="${c.id}">
      <div class="rv-topo">${badgeHtml(c.descricao, 34)}<div class="rv-txt"><b>${escapeHtml(c.descricao)}</b>
        <small>${c.faturas_sem} faturas do ${escapeHtml(c.banco)} sem ela · última em ${escapeHtml(c.ultima)}</small></div>
        <div class="rv-val"><b class="privacy-value">${fmtBRL(c.valor)}</b><small>prevista</small></div></div>
      <div class="rv-acoes">
        <button class="btn btn-primary" data-acao="cancelar">Cancelei</button>
        <button class="btn btn-secondary" data-acao="ignorar">Continua ativa</button>
      </div></div>`;

  const naoId = (n) => `<div class="rv-card" data-chave="${escapeHtml(n.chave)}" data-ids="${n.id}">
      <div class="rv-topo">${badgeHtml(n.descricao, 34)}<div class="rv-txt"><b>${escapeHtml(n.descricao)}</b>
        <small>${escapeHtml(n.mes)} · ${escapeHtml(n.banco || "")}</small></div>
        <div class="rv-val"><b class="privacy-value">${fmtBRL(n.valor)}</b></div></div>
      <div class="rv-form rv-form-nome"><label>Como chamar</label><input class="input" data-nome placeholder="ex: Padaria do bairro">
        <label class="rv-check"><input type="checkbox" data-assin> É uma assinatura</label></div>
      <div class="rv-acoes">
        <button class="btn btn-primary" data-acao="corrigir">Salvar nome</button>
        <button class="btn btn-secondary" data-acao="ignorar">Deixar assim</button>
      </div></div>`;

  const faturas = r.faturas.length ? `<section class="rv-sec"><h4>Faturas importadas</h4>
      ${r.faturas.map((f) => `<div class="rv-fatura"><span>${icon("file-text", { size: 15 })}</span>
        <div><b>${escapeHtml(f.banco || "Fatura")}${f.vencimento ? ` · vence ${new Date(f.vencimento + "T00:00").toLocaleDateString("pt-BR")}` : ""}</b>
        <small>${f.transacoes || 0} transações · ${f.importados || 0} novas${f.conciliados ? ` · ${f.conciliados} conciliadas com a previsão` : ""} · ${new Date(f.importado_em).toLocaleDateString("pt-BR")}</small></div>
        <b class="privacy-value">${fmtBRL(f.total || 0)}</b></div>`).join("")}
      <p class="rv-ajuda">O app guarda só o resumo de cada fatura, nunca o arquivo.</p></section>` : "";

  const n = r.novas.length + r.precos.length + r.cancelamentos.length + r.nao_identificadas.length;
  openModal({
    title: "Revisão de faturas",
    width: "520px",
    bodyHtml: `
      ${n || dups.grupos.length ? "" : `<p class="rv-vazio">${icon("check", { size: 18 })} Nada esperando decisão. Importe uma fatura no Cartão e o que mudar aparece aqui.</p>`}
      ${secao("Preço mudou", "A cobrança da fatura saiu diferente do valor da assinatura.", r.precos, preco)}
      ${secao("Novas assinaturas", "Cobranças que se repetem todo mês (ou todo ano) no cartão e ainda não estão em Assinaturas.", r.novas, nova)}
      ${secao("Possível cancelamento", "Assinaturas que pararam de aparecer nas faturas do banco que as cobrava.", r.cancelamentos, cancel)}
      ${dups.grupos.length ? `<section class="rv-sec"><h4>Possível duplicidade <span>${dups.grupos.length}</span></h4>
        <p class="rv-ajuda">A mesma assinatura contada mais de uma vez no mesmo mês.</p>
        <button class="btn btn-secondary" id="rvDups">Revisar duplicatas</button></section>` : ""}
      ${secao("Sem identificação", "Compras recentes no cartão que ainda não têm nome nem categoria. O nome que você der vale pras próximas faturas.", r.nao_identificadas, naoId)}
      ${faturas}
      <label class="rv-auto"><input type="checkbox" id="rvAuto" ${r.auto_preco ? "checked" : ""}>
        <span><b>Atualizar preço sozinho</b><small>Só para serviços conhecidos (Netflix, Spotify…) e variação de até 30%. O resto continua passando por aqui.</small></span></label>`,
    actionsHtml: `<button class="btn btn-primary" data-close>Fechar</button>`,
    onMount: (el, close) => {
      el.querySelector("[data-close]").addEventListener("click", () => { if (mudou) aoFechar?.(); });
      el.querySelector("#rvDups")?.addEventListener("click", () => { close(); abrirDuplicatas(); });
      el.querySelector("#rvAuto").addEventListener("change", async (e) => {
        try { await put("/api/assinaturas/auto_preco", { ligado: e.target.checked }); }
        catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
      });

      const enviar = async (card, corpo) => {
        try {
          await post("/api/assinaturas/revisao/acao", { chave: card.dataset.chave, ...corpo });
          mudou = true;
          const sec = card.closest(".rv-sec");
          card.remove();
          const resta = sec.querySelectorAll(".rv-card").length;
          if (!resta) sec.remove(); else sec.querySelector("h4 span").textContent = resta;
        } catch (e) { toast(e.message, true); }
      };
      const ids = (card) => (card.dataset.ids || "").split(",").filter(Boolean).map(Number);

      el.addEventListener("click", async (e) => {
        const b = e.target.closest("[data-acao], [data-enviar]");
        if (!b) return;
        const card = b.closest(".rv-card");
        const tipo = card.dataset.chave.split(":")[0];
        const acao = b.dataset.acao || b.dataset.enviar;
        const form = card.querySelector(".rv-form[hidden], .rv-form:not(.rv-form-nome)");
        // "Outro valor" e "Já cadastrada" abrem o campo; o envio é o botão dele.
        if (b.dataset.acao && (acao === "corrigir" && tipo === "preco" || acao === "associar")) {
          form.hidden = !form.hidden; form.querySelector("input, select")?.focus(); return;
        }
        if (acao === "cancelar") {
          const item = assinaturas.find((a) => a.id === Number(card.dataset.id));
          if (item) { close(); abrirCancelar(item, aoFechar); await post("/api/assinaturas/revisao/acao", { chave: card.dataset.chave, acao: "confirmar" }).catch(() => {}); }
          return;
        }
        const nome = card.querySelector("[data-nome]")?.value.trim();
        if (tipo === "preco") {
          if (acao === "corrigir") {
            const v = parseFloat(form.querySelector("input").value);
            if (!(v > 0)) { toast("Informe um valor maior que zero", true); return; }
            return enviar(card, { acao, valor: v });
          }
          return enviar(card, { acao, anterior: Number(b.dataset.anterior) || undefined });
        }
        if (acao === "associar") return enviar(card, { acao, ids: ids(card), assinatura_id: Number(form.querySelector("select").value) });
        if (acao === "confirmar") return enviar(card, { acao, ids: ids(card), nome, periodicidade: b.dataset.per });
        if (acao === "corrigir") {
          if (!nome) { toast("Dê um nome", true); return; }
          return enviar(card, { acao, ids: ids(card), nome, assinatura: card.querySelector("[data-assin]")?.checked });
        }
        return enviar(card, { acao });
      });
    },
  });
}
