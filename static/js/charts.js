// SVG chart math — ported verbatim (with small zero/one-point guards added,
// since real data isn't guaranteed to always have 5+ points like the mockup's
// static demo data) from the mockup's own <script data-dc-script> block in
// project/Muquirana.dc.html (renderVals(): donut/linePoints).

// `gap` abre uma folga entre as fatias (em unidades do viewBox). Sem ela, dois
// grupos de cor parecida encostam e leem como uma fatia só. Opcional pra não
// mudar o donut do Dashboard, que é menor e não comporta folga.
export function donut(items, r, cx, cy, gap = 0) {
  const circ = 2 * Math.PI * r;
  let acc = 0;
  return items.map((it) => {
    const bruto = (it.pct / 100) * circ;
    // Fatia muito fina não pode ficar negativa ao descontar a folga.
    const len = gap > 0 ? Math.max(bruto - gap, 1) : bruto;
    const seg = {
      ...it,
      dasharray: `${len.toFixed(2)} ${(circ - len).toFixed(2)}`,
      dashoffset: (-(acc / 100) * circ).toFixed(2),
    };
    acc += it.pct;
    return seg;
  });
}

export function linePoints(values, min, max, w, h, pad) {
  const n = values.length;
  const range = max - min || 1;
  if (n === 0) return [];
  if (n === 1) {
    const y = h - pad - ((values[0] - min) / range) * (h - 2 * pad);
    return [{ x: +(w / 2).toFixed(1), y: +y.toFixed(1) }];
  }
  return values.map((v, i) => {
    const x = pad + (i * (w - 2 * pad)) / (n - 1);
    const y = h - pad - ((v - min) / range) * (h - 2 * pad);
    return { x: +x.toFixed(1), y: +y.toFixed(1) };
  });
}

export function toPolylineStr(pts) {
  return pts.map((p) => `${p.x},${p.y}`).join(" ");
}

export function toAreaStr(pts, w, pad, h) {
  if (!pts.length) return "";
  return `${toPolylineStr(pts)} ${(w - pad).toFixed(1)},${(h - pad).toFixed(1)} ${pad.toFixed(1)},${(h - pad).toFixed(1)}`;
}

// Curva suave (Catmull-Rom) que passa em cima de cada ponto [x, y]; devolve o `d` do <path>.
export function curvaPath(p) {
  let d = `M${p[0][0]} ${p[0][1]}`;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i - 1] || p[i], b = p[i], c = p[i + 1], e = p[i + 2] || c;
    d += ` C${b[0] + (c[0] - a[0]) / 6} ${b[1] + (c[1] - a[1]) / 6} ${c[0] - (e[0] - b[0]) / 6} ${c[1] - (e[1] - b[1]) / 6} ${c[0]} ${c[1]}`;
  }
  return d;
}
