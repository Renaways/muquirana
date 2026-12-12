// Contas do simulador "Compra no Paraguai" (a tela é simulador-paraguai.js).
// Módulo PURO — sem DOM, sem fetch — pelo mesmo motivo do investimentos-calc.js:
// dá pra conferir as contas fora do navegador (`node` importando este arquivo).
//
// Regras da Receita, conferidas em set/2026 no Guia do Viajante:
// - cota da bagagem por VIAJANTE, a cada 30 dias: US$ 1.000 chegando por via
//   aérea, US$ 500 por via terrestre. É INDIVIDUAL E INTRANSFERÍVEL: duas pessoas
//   não somam cotas pra trazer um bem só — um PS5 de US$ 750 de carro paga
//   imposto sobre US$ 250 mesmo com duas pessoas no carro. Por isso cada unidade
//   vai pra bagagem de UMA pessoa (`distribuirBagagem`), e o imposto é por pessoa;
// - free shop com limite PRÓPRIO, também por pessoa e separado da cota da
//   bagagem: US$ 1.000 no desembarque do aeroporto, US$ 500 nas lojas francas de
//   fronteira (o free shop do lado brasileiro, em Foz). A loja não vende acima
//   dele — não existe "excedente com imposto" no free shop;
// - o que passa da cota da bagagem paga 50% sobre o excedente, em dólar;
//   não declarar e ser pego soma multa de 50% do imposto;
// - limites de quantidade da bagagem (por viajante): via aérea, até 20 unidades
//   no total, no máximo 3 idênticas acima de US$ 10 e 10 idênticas abaixo; via
//   terrestre, até 10 unidades acima de US$ 5 (3 idênticas) e 20 abaixo (10
//   idênticas);
// - bebida alcoólica tem limite PRÓPRIO, fora da conta de unidades acima: na
//   bagagem, 12 litros por viajante (qualquer via); no free shop do aeroporto,
//   24 unidades com no máximo 12 por tipo; na loja franca de fronteira, 12 litros
//   a cada 30 dias (IN RFB 2.075/2022).
//
// A cota NÃO depende de como se chega em Foz, e sim de por onde a compra ENTRA
// no Brasil: quem voa até Foz, atravessa a ponte e volta num voo que sai de Foz
// entrou pela ponte — cota terrestre, US$ 500. A cota aérea de US$ 1.000 (e o
// free shop de desembarque) só vale voltando num voo INTERNACIONAL que sai do
// Paraguai (Ciudad del Este → Guarulhos, p.ex.). Por isso o modo avião tem as
// duas variantes e a `via` sai daí, não do meio de transporte.
//
// Mudou a regra? É só aqui.

export const REGRAS = {
  cota: { aereo: 1000, terrestre: 500 },
  freeShop: { aereo: 1000, terrestre: 500 },
  aliquota: 0.5,
  multa: 0.5,
  quantidade: {
    aereo: { corte: 10, caros: { total: 20, identicos: 3 }, baratos: { total: 20, identicos: 10 } },
    terrestre: { corte: 5, caros: { total: 10, identicos: 3 }, baratos: { total: 20, identicos: 10 } },
  },
  // Por viajante. `porTipo`: o simulador trata cada item como um tipo — duas
  // linhas de whisky contam como dois tipos, e a tela avisa disso.
  bebida: {
    bagagemLitros: 12,
    freeShop: { aereo: { unidades: 24, porTipo: 12 }, terrestre: { litros: 12 } },
  },
};

// Valores médios pro que a pessoa não preencher (campo vazio = usar isto). São
// referências de set/2026, com a fonte ao lado — a tela diz que são médias.
export const REFERENCIAS = {
  gasolinaLitro: 6.52,          // média nacional ANP, set/2026
  consumoKmL: 12,               // carro de passeio na estrada — estimativa
  onibusPorKm: 0.30,            // R$/km por trecho: SP–Foz (1.050 km) sai R$ 300–340
  aviaoDomesticoTrecho: 776.87, // tarifa média doméstica ANAC, ago/2026 (por trecho)
  aviaoInternacionalIdaVolta: 1800, // GRU–AGT: a partir de R$ 1.540 (LATAM) — aproximado
  uberAeroportoFozTrecho: 38,   // UberX aeroporto IGU ↔ centro, média de 12 meses
  travessiaPessoaIdaVolta: 30,  // ônibus Foz ↔ Ciudad del Este, R$ 10–20 por trecho
  transladoAgtIdaVolta: 300,    // táxi aeroporto de Ciudad del Este ↔ centro (26 km) — estimativa, sem fonte confiável
};

// "eletronico" segue as regras de "geral" (é só etiqueta pra tela avisar de
// garantia, Anatel e bateria no avião); "bebida" tem limite próprio de litros/unidades.
export const CATEGORIAS = { geral: "Geral", eletronico: "Eletrônico", bebida: "Bebida" };

// Acima disto a divisão Paraguai × free shop deixa de ser por força bruta e vira
// gulosa. Cada combinação agora distribui as unidades entre os viajantes, então
// o teto é mais baixo que o de antes; um combo de verdade (meia dúzia de itens,
// uma ou duas unidades cada) fica muito abaixo.
const LIMITE_EXAUSTIVO = 5000;

// Item utilizável = tem preço no Brasil (senão não há o que comparar) e pelo
// menos um preço lá fora. Os outros aparecem na tela como "falta preço".
export function itemValido(it) {
  return it.qtd > 0 && it.brasil > 0 && (it.py > 0 || it.fs > 0);
}

// Parcelado sem juros no Brasil, trazido a valor de hoje. O dinheiro que não saiu
// continua rendendo `taxaMes` (fração ao mês) até cada parcela vencer. A primeira
// parcela conta como paga junto com a compra no Paraguai (k = 0): as duas caem
// na mesma fatura, e é essa a comparação justa — descontar a partir de k = 1
// daria ao parcelado um mês de rendimento que o à vista no cartão também tem.
export function fatorValorPresente(parcelas, taxaMes) {
  const n = Math.max(1, Math.floor(parcelas || 1));
  if (n === 1 || !(taxaMes > 0)) return 1;
  let soma = 0;
  for (let k = 0; k < n; k++) soma += Math.pow(1 + taxaMes, -k);
  return soma / n;
}

// Carro: combustível de ida e volta + pedágio/estacionamento. `km` é só a ida.
export function custoCarro({ km, consumo, litro, pedagio }) {
  const combustivel = km > 0 && consumo > 0 && litro > 0 ? (2 * km / consumo) * litro : 0;
  return { combustivel, pedagio: pedagio || 0, total: combustivel + (pedagio || 0) };
}

// ctx: { dolar, iof (em %), pessoas, cambioFs, cambioLf, taxaMes }
//   cambioFs/cambioLf: R$ por US$ do free shop do aeroporto e da loja franca de
//   fronteira (cada loja cobra em real pelo câmbio dela); 0 = usar dólar + IOF.
//   taxaMes: rendimento do dinheiro parado, pra trazer o parcelado a valor de hoje.
// modo: { via: "aereo"|"terrestre", porPessoa, usaFs, voo,
//         custos: { transporte, translado, hospedagem, consumo, mala } }
//   `via` é por onde a compra ENTRA no Brasil (decide cota e free shop); `voo`
//   é se há avião no caminho (decide as dicas de mala) — avião até Foz é
//   `voo: true` com `via: "terrestre"`. `translado` é o total do grupo.
// itens: os do combo (já filtrados por `on` e `itemValido`); cada um pode ter
//   `parcelas` (Brasil) e, se bebida, `litros`.
// opts.marginal = false pula a conta marginal por item (quem chama em laço, como
// o comboIdeal, não precisa dela e pagaria uma simulação a mais por item).
export function simularModo(modo, itensEntrada, ctx, opts = {}) {
  const n = Math.max(1, ctx.pessoas || 1);
  const fatorPy = ctx.dolar * (1 + (ctx.iof || 0) / 100); // R$ por US$ pago lá
  const cambioLoja = modo.via === "aereo" ? ctx.cambioFs : ctx.cambioLf;
  const fatorFs = cambioLoja > 0 ? cambioLoja : fatorPy;
  const cotaPessoa = REGRAS.cota[modo.via];
  const limiteFsPessoa = modo.usaFs ? REGRAS.freeShop[modo.via] : 0;

  // Preço de Brasil "de hoje" por unidade: é ele que entra em toda comparação.
  const itens = itensEntrada.map((it) => ({ ...it, brasilUn: it.brasil * fatorValorPresente(it.parcelas, ctx.taxaMes) }));

  const c = modo.custos;
  const transporte = (c.transporte || 0) * (modo.porPessoa ? n : 1);
  const viagem = transporte + (c.translado || 0) + (c.hospedagem || 0) + (c.consumo || 0) + (c.mala || 0);

  const p = { n, via: modo.via, cotaPessoa, limiteFsPessoa, fatorPy, fatorFs, dolar: ctx.dolar, usaFs: modo.usaFs };
  const aloc = alocar(itens, p);
  const pyUsd = aloc.viajantes.reduce((s, v) => s + v.pyUsd, 0);
  const fsUsd = aloc.viajantes.reduce((s, v) => s + v.fsUsd, 0);
  const excedente = aloc.viajantes.reduce((s, v) => s + v.excedente, 0);
  const imposto = excedente * REGRAS.aliquota * ctx.dolar;

  // Por item: o que é dele direto, mais a parte do imposto (rateado DENTRO da
  // bagagem de cada pessoa, pelo peso em US$ — é sobre esse valor que o imposto
  // dela incide) e a parte da viagem (pelo peso no que se gastou trazendo; item
  // que ficou no Brasil não carrega viagem).
  const impostoPorItem = itens.map(() => 0);
  for (const v of aloc.viajantes) {
    if (!(v.excedente > 0)) continue;
    const impostoV = v.excedente * REGRAS.aliquota * ctx.dolar;
    for (const u of v.py) impostoPorItem[u.i] += impostoV * u.usd / v.pyUsd;
  }
  const linhas = itens.map((it, i) => {
    const a = aloc.porItem[i];
    return {
      item: it, qPy: a.py, qFs: a.fs, qBr: a.br,
      custoPy: a.py * it.py * fatorPy, custoFs: a.fs * it.fs * fatorFs, custoBr: a.br * it.brasilUn,
      imposto: impostoPorItem[i],
    };
  });
  const trazidoSemViagem = linhas.reduce((s, l) => s + l.custoPy + l.custoFs + l.imposto, 0);
  for (const l of linhas) {
    const peso = l.custoPy + l.custoFs + l.imposto;
    l.viagem = trazidoSemViagem > 0 ? viagem * peso / trazidoSemViagem : 0;
    l.total = l.custoPy + l.custoFs + l.custoBr + l.imposto + l.viagem;
    l.brasilRef = l.item.brasilUn * l.item.qtd;
    l.brasilNominal = l.item.brasil * l.item.qtd;
    l.economia = l.brasilRef - l.total;
  }

  const custoPy = linhas.reduce((s, l) => s + l.custoPy, 0);
  const custoFs = linhas.reduce((s, l) => s + l.custoFs, 0);
  const custoBr = linhas.reduce((s, l) => s + l.custoBr, 0);
  const brasil = linhas.reduce((s, l) => s + l.brasilRef, 0);
  const brasilNominal = linhas.reduce((s, l) => s + l.brasilNominal, 0);
  const total = custoPy + custoFs + custoBr + imposto + viagem;

  // MARGINAL: quanto o combo inteiro fica mais barato por este item estar nele
  // (contra comprá-lo no Brasil), com a viagem acontecendo de qualquer jeito. É
  // ISTO que decide se o item vale entrar — e não a economia rateada acima, que
  // divide o imposto pela média: um item que cai acima da cota paga os 50%
  // INTEIROS na margem, mesmo levando só uma fatia proporcional no rateio.
  if (opts.marginal !== false) {
    for (let i = 0; i < linhas.length; i++) {
      const sem = simularModo(modo, itensEntrada.filter((_, j) => j !== i), ctx, { marginal: false });
      linhas[i].marginal = sem.total + linhas[i].brasilRef - total;
    }
  }

  // "A viagem se dissolve": o desconto médio do que foi trazido (antes da
  // viagem) e o volume de compra, em preço de Brasil, a partir do qual esse
  // desconto paga a viagem.
  const brasilTrazido = linhas.reduce((s, l) => s + l.item.brasilUn * (l.qPy + l.qFs), 0);
  const desconto = brasilTrazido > 0 ? (brasilTrazido - trazidoSemViagem) / brasilTrazido : 0;
  const empate = desconto > 0 ? viagem / desconto : null;

  return {
    linhas, viajantes: aloc.viajantes, pessoas: n,
    pyUsd, fsUsd, cotaPessoa, limiteFsPessoa,
    cota: cotaPessoa * n, limiteFs: limiteFsPessoa * n,
    excedente, imposto,
    custoPy, custoFs, custoBr, transporte, viagem, total, brasil, brasilNominal, brasilTrazido,
    economia: brasil - total,
    multa: imposto * REGRAS.multa,
    desconto, empate,
    viagemPct: total > 0 ? viagem / total : 0,
    // Quanto custa, em R$, cada US$ de compra dentro e acima da cota — é o que
    // explica por que um item a mais pode deixar de compensar.
    fatorPy, fatorAcima: fatorPy + REGRAS.aliquota * ctx.dolar, fatorFs,
    avisos: [...avisosBagagem(modo.via, aloc.viajantes, itens), ...avisosBebida(modo.via, linhas, n)],
    dicas: modo.voo ? dicasVoo(linhas, c.mala || 0, modo.via) : [],
  };
}

// ── divisão das unidades ─────────────────────────────────────────────────────

// Bagagem: cada unidade vai pra UMA pessoa. Duas coisas decidem pra quem, nesta
// ordem:
// 1. os limites de QUANTIDADE da bagagem daquela pessoa (idênticos, total de
//    unidades, litros de bebida) — é regra, não otimização: passar deles não é
//    "pagar mais imposto", é a mercadoria deixar de ser bagagem. Por isso vale
//    mesmo quando custa excedente: 4 controles iguais em 2 pessoas viram 2 + 2,
//    ainda que 4 coubessem na cota de uma;
// 2. a soma dos excedentes (Σ max(0, carga − cota)), do maior pro menor: se a
//    unidade cabe inteira em alguém, vai pra quem fica com MENOS folga depois
//    (best fit — guarda as folgas grandes pros itens grandes que ainda vêm); se
//    não cabe em ninguém, vai pra quem tem MAIS folga, que cobre o máximo dela
//    com cota (os que vêm depois são menores e não cobririam mais que isso).
// É heurística, não força bruta: com dois viajantes e um combo normal, bate com
// o ótimo. Quando ninguém tem espaço nas regras, a unidade vai assim mesmo e o
// aviso sai por pessoa (avisosBagagem).
function distribuirBagagem(unidades, n, cota, via) {
  const q = REGRAS.quantidade[via];
  const pessoas = Array.from({ length: n }, () => ({ carga: 0, py: [], porItem: new Map(), caros: 0, baratos: 0, litros: 0 }));
  const cabeNaRegra = (p, u) => {
    if (u.bebida) return !(u.litros > 0) || p.litros + u.litros <= REGRAS.bebida.bagagemLitros + 1e-9;
    const lim = u.caro ? q.caros : q.baratos;
    return (p.porItem.get(u.i) || 0) < lim.identicos && (u.caro ? p.caros : p.baratos) < lim.total;
  };
  const escolher = (candidatas, u) => {
    let alvo = null;
    for (const p of candidatas) {
      const folga = cota - p.carga;
      if (folga + 1e-9 < u.usd) continue;
      if (!alvo || folga < cota - alvo.carga - 1e-9) alvo = p;
    }
    if (alvo) return alvo;
    for (const p of candidatas) if (!alvo || cota - p.carga > cota - alvo.carga + 1e-9) alvo = p;
    return alvo;
  };
  for (const u of unidades) {
    const dentro = pessoas.filter((p) => cabeNaRegra(p, u));
    const alvo = escolher(dentro.length ? dentro : pessoas, u);
    alvo.carga += u.usd;
    alvo.py.push(u);
    alvo.porItem.set(u.i, (alvo.porItem.get(u.i) || 0) + 1);
    if (u.bebida) alvo.litros += u.litros || 0;
    else if (u.caro) alvo.caros++; else alvo.baratos++;
  }
  return pessoas;
}

// Free shop: cada unidade cabe inteira no limite de alguém, ou a combinação não
// vale (a loja não vende acima do limite). Best fit decrescente; devolve null
// quando não coube.
function distribuirFreeShop(unidades, n, limite) {
  const pessoas = Array.from({ length: n }, () => ({ carga: 0, fs: [] }));
  for (const u of unidades) {
    let alvo = null;
    for (const p of pessoas) {
      const folga = limite - p.carga;
      if (folga + 1e-9 < u.usd) continue;
      if (!alvo || folga < limite - alvo.carga) alvo = p;
    }
    if (!alvo) return null;
    alvo.carga += u.usd;
    alvo.fs.push(u);
  }
  return pessoas;
}

// Divide as unidades de cada item entre Paraguai, free shop e Brasil (Brasil só
// quando o item não tem preço em lugar nenhum que este modo alcança — ou quando
// só existe no free shop e não coube) e entre os viajantes. Minimiza o custo em
// reais. A busca é sobre QUANTAS unidades de cada item vão pro free shop; pra
// cada escolha, as unidades são distribuídas entre as pessoas e o custo sai com
// o imposto de cada uma.
function alocar(itens, p) {
  const podeFs = itens.map((it) => p.usaFs && it.fs > 0 && it.fs <= p.limiteFsPessoa + 1e-9);
  const corte = REGRAS.quantidade[p.via].corte;
  const unidadePy = itens.map((it, i) => ({
    i, usd: it.py, bebida: it.categoria === "bebida", litros: it.litros || 0, caro: it.py > corte,
  }));

  const avaliar = (nFs) => {
    const unPy = [], unFs = [];
    let br = 0;
    itens.forEach((it, i) => {
      for (let k = 0; k < nFs[i]; k++) unFs.push({ i, usd: it.fs });
      const resto = it.qtd - nFs[i];
      if (it.py > 0) for (let k = 0; k < resto; k++) unPy.push(unidadePy[i]);
      else br += resto * it.brasilUn;
    });
    unFs.sort((a, b) => b.usd - a.usd || a.i - b.i);
    const fs = distribuirFreeShop(unFs, p.n, p.limiteFsPessoa);
    if (!fs) return null;
    unPy.sort((a, b) => b.usd - a.usd || a.i - b.i);
    const py = distribuirBagagem(unPy, p.n, p.cotaPessoa, p.via);
    const pyUsd = py.reduce((s, x) => s + x.carga, 0);
    const fsUsd = fs.reduce((s, x) => s + x.carga, 0);
    const excedente = py.reduce((s, x) => s + Math.max(0, x.carga - p.cotaPessoa), 0);
    const custo = pyUsd * p.fatorPy + fsUsd * p.fatorFs + br + excedente * REGRAS.aliquota * p.dolar;
    return { custo, py, fs };
  };
  const custoDe = (nFs) => avaliar(nFs)?.custo ?? Infinity;

  let combinacoes = 1;
  for (let i = 0; i < itens.length; i++) if (podeFs[i]) combinacoes *= itens[i].qtd + 1;

  let melhor = itens.map(() => 0);
  if (combinacoes <= LIMITE_EXAUSTIVO) {
    let melhorCusto = custoDe(melhor);
    const atual = itens.map(() => 0);
    const idx = itens.map((_, i) => i).filter((i) => podeFs[i]);
    const rec = (k) => {
      if (k === idx.length) {
        const c = custoDe(atual);
        if (c < melhorCusto - 1e-9) { melhorCusto = c; melhor = atual.slice(); }
        return;
      }
      const i = idx[k];
      for (let q = 0; q <= itens[i].qtd; q++) { atual[i] = q; rec(k + 1); }
      atual[i] = 0;
    };
    rec(0);
  } else {
    // Guloso: move uma unidade por vez pro free shop enquanto isso baixar o custo.
    let c = custoDe(melhor);
    for (;;) {
      let passo = null;
      for (let i = 0; i < itens.length; i++) {
        if (!podeFs[i] || melhor[i] >= itens[i].qtd) continue;
        melhor[i]++;
        const c2 = custoDe(melhor);
        melhor[i]--;
        if (c2 < c - 1e-9 && (!passo || c2 < passo.c)) passo = { i, c: c2 };
      }
      if (!passo) break;
      melhor[passo.i]++;
      c = passo.c;
    }
  }

  const final = avaliar(melhor);
  const viajantes = final.py.map((x, k) => {
    const fsP = final.fs[k];
    return {
      pyUsd: x.carga, fsUsd: fsP.carga,
      excedente: Math.max(0, x.carga - p.cotaPessoa),
      py: x.py, fs: fsP.fs,
    };
  });
  const porItem = itens.map((it, i) => {
    const fs = melhor[i];
    const resto = it.qtd - fs;
    return it.py > 0 ? { fs, py: resto, br: 0 } : { fs, py: 0, br: resto };
  });
  return { porItem, viajantes };
}

// ── avisos e dicas ───────────────────────────────────────────────────────────

// Limites da BAGAGEM, conferidos na bagagem de CADA pessoa (a distribuição já
// tenta respeitá-los; se sobrar aviso, é porque não havia como). O free shop
// tem limites próprios, em avisosBebida.
function avisosBagagem(via, viajantes, itens) {
  const q = REGRAS.quantidade[via];
  const avisos = [];
  viajantes.forEach((v, k) => {
    const quem = viajantes.length > 1 ? `Pessoa ${k + 1}: ` : "";
    const porItem = new Map();
    let caros = 0, baratos = 0, litros = 0;
    for (const u of v.py) {
      porItem.set(u.i, (porItem.get(u.i) || 0) + 1);
      if (u.bebida) litros += u.litros || 0;
      else if (u.caro) caros++; else baratos++;
    }
    for (const [i, qtd] of porItem) {
      const it = itens[i];
      if (it.categoria === "bebida") continue;
      const caro = it.py > q.corte;
      const lim = caro ? q.caros : q.baratos;
      if (qtd > lim.identicos) avisos.push(`${quem}${it.nome || "Item"} — ${qtd} unidades idênticas na bagagem; o limite é ${lim.identicos} por pessoa (itens ${caro ? "acima" : "abaixo"} de US$ ${q.corte}).`);
    }
    if (caros > q.caros.total) avisos.push(`${quem}${caros} unidades acima de US$ ${q.corte} na bagagem; o limite é ${q.caros.total} por pessoa.`);
    if (baratos > q.baratos.total) avisos.push(`${quem}${baratos} unidades abaixo de US$ ${q.corte} na bagagem; o limite é ${q.baratos.total} por pessoa.`);
    if (litros > REGRAS.bebida.bagagemLitros + 1e-9) avisos.push(`${quem}${litrosTxt(litros)} L de bebida na bagagem; o limite é ${REGRAS.bebida.bagagemLitros} L por pessoa.`);
  });
  return avisos;
}

const litrosTxt = (v) => v.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

// Bebida no FREE SHOP: unidades (aeroporto) ou litros (fronteira), contra o
// limite somado das pessoas — a loja confere no caixa, por documento. Os litros
// da bagagem são por pessoa, em avisosBagagem. Sem o volume da garrafa não dá pra conferir litro — vira aviso
// próprio em vez de supor 1 L e errar pros dois lados.
function avisosBebida(via, linhas, n) {
  const b = REGRAS.bebida;
  const bebidas = linhas.filter((l) => l.item.categoria === "bebida");
  const avisos = [];
  const semVolume = bebidas.filter((l) => (l.qPy || (via === "terrestre" && l.qFs)) && !(l.item.litros > 0));
  if (semVolume.length) {
    avisos.push(`Informe o volume de ${semVolume.map((l) => l.item.nome || "bebida").join(", ")} pra conferir o limite de litros.`);
  }
  const fs = b.freeShop[via];
  if (fs.unidades) {
    const un = bebidas.reduce((s, l) => s + l.qFs, 0);
    if (un > fs.unidades * n) avisos.push(`Bebida no free shop: ${un} unidades — o limite é ${fs.unidades * n} (${fs.unidades} por pessoa).`);
    for (const l of bebidas) {
      if (l.qFs > fs.porTipo * n) avisos.push(`${l.item.nome || "Bebida"} no free shop: ${l.qFs} unidades — o limite é ${fs.porTipo * n} do mesmo tipo (${fs.porTipo} por pessoa).`);
    }
  } else {
    const litrosFs = bebidas.reduce((s, l) => s + l.qFs * (l.item.litros || 0), 0);
    if (litrosFs > fs.litros * n + 1e-9) avisos.push(`Bebida na loja franca: ${litrosTxt(litrosFs)} L — o limite é ${fs.litros * n} L (${fs.litros} L por pessoa, a cada 30 dias).`);
  }
  return avisos;
}

// Avião: o que muda na mala. Embarca tudo que foi comprado ANTES do voo de
// volta: o que veio do Paraguai sempre; o da loja franca de Foz também, quando o
// voo sai de Foz (`via` terrestre). O free shop do DESEMBARQUE fica depois do
// voo internacional — o que se compra lá não embarca.
function dicasVoo(linhas, mala, via) {
  const dicas = [];
  const embarca = (l) => l.qPy > 0 || (via === "terrestre" && l.qFs > 0);
  if (linhas.some((l) => l.item.categoria === "bebida" && embarca(l))) {
    dicas.push(`Bebida vai na mala despachada — líquido acima de 100 ml não passa na bagagem de mão${mala > 0 ? "" : ", e a mala despachada ainda não está nos custos"}.`);
  }
  if (linhas.some((l) => l.item.categoria === "eletronico" && embarca(l))) {
    dicas.push("Bateria de lítio (drone, câmera, notebook, power bank) vai só na bagagem de mão: até 100 Wh livre, de 100 a 160 Wh com autorização da companhia, acima de 160 Wh não embarca.");
  }
  return dicas;
}

// ── combo ideal ──────────────────────────────────────────────────────────────

// Combo ideal: tira do combo, um por vez, o item cuja saída mais baixa o custo
// total (comprando-o no Brasil), até nenhuma saída ajudar. Guloso por item
// inteiro — reduzir quantidade fica pra quem está olhando a tela. Roda pra cada
// modo e devolve o melhor; `remover` são índices em `itens`.
export function comboIdeal(modos, itens, ctx) {
  const brasilHoje = (it) => it.brasil * fatorValorPresente(it.parcelas, ctx.taxaMes) * it.qtd;
  let melhor = null;
  for (const modo of modos) {
    let ficam = itens.map((_, i) => i);
    const totalDe = (idx) => {
      const fora = itens.filter((_, i) => !idx.includes(i)).reduce((s, it) => s + brasilHoje(it), 0);
      return idx.length ? simularModo(modo, idx.map((i) => itens[i]), ctx, { marginal: false }).total + fora : fora;
    };
    let atual = totalDe(ficam);
    const inicial = atual;
    for (;;) {
      let passo = null;
      for (const i of ficam) {
        const sem = ficam.filter((j) => j !== i);
        const t = totalDe(sem);
        if (t < atual - 0.005 && (!passo || t < passo.t)) passo = { sem, t };
      }
      if (!passo) break;
      ficam = passo.sem;
      atual = passo.t;
    }
    const r = { modo, ficam, remover: itens.map((_, i) => i).filter((i) => !ficam.includes(i)), total: atual, inicial };
    if (!melhor || r.total < melhor.total) melhor = r;
  }
  return melhor;
}

// Quanto custa em reais cada US$ de compra — dentro da cota, acima dela (com os
// 50%) e no free shop. É o que a tela usa pra dizer "compensa se lá custar até…".
export function fatores(ctx, via) {
  const fatorPy = ctx.dolar * (1 + (ctx.iof || 0) / 100);
  const cambioLoja = via === "aereo" ? ctx.cambioFs : ctx.cambioLf;
  return { fatorPy, fatorAcima: fatorPy + REGRAS.aliquota * ctx.dolar, fatorFs: cambioLoja > 0 ? cambioLoja : fatorPy };
}
