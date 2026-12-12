// Arquivos presos a um lançamento — NF-e emitida, recibo de ferramenta (Claude,
// Adobe), comprovante. Um bloco só, encaixado nos modais de edição de Entradas,
// Pagamentos, Cartão e Assinaturas (rotas /api/lancamentos/<id>/anexos em app.py).
import { get, postForm, del } from "./api.js";
import { escapeHtml } from "./format.js";
import { toast } from "./ui.js";

export function anexosLancamentoHtml(rotulo = "NF-e / recibos") {
  return `<div class="field" style="margin-bottom:10px"><label>${rotulo}</label>
    <div data-anx-lista style="font-size:13px"></div>
    <label class="btn btn-secondary" style="margin-top:6px;display:inline-block;cursor:pointer">Anexar arquivo
      <input type="file" data-anx-input hidden multiple accept=".pdf,.xml,image/*">
    </label>
  </div>`;
}

// Um POST por arquivo (a rota recebe um só); para no primeiro erro.
export async function enviarAnexos(lancId, arquivos) {
  for (const f of arquivos) {
    const fd = new FormData();
    fd.append("file", f);
    await postForm(`/api/lancamentos/${lancId}/anexos`, fd);
  }
}

export function bindAnexosLancamento(el, lancId) {
  const lista = el.querySelector("[data-anx-lista]");
  const input = el.querySelector("[data-anx-input]");
  if (!lista || !lancId) return;

  const pintar = async () => {
    const anexos = await get(`/api/lancamentos/${lancId}/anexos`).catch(() => []);
    lista.innerHTML = anexos.length
      ? anexos.map((a) => `<div style="display:flex;align-items:center;gap:8px;padding:3px 0">
          <a href="/api/anexos_lancamento/${a.id}?download=1" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(a.nome || "arquivo")}</a>
          <button type="button" class="btn btn-icon" data-anx-del="${a.id}" title="Remover" style="border:none;background:none;padding:0">✕</button>
        </div>`).join("")
      : `<span class="text-muted">Nenhum arquivo.</span>`;
    lista.querySelectorAll("[data-anx-del]").forEach((b) => b.addEventListener("click", async () => {
      try { await del(`/api/anexos_lancamento/${b.dataset.anxDel}`); pintar(); }
      catch (e) { toast(e.message, true); }
    }));
  };

  input.addEventListener("change", async () => {
    const arquivos = [...input.files];
    if (!arquivos.length) return;
    try {
      await enviarAnexos(lancId, arquivos);
      toast(arquivos.length > 1 ? `${arquivos.length} arquivos anexados` : "Anexado");
    } catch (e) { toast(e.message, true); }
    input.value = "";
    pintar();
  });
  pintar();
}
