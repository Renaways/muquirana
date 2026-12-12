// Icon set — ported from project/Icon.dc.html's per-iconName switch statement
// (same path data), returning an inline <svg> string instead of a React element.

export function icon(name, opts = {}) {
  const s = opts.size || 20;
  const c = opts.color || "currentColor";
  const sw = opts.strokeWidth || 2;
  const L = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  const C = (cx, cy, r, fill) => `<circle cx="${cx}" cy="${cy}" r="${r}" ${fill ? 'fill="currentColor" stroke="none"' : ""}/>`;
  const P = (points) => `<polyline points="${points}"/>`;
  const R = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  const D = (d, fill) => `<path d="${d}" ${fill ? 'fill="currentColor" stroke="none"' : ""}/>`;
  const PG = (points) => `<polygon points="${points}"/>`;

  let body;
  switch (name) {
    case "home": body = D("M4 11l8-7 8 7") + D("M6 10v9h5v-5h2v5h5v-9"); break;
    case "credit-card": body = R(3, 6, 18, 13) + L(3, 10, 21, 10); break;
    case "calendar": body = R(4, 5, 16, 16) + L(4, 10, 20, 10) + L(8, 3, 8, 7) + L(16, 3, 16, 7); break;
    case "repeat": body = D("M4 8h13") + P("14,4 17,8 14,12") + D("M20 16H7") + P("10,20 7,16 10,12"); break;
    // Os três da Compra no Paraguai (simulador-paraguai.js): "car" já existia.
    case "bus": body = D("M6 4h12a2 2 0 0 1 2 2v11H4V6a2 2 0 0 1 2-2z") + L(4, 11, 20, 11) + L(12, 4, 12, 11) + C(8, 19, 1.6) + C(16, 19, 1.6); break;
    case "plane": body = D("M17.8 19.2L16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"); break;
    case "calculator": body = R(5, 3, 14, 18) + R(8, 6, 8, 4) + C(9, 14, 0.9, true) + C(12, 14, 0.9, true) + C(15, 14, 0.9, true) + C(9, 17.5, 0.9, true) + C(12, 17.5, 0.9, true) + C(15, 17.5, 0.9, true); break;
    case "trending-up": body = P("4,17 10,11 13,14 20,6") + P("14,6 20,6 20,12"); break;
    case "sliders": body = L(5, 4, 5, 20) + C(5, 9, 2.5) + L(12, 4, 12, 20) + C(12, 15, 2.5) + L(19, 4, 19, 20) + C(19, 7, 2.5); break;
    case "settings": body = C(12, 12, 3) + D("M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"); break;
    // Engrenagem de verdade (Configurações). Diferente de "settings" acima, que é
    // um disco com raios saindo — de perto lê como sol, não como engrenagem. Aqui
    // os dentes são traços radiais curtos por fora do anel: com stroke-linecap
    // redondo, oito deles em volta de um anel leem como dente em qualquer tamanho,
    // sem precisar de um path de contorno serrilhado (ilegível abaixo de 20px).
    case "gear": {
      const dentes = [0, 45, 90, 135, 180, 225, 270, 315].map((graus) => {
        const rad = (graus * Math.PI) / 180;
        const em = (r) => [+(12 + r * Math.cos(rad)).toFixed(2), +(12 + r * Math.sin(rad)).toFixed(2)];
        const [x1, y1] = em(6.4);
        const [x2, y2] = em(8.9);
        return L(x1, y1, x2, y2);
      }).join("");
      body = C(12, 12, 6.4) + C(12, 12, 2.6) + dentes;
      break;
    }
    case "grid": body = [6, 12, 18].flatMap((cx) => [6, 12, 18].map((cy) => C(cx, cy, 1.6))).join(""); break;
    case "chevron-right": body = P("9,5 16,12 9,19"); break;
    case "chevron-left": body = P("15,5 8,12 15,19"); break;
    case "chevron-down": body = P("6,9 12,15 18,9"); break;
    case "plus": body = L(12, 4, 12, 20) + L(4, 12, 20, 12); break;
    case "check": body = P("4,12 10,18 20,6"); break;
    case "clock": body = C(12, 12, 9) + P("12,7 12,12 16,14"); break;
    // Sino da central de notificações (topo do Dashboard): corpo + badalo.
    case "bell": body = D("M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6") + D("M13.7 20a2 2 0 0 1-3.4 0"); break;
    case "alert-triangle": body = D("M12 3l9.5 17H2.5z") + L(12, 9.5, 12, 15) + C(12, 17.8, 0.15, true); break;
    case "x": body = L(5, 5, 19, 19) + L(19, 5, 5, 19); break;
    case "arrow-up-right": body = L(6, 18, 18, 6) + P("9,6 18,6 18,15"); break;
    case "arrow-down-right": body = L(6, 6, 18, 18) + P("18,9 18,18 9,18"); break;
    case "upload": body = L(12, 4, 12, 16) + P("7,9 12,4 17,9") + L(5, 20, 19, 20); break;
    case "download": body = L(12, 4, 12, 16) + P("7,11 12,16 17,11") + L(5, 20, 19, 20); break;
    case "lock": body = R(5, 11, 14, 9) + D("M8 11V7a4 4 0 018 0v4"); break;
    case "mail": body = R(3, 5, 18, 14) + P("3,6 12,13 21,6"); break;
    case "eye": body = D("M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z") + C(12, 12, 3); break;
    case "eye-off": body = D("M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z") + C(12, 12, 3) + L(3, 3, 21, 21); break;
    case "landmark": body = L(4, 20, 20, 20) + L(6, 20, 6, 11) + L(12, 20, 12, 11) + L(18, 20, 18, 11) + PG("4,9 12,4 20,9"); break;
    case "wallet": body = R(3, 7, 18, 12) + D("M3 10h18") + C(16, 14, 1.2, true); break;
    case "zap": body = PG("13,2 4,14 11,14 9,22 20,10 13,10"); break;
    case "shopping-bag": body = D("M6 8h12l-1 12H7z") + D("M9 8V6a3 3 0 016 0v2"); break;
    case "car": body = D("M4 16l1.5-5A2 2 0 017.4 9.5h9.2A2 2 0 0118.5 11L20 16") + R(3, 16, 18, 4) + C(7.5, 18.5, 1.2) + C(16.5, 18.5, 1.2); break;
    case "heart-pulse": body = D("M3 12h4l2 6 4-12 2 6h6"); break;
    case "star": body = PG("12,3 15,10 22,10 16.5,14.5 18.5,21 12,17 5.5,21 7.5,14.5 2,10 9,10"); break;
    case "briefcase": body = R(3, 8, 18, 12) + D("M8 8V6a2 2 0 012-2h4a2 2 0 012 2v2"); break;
    case "arrow-down-circle": body = C(12, 12, 9) + P("8,11 12,15 16,11") + L(12, 8, 12, 15); break;
    case "building": body = R(5, 3, 14, 18) + L(5, 9, 19, 9) + L(5, 14, 19, 14) + L(10, 3, 10, 21); break;
    case "wifi": body = D("M5 12a10 10 0 0114 0") + D("M8 15a6 6 0 018 0") + C(12, 18, 1, true); break;
    case "droplet": body = D("M12 3s6 7 6 11a6 6 0 01-12 0c0-4 6-11 6-11z"); break;
    case "file-text": body = R(6, 3, 12, 18) + L(9, 8, 15, 8) + L(9, 12, 15, 12) + L(9, 16, 13, 16); break;
    case "dot": body = C(12, 12, 3, true); break;
    case "user": body = C(12, 8, 4) + D("M4 20c0-4.4 3.6-7 8-7s8 2.6 8 7"); break;
    // Not in the original Icon.dc.html set — small additions needed for CRUD
    // affordances (edit/delete/etc.) the static mockup doesn't need to show.
    case "edit": body = D("M12 20h9") + D("M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4 12.5-12.5z"); break;
    case "trash": body = L(3, 6, 21, 6) + D("M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2") + D("M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"); break;
    case "fingerprint": body =
      D("M3.5 11a8.5 8.5 0 0 1 17 0") + L(3.5, 11, 3.5, 15) + L(20.5, 11, 20.5, 14) +
      D("M7 11.5a5 5 0 0 1 10 0v6") + L(7, 11.5, 7, 20.5) +
      D("M10.5 12a1.5 1.5 0 0 1 3 0v5") + L(10.5, 12, 10.5, 18); break;
    case "key": body = C(7, 15, 4) + L(10.5, 11.5, 21, 1) + L(17, 5, 21, 1) + L(21, 5, 17, 9); break;
    // PIN de abertura (pin.js e a linha em Configurações → Conta). Cerquilha, e
    // não "key": a chave já é a da API do assistente, na mesma tela.
    case "hash": body = L(4, 9, 20, 9) + L(4, 15, 20, 15) + L(10, 3, 8, 21) + L(16, 3, 14, 21); break;
    case "backspace": body = D("M21 5H8l-5 7 5 7h13a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z") + L(17, 9, 12, 14) + L(12, 9, 17, 14); break;
    case "more": body = C(5, 12, 1.7, true) + C(12, 12, 1.7, true) + C(19, 12, 1.7, true); break;
    case "search": body = C(11, 11, 7) + L(16.2, 16.2, 21, 21); break;
    case "filter": body = PG("3,5 21,5 14,13 14,20 10,18 10,13"); break;
    // Tela num pé — "mostrar pra alguém" (modo demonstração). Um projetor seria o
    // desenho óbvio, mas abaixo de 20px vira um retângulo com um borrão na frente.
    case "monitor": body = R(3, 4, 18, 13) + L(12, 17, 12, 21) + L(8.5, 21, 15.5, 21); break;
    // Inventário (views/inventario.js): caixa fechada, vista de canto — "coisa que
    // se guarda". "briefcase" (o antigo) lia como trabalho, não como casa.
    case "box": body = D("M12 3l8 4.5v9L12 21l-8-4.5v-9z") + P("4,7.5 12,12 20,7.5") + L(12, 12, 12, 21); break;
    // Câmbio: duas moedas sobrepostas.
    case "coins": body = C(9, 9, 6) + D("M14.2 7.4A6 6 0 1 1 7.4 14.2"); break;
    case "shield": body = D("M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z") + P("9,12 11,14 15,10"); break;
    case "camera": body = D("M4 8h3l2-3h6l2 3h3v11H4z") + C(12, 13, 3.2); break;
    case "paperclip": body = D("M20.5 11.5l-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.2 3.2 0 0 1 4.5 4.5l-8.5 8.5a1.4 1.4 0 0 1-2-2l7.8-7.8"); break;
    case "layout-grid": body = R(4, 4, 6.5, 6.5) + R(13.5, 4, 6.5, 6.5) + R(4, 13.5, 6.5, 6.5) + R(13.5, 13.5, 6.5, 6.5); break;
    case "list": body = L(9, 6, 20, 6) + L(9, 12, 20, 12) + L(9, 18, 20, 18) + C(5, 6, 1, true) + C(5, 12, 1, true) + C(5, 18, 1, true); break;
    default: body = C(12, 12, 9);
  }
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}
