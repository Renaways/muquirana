// Thin fetch wrapper for the existing Flask /api/* JSON contract (app.py) — no
// changes to that contract, this just centralizes error handling.

export async function api(path, opts = {}) {
  const isForm = opts.body instanceof FormData;
  const headers = isForm ? undefined : { "Content-Type": "application/json", ...(opts.headers || {}) };
  const res = await fetch(path, { ...opts, headers, credentials: "same-origin" });
  if (res.status === 401 || (res.redirected && res.url.includes("/login"))) {
    location.href = "/login";
    throw new Error("sessão expirada");
  }
  // 423 = a tranca do PIN caiu no servidor (outra aba recarregou a casca, ou o
  // véu desta foi removido à mão). Quem sobe o véu é pin.js, ouvindo o evento —
  // ele importa este módulo, então importá-lo daqui seria ciclo.
  if (res.status === 423) {
    window.dispatchEvent(new CustomEvent("cf:pin-trancado"));
    throw new Error("PIN necessário");
  }
  const ct = res.headers.get("content-type") || "";
  let data = null;
  if (ct.includes("application/json")) {
    data = await res.json().catch(() => null);
  }
  if (!res.ok) {
    const msg = (data && (data.error || data.erro)) || `erro ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

export const get = (path) => api(path);
export const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body ?? {}) });
export const put = (path, body) => api(path, { method: "PUT", body: JSON.stringify(body ?? {}) });
export const del = (path, body) => api(path, { method: "DELETE", ...(body ? { body: JSON.stringify(body) } : {}) });
export const postForm = (path, formData) => api(path, { method: "POST", body: formData });
