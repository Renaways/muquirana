import { get, postForm, del } from "../api.js";
import { anexosLancamentoHtml, bindAnexosLancamento, enviarAnexos } from "../anexos-lancamento.js";
import { fmtBRL, fmtBRLHtml, fmtDate, escapeHtml } from "../format.js";
import { icon } from "../icons.js";
import { navigate } from "../router.js";
import { openModal, toast, confirmDialog } from "../ui.js";
import { emptyState } from "../empty.js";
import { acoesHeaderHtml, bindAcoesHeader } from "../header-acoes.js";
import { opcoesDeAno } from "./empresa.js";
import { acoesCardsHtml, bindAcoesCards } from "../acoes.js";

// Tela "Notas fiscais" (contas da empresa). Duas abas:
// - Emitidas: as notas que a empresa emitiu. Cada uma é também a ENTRADA de
//   faturamento do mês (o servidor cria e mantém o lançamento — ver salvar_nota
//   em app.py), então o Dashboard e o Faturamento já a contam.
// - Recibos: todo arquivo anexado a um lançamento (recibo do Claude, da Adobe,
//   comprovante de compra no cartão corporativo), numa lista só. Quem anexa é o
//   modal da própria compra/assinatura; aqui só se encontra.
// A aba e o ano vão no hash (?aba=recibos&ano=2026), como no Simuladores.

let notas = [];
let clienteSel = null; // filtro da lista de Emitidas pelo card "Por cliente"

// O nome com que a nota aparece e é somada: a tag, senão o tomador.
const clienteDe = (n) => n.tag || n.cliente || "Sem cliente";
const MESES_LONGOS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export async function renderNotas(params = {}) {
  const root = document.getElementById("view-notas");
  const aba = params.aba === "recibos" ? "recibos" : "emitidas";
  const ano = Number(params.ano) || new Date().getFullYear();
  const { abertura } = await get("/api/empresa");
  root.innerHTML = `
    <div class="scr-header"><div><div class="scr-kicker">EMPRESA</div><h3>Notas fiscais</h3></div>${acoesHeaderHtml()}</div>
    <div class="scr-scroll">
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:14px">
        <div class="segmented" style="display:flex;gap:6px;flex:1">
          <button class="btn ${aba === "emitidas" ? "btn-primary" : "btn-secondary"}" data-aba="emitidas" style="flex:1;justify-content:center">Emitidas</button>
          <button class="btn ${aba === "recibos" ? "btn-primary" : "btn-secondary"}" data-aba="recibos" style="flex:1;justify-content:center">Recibos</button>
        </div>
        <select class="input" id="f-ano" style="width:auto">
          ${opcoesDeAno(abertura, ano)}
        </select>
      </div>
      <div id="notas-conteudo"><div class="loading-hint">Carregando…</div></div>
    </div>
  `;
  bindAcoesHeader(root);
  root.querySelectorAll("[data-aba]").forEach((b) => b.addEventListener("click", () => navigate("notas", { aba: b.dataset.aba, ano })));
  root.querySelector("#f-ano").addEventListener("change", (e) => navigate("notas", { aba, ano: e.target.value }));
  const recarregar = () => (aba === "emitidas" ? carregarEmitidas(root, ano) : carregarRecibos(root, ano));
  await recarregar();
}

async function carregarEmitidas(root, ano) {
  const alvo = root.querySelector("#notas-conteudo");
  notas = await get(`/api/notas?ano=${ano}`);
  const total = notas.reduce((s, n) => s + n.valor, 0);
  const recarregar = () => carregarEmitidas(root, ano);
  const acoes = [{ label: "Nova nota", icon: "plus", onClick: (b) => openNota(null, recarregar, b) }];
  if (clienteSel && !notas.some((n) => clienteDe(n) === clienteSel)) clienteSel = null;
  const visiveis = clienteSel ? notas.filter((n) => clienteDe(n) === clienteSel) : notas;
  alvo.innerHTML = `<div class="duas-col"><aside class="col-resumo">
    <div class="hero">
      <div class="hero-rot">Faturado em ${ano}</div>
      <div class="fig privacy-value">${fmtBRLHtml(total)}</div>
      <div class="chip">${notas.length} ${notas.length === 1 ? "nota" : "notas"}</div>
    </div>
    ${acoesCardsHtml(acoes)}
    ${porClienteHtml(notas, total)}
    </aside><div class="col-lista">
    ${notas.length ? visiveis.map(notaRow).join("") : emptyState("file-text", `Nenhuma nota emitida em ${ano}`,
      `<button class="btn btn-ghost" style="padding:2px 6px" id="btnAddEmpty">Cadastrar nota</button>`)}
  </div></div>`;
  bindAcoesCards(alvo, acoes);
  alvo.querySelectorAll("[data-cliente]").forEach((b) => b.addEventListener("click", () => {
    clienteSel = clienteSel === b.dataset.cliente ? null : b.dataset.cliente;
    recarregar();
  }));
  alvo.querySelector("#btnAddEmpty")?.addEventListener("click", (e) => openNota(null, recarregar, e.currentTarget));
  alvo.querySelectorAll("[data-nota]").forEach((el) => el.addEventListener("click", () => {
    openNota(notas.find((n) => n.id === Number(el.dataset.nota)), recarregar);
  }));
}

// Quanto cada cliente pagou no ano; tocar filtra a lista abaixo.
function porClienteHtml(lista, total) {
  if (!lista.length) return "";
  const soma = new Map();
  for (const n of lista) soma.set(clienteDe(n), (soma.get(clienteDe(n)) || 0) + n.valor);
  return `<div class="card elev-sm bloco">
    <div class="bloco-h" style="margin-bottom:4px"><h4>Por cliente</h4>${clienteSel ? `<span style="font-size:12.5px;color:var(--color-neutral-400)">filtrando</span>` : ""}</div>
    ${[...soma].sort((a, b) => b[1] - a[1]).map(([c, v]) => `<button class="cat" type="button" data-cliente="${escapeHtml(c)}" aria-pressed="${c === clienteSel}">
      <span class="cat-l"><span${c === clienteSel ? ` style="font-weight:700"` : ""}>${escapeHtml(c)}</span><b class="privacy-value">${fmtBRL(v)}</b></span>
      <span class="barra"><i style="width:${(total ? (v / total) * 100 : 0).toFixed(1)}%"></i></span>
    </button>`).join("")}
  </div>`;
}

function notaRow(n) {
  const titulo = n.numero ? `NF ${escapeHtml(n.numero)}` : "Nota fiscal";
  return `<div class="row" data-nota="${n.id}" style="cursor:pointer">
    <div class="badge" style="background:#2c7a73">${icon("file-text", { size: 18, color: "#fff" })}</div>
    <div style="flex:1;min-width:0">
      <div style="font:600 14px var(--font-body)">${titulo} · ${escapeHtml(clienteDe(n))}</div>
      <div style="font-size:11.5px;color:var(--color-neutral-600)">${fmtDate(n.data)}${n.competencia && n.competencia !== n.data.slice(0, 7) ? ` · serviço de ${MESES[+n.competencia.slice(5) - 1].toLowerCase()}/${n.competencia.slice(0, 4)}` : ""}${n.data_recebimento ? ` · recebido ${fmtDate(n.data_recebimento)}` : ""}${n.tem_arquivo ? ` · ${1 + (n.n_extras || 0)} ${n.n_extras ? "arquivos" : "arquivo"}` : n.n_extras ? ` · ${n.n_extras} ${n.n_extras > 1 ? "arquivos" : "arquivo"}` : " · sem arquivo"}</div>
    </div>
    <div class="privacy-value" style="font:700 14px var(--font-heading);flex:none">${fmtBRL(n.valor)}</div>
  </div>`;
}

export async function openNota(nota, onSaved, origem) {
  const n = nota || {};
  const hoje = new Date().toISOString().slice(0, 10);
  // Todas, de qualquer ano: é daqui que saem as tags já usadas e a de cada cliente.
  const anteriores = await get("/api/notas");
  const tags = [...new Set(anteriores.map((x) => x.tag).filter(Boolean))].sort();
  openModal({
    title: nota ? "Nota fiscal" : "Nova nota emitida",
    origem,
    bodyHtml: `
      <div class="field" style="margin-bottom:12px"><label>PDF/XML da nota</label>
        ${n.tem_arquivo ? `<div style="margin-bottom:6px"><a href="/api/pj/arquivo/notas/${n.id}?download=1">${escapeHtml(n.arquivo_nome)}</a></div>` : ""}
        <input class="input" id="f-arq" type="file" multiple accept=".pdf,.xml,image/*">
        <div class="text-muted" id="f-arq-dica" style="font-size:11.5px;margin-top:4px">Anexe primeiro: o app lê a nota e preenche o resto. Pode escolher vários (PDF + XML + comprovante): o primeiro é a nota, os outros ficam junto dela.</div>
      </div>
      ${n.lancamento_id ? anexosLancamentoHtml("Outros arquivos desta nota") : ""}
      <div style="display:flex;gap:8px;margin-bottom:10px">
        <div class="field" style="flex:1"><label>Número</label><input class="input" id="f-num" value="${escapeHtml(n.numero || "")}"></div>
        <div class="field" style="flex:1"><label>Emissão</label><input class="input" id="f-data" type="date" value="${n.data || hoje}"></div>
      </div>
      <div class="field" style="margin-bottom:10px"><label>Competência (mês do serviço)</label>
        <input class="input" id="f-comp" type="month" value="${n.competencia || (nota ? n.data.slice(0, 7) : "")}">
        <div class="text-muted" style="font-size:11.5px;margin-top:4px">Conta pro Faturamento e a DASN deste mês. Em branco: o mês anterior à emissão, ou o próprio se emitida a partir do dia 25.</div>
      </div>
      <div class="field" style="margin-bottom:10px"><label>Recebido em</label>
        <input class="input" id="f-receb" type="date" value="${n.data_recebimento || ""}">
        <div class="text-muted" style="font-size:11.5px;margin-top:4px">O dinheiro entra nas Entradas do mês em que caiu na conta. Em branco: no mês da competência.</div>
      </div>
      <div class="field" style="margin-bottom:10px"><label>Cliente (tomador)</label><input class="input" id="f-cli" value="${escapeHtml(n.cliente || "")}"></div>
      <div class="field" style="margin-bottom:10px"><label>Tag do cliente (nome curto, soma as notas dele)</label>
        ${tags.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${tags.map((t) => `<span class="tag ${t === n.tag ? "tag-accent" : "tag-neutral"}" data-tag="${escapeHtml(t)}" style="cursor:pointer">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
        <input class="input" id="f-tag" maxlength="40" placeholder="ex.: Acme" value="${escapeHtml(n.tag || "")}">
      </div>
      <div class="field" style="margin-bottom:10px"><label>CNPJ/CPF do cliente (opcional)</label><input class="input" id="f-doc" inputmode="numeric" value="${escapeHtml(n.documento || "")}"></div>
      <div class="field" style="margin-bottom:10px"><label>Serviço (opcional)</label><input class="input" id="f-desc" value="${escapeHtml(n.descricao || "")}"></div>
      <div class="field" style="margin-bottom:10px"><label>Valor</label><input class="input" id="f-val" type="number" step="0.01" inputmode="decimal" value="${n.valor ?? ""}"></div>
      <p class="text-muted" style="font-size:12px;margin:10px 0 0">A nota entra sozinha no Faturamento, no mês da competência.</p>`,
    actionsHtml: `
      ${nota ? `<button class="btn btn-danger" id="btn-del">Excluir</button>` : ""}
      <button class="btn btn-secondary" data-close>Cancelar</button>
      <button class="btn btn-primary" id="btn-save">Salvar</button>`,
    onMount: (el, close) => {
      if (n.lancamento_id) bindAnexosLancamento(el, n.lancamento_id);
      const tagInput = el.querySelector("#f-tag");
      const pintarTags = () => el.querySelectorAll("[data-tag]").forEach((t) => {
        const sel = t.dataset.tag === tagInput.value.trim();
        t.classList.toggle("tag-accent", sel);
        t.classList.toggle("tag-neutral", !sel);
      });
      el.querySelectorAll("[data-tag]").forEach((t) => t.addEventListener("click", () => {
        tagInput.value = tagInput.value.trim() === t.dataset.tag ? "" : t.dataset.tag;
        pintarTags();
      }));
      tagInput.addEventListener("input", pintarTags);
      // Mesmo cliente de uma nota anterior: já vem com a tag dele (o que foi digitado vale mais).
      const sugerirTag = () => {
        if (tagInput.value.trim()) return;
        const doc = el.querySelector("#f-doc").value.replace(/\D/g, ""), cli = el.querySelector("#f-cli").value.trim().toLowerCase();
        const igual = anteriores.find((x) => x.tag && ((doc && (x.documento || "").replace(/\D/g, "") === doc) || (cli && (x.cliente || "").toLowerCase() === cli)));
        if (igual) { tagInput.value = igual.tag; pintarTags(); }
      };
      el.querySelector("#f-cli").addEventListener("change", sugerirTag);
      el.querySelector("#f-doc").addEventListener("change", sugerirTag);
      // Lê a nota (/api/notas/ler) e preenche só campo vazio — o que a pessoa
      // digitou vale mais. A data é exceção: ela nasce com "hoje" e, sem ter sido
      // mexida, a da nota ganha.
      const campos = { numero: "#f-num", cliente: "#f-cli", documento: "#f-doc", descricao: "#f-desc", valor: "#f-val" };
      el.querySelector("#f-arq").addEventListener("change", async (e) => {
        const arqs = [...e.target.files];
        const f = arqs.find((x) => /\.xml$/i.test(x.name)) || arqs[0];
        // "07 - NFe-...-07_2026.pdf": o número no começo é o mês do serviço
        const comp = el.querySelector("#f-comp");
        const mm = f && f.name.match(/^(\d{2})\s*-/), aa = f && f.name.match(/(20\d{2})/);
        if (mm && aa && !comp.value && +mm[1] >= 1 && +mm[1] <= 12) comp.value = `${aa[1]}-${mm[1]}`;
        if (!f || !/\.(xml|pdf)$/i.test(f.name)) return;
        const dica = el.querySelector("#f-arq-dica");
        dica.textContent = "Lendo a nota…";
        const fd = new FormData();
        fd.append("file", f);
        try {
          const lido = await postForm("/api/notas/ler", fd);
          let n = 0;
          for (const [k, sel] of Object.entries(campos)) {
            const input = el.querySelector(sel);
            if (lido[k] != null && !input.value) { input.value = lido[k]; n++; }
          }
          const data = el.querySelector("#f-data");
          if (lido.data && (!data.value || (!nota && data.value === hoje))) { data.value = lido.data; n++; }
          sugerirTag();
          dica.textContent = n ? `Preenchi ${n} campo(s) a partir da nota — confira antes de salvar.` : "Li a nota, mas os campos já estavam preenchidos.";
        } catch (err) {
          dica.textContent = `${err.message}. Preencha à mão — o arquivo continua anexado.`;
        }
      });
      el.querySelector("#btn-save").addEventListener("click", async () => {
        const fd = new FormData();
        fd.append("numero", el.querySelector("#f-num").value);
        fd.append("data", el.querySelector("#f-data").value);
        fd.append("cliente", el.querySelector("#f-cli").value);
        fd.append("documento", el.querySelector("#f-doc").value);
        fd.append("descricao", el.querySelector("#f-desc").value);
        fd.append("tag", tagInput.value);
        fd.append("valor", el.querySelector("#f-val").value);
        fd.append("competencia", el.querySelector("#f-comp").value);
        fd.append("data_recebimento", el.querySelector("#f-receb").value);
        const [arq, ...extras] = el.querySelector("#f-arq").files;
        if (arq) fd.append("file", arq);
        try {
          const r = await postForm(nota ? `/api/notas/${nota.id}` : "/api/notas", fd);
          const [a, m] = r.mes_caixa.split("-");
          let aviso = "";
          // A nota já está salva: falhar num arquivo extra não a desfaz.
          if (extras.length) await enviarAnexos(r.lancamento_id, extras).catch((e) => { aviso = ` (mas um arquivo falhou: ${e.message})`; });
          close(); toast(`Nota salva — entra em ${MESES_LONGOS[+m - 1]}/${a}${aviso}`, !!aviso); onSaved();
        } catch (e) { toast(e.message, true); }
      });
      el.querySelector("#btn-del")?.addEventListener("click", async () => {
        if (!(await confirmDialog("Excluir esta nota? A entrada de faturamento dela sai junto."))) return;
        try { await del(`/api/notas/${nota.id}`); close(); toast("Excluída"); onSaved(); }
        catch (e) { toast(e.message, true); }
      });
    },
  });
}

const ROTULO_TIPO = { entrada: "Faturamento", boleto: "Despesa", cartao: "Cartão", assinatura: "Assinatura" };
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

async function carregarRecibos(root, ano) {
  const alvo = root.querySelector("#notas-conteudo");
  const recibos = await get(`/api/recibos?ano=${ano}`);
  alvo.innerHTML = recibos.length
    ? `<p class="text-muted" style="font-size:12px;margin:0 0 10px">Pra anexar um recibo, abra a compra, assinatura ou despesa e use "Anexar arquivo".</p>
       ${recibos.map((r) => `<a class="row" href="/api/anexos_lancamento/${r.id}?download=1" style="text-decoration:none;color:inherit">
        <div class="badge" style="background:var(--color-neutral-700)">${icon("paperclip", { size: 18, color: "#fff" })}</div>
        <div style="flex:1;min-width:0">
          <div style="font:600 14px var(--font-body);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(r.descricao)}</div>
          <div style="font-size:11.5px;color:var(--color-neutral-600);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${MESES[r.mes_ordem - 1]}/${r.mes_ano} · ${ROTULO_TIPO[r.tipo] || r.tipo} · ${escapeHtml(r.nome || "arquivo")}</div>
        </div>
        <div class="privacy-value" style="font:700 14px var(--font-heading);flex:none">${fmtBRL(r.valor)}</div>
      </a>`).join("")}`
    : emptyState("paperclip", `Nenhum recibo anexado em ${ano}`,
        `<span class="text-muted" style="font-size:12px">Abra uma compra, assinatura ou despesa e use "Anexar arquivo".</span>`);
}
