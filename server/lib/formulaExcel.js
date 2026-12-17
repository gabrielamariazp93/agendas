// Evaluador mínimo de fórmulas de Excel, para calcular el "Resumen Programación" de la planilla
// Minsal con sus propias fórmulas. Soporta lo que esa hoja usa: SUM, SUMIFS, ROUND, IFERROR,
// + - * / &, constantes matriciales {a;b}, referencias a celdas/rangos de la misma hoja y columnas
// completas de otras hojas ('Programación Medica'!$R:$R).
//
// El llamador entrega:
//   celda(hoja|null, ref)  -> valor de una celda (la misma hoja se evalúa en forma recursiva)
//   columna(hoja, col)     -> arreglo con los valores de una columna completa de otra hoja

const ERROR = { error: '#VALUE!' };
const esError = (v) => v && typeof v === 'object' && 'error' in v;

// ---------- Tokenizador ----------
function tokenizar(src) {
  const t = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '"') {
      let j = i + 1; let s = '';
      while (j < src.length) {
        if (src[j] === '"' && src[j + 1] === '"') { s += '"'; j += 2; continue; }
        if (src[j] === '"') break;
        s += src[j]; j += 1;
      }
      t.push({ tipo: 'str', v: s }); i = j + 1; continue;
    }
    if (ch === "'") { // 'Nombre de hoja'!
      const j = src.indexOf("'!", i + 1);
      t.push({ tipo: 'hoja', v: src.slice(i + 1, j) }); i = j + 2; continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = src.slice(i).match(/^\d*\.?\d+(?:[eE][+-]?\d+)?/);
      t.push({ tipo: 'num', v: Number(m[0]) }); i += m[0].length; continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const m = src.slice(i).match(/^[A-Za-z_$][A-Za-z0-9_.$]*/);
      const w = m[0];
      if (src[i + w.length] === '!') { t.push({ tipo: 'hoja', v: w }); i += w.length + 1; continue; }
      if (src[i + w.length] === '(') { t.push({ tipo: 'fn', v: w.toUpperCase() }); i += w.length; continue; }
      t.push({ tipo: 'ref', v: w.replace(/\$/g, '') }); i += w.length; continue;
    }
    if (ch === '<' || ch === '>' || ch === '=') {
      const m = src.slice(i).match(/^(<>|<=|>=|<|>|=)/);
      t.push({ tipo: 'op', v: m[0] }); i += m[0].length; continue;
    }
    t.push({ tipo: 'op', v: ch }); i += 1;
  }
  return t;
}

// ---------- Parser (descenso recursivo) ----------
function parsear(src) {
  const tk = tokenizar(src);
  let p = 0;
  const ver = () => tk[p];
  const tomar = (v) => { const x = tk[p]; if (v && (!x || x.v !== v)) throw new Error(`Se esperaba ${v} en ${src}`); p += 1; return x; };

  function expresion() { return comparacion(); }
  function comparacion() {
    let izq = concatenacion();
    while (ver() && ver().tipo === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(ver().v)) {
      const op = tomar().v; izq = { k: 'bin', op, a: izq, b: concatenacion() };
    }
    return izq;
  }
  function concatenacion() {
    let izq = suma();
    while (ver() && ver().v === '&') { tomar(); izq = { k: 'bin', op: '&', a: izq, b: suma() }; }
    return izq;
  }
  function suma() {
    let izq = producto();
    while (ver() && (ver().v === '+' || ver().v === '-')) { const op = tomar().v; izq = { k: 'bin', op, a: izq, b: producto() }; }
    return izq;
  }
  function producto() {
    let izq = unario();
    while (ver() && (ver().v === '*' || ver().v === '/')) { const op = tomar().v; izq = { k: 'bin', op, a: izq, b: unario() }; }
    return izq;
  }
  function unario() {
    if (ver() && (ver().v === '+' || ver().v === '-')) { const op = tomar().v; const x = unario(); return op === '-' ? { k: 'neg', x } : x; }
    return primario();
  }
  function referencia(hoja) {
    const a = tomar();
    if (a.tipo !== 'ref' && a.tipo !== 'num') throw new Error(`Referencia inválida en ${src}`);
    let desde = String(a.v);
    if (ver() && ver().v === ':') {
      tomar();
      const b = tomar();
      return { k: 'rango', hoja, desde, hasta: String(b.v) };
    }
    return { k: 'celda', hoja, ref: desde };
  }
  function primario() {
    const x = ver();
    if (!x) throw new Error(`Fórmula incompleta: ${src}`);
    if (x.tipo === 'num') { tomar(); return { k: 'lit', v: x.v }; }
    if (x.tipo === 'str') { tomar(); return { k: 'lit', v: x.v }; }
    if (x.tipo === 'hoja') { tomar(); return referencia(x.v); }
    if (x.tipo === 'ref') return referencia(null);
    if (x.tipo === 'fn') {
      tomar(); tomar('(');
      const args = [];
      if (ver() && ver().v !== ')') {
        args.push(expresion());
        while (ver() && (ver().v === ',' || ver().v === ';')) { tomar(); args.push(expresion()); }
      }
      tomar(')');
      return { k: 'fn', nombre: x.v, args };
    }
    if (x.v === '(') { tomar(); const e = expresion(); tomar(')'); return e; }
    if (x.v === '{') {
      tomar();
      const items = [];
      while (ver() && ver().v !== '}') {
        const y = tomar();
        if (y.v === ';' || y.v === ',') continue;
        if (y.v === '-') { items.push(-tomar().v); continue; }
        items.push(y.v);
      }
      tomar('}');
      return { k: 'arr', v: items };
    }
    throw new Error(`Token inesperado "${x.v}" en ${src}`);
  }
  const arbol = expresion();
  if (p < tk.length) throw new Error(`Sobra "${tk[p].v}" en ${src}`);
  return arbol;
}

// ---------- Utilidades de referencias ----------
export const colANum = (col) => [...col.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
export const numACol = (n) => { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const partir = (ref) => { const m = ref.match(/^([A-Z]+)(\d+)?$/i); return { col: m[1].toUpperCase(), fila: m[2] ? Number(m[2]) : null }; };

// ---------- Criterios de SUMIFS (como Excel: sin distinguir mayúsculas, "<>x", números) ----------
function criterio(c) {
  if (typeof c === 'number') return (v) => (typeof v === 'number' ? v === c : String(v ?? '').trim() !== '' && Number(v) === c);
  const s = String(c ?? '');
  const m = s.match(/^(<>|<=|>=|<|>|=)?(.*)$/s);
  const op = m[1] || '=';
  const val = m[2];
  const num = val.trim() !== '' && Number.isFinite(Number(val)) ? Number(val) : null;
  const txt = val.toLowerCase();
  const comodin = /[*?]/.test(val) ? new RegExp(`^${val.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'is') : null;
  const igual = (v) => {
    if (num !== null && typeof v === 'number') return v === num;
    if (v === '' || v == null) return val === '';
    if (comodin) return comodin.test(String(v));
    return String(v).toLowerCase() === txt;
  };
  if (op === '=') return igual;
  if (op === '<>') return (v) => !igual(v);
  return (v) => {
    const a = typeof v === 'number' ? v : Number(v);
    if (num === null || !Number.isFinite(a) || v === '' || v == null) return false;
    return op === '<' ? a < num : op === '>' ? a > num : op === '<=' ? a <= num : a >= num;
  };
}

const redondear = (x, n) => {
  const f = 10 ** n;
  return Math.sign(x) * Math.round(Math.abs(x) * f + 1e-9) / f;
};

/**
 * Crea un evaluador para una hoja.
 * @param celdas    { 'C5': { f } | { v } } de la hoja a evaluar
 * @param columna   (hoja, col) => arreglo de valores (columnas completas de otras hojas)
 */
export function crearEvaluador({ celdas, columna, hojaPropia = null }) {
  // Referencias a la misma hoja escritas con su nombre ('Resumen Programación'!B5).
  const propia = (hoja) => !hoja || (hojaPropia && hoja.toLowerCase() === hojaPropia.toLowerCase());
  const cache = new Map();
  const arboles = new Map();
  const enCurso = new Set();

  function valorCelda(ref) {
    if (cache.has(ref)) return cache.get(ref);
    const c = celdas[ref];
    let v;
    if (!c) v = '';
    else if (c.f == null) v = c.v;
    else {
      if (enCurso.has(ref)) return ERROR; // referencia circular
      enCurso.add(ref);
      try {
        if (!arboles.has(ref)) arboles.set(ref, parsear(c.f));
        v = escalar(evaluar(arboles.get(ref)));
      } catch (e) {
        v = { error: '#ERR', detalle: e.message };
      }
      enCurso.delete(ref);
    }
    cache.set(ref, v);
    return v;
  }

  // Valores de un rango: matriz plana. Columnas completas de otras hojas vía `columna`.
  function valoresRango(nodo) {
    const a = partir(nodo.desde); const b = partir(nodo.hasta);
    if (!propia(nodo.hoja)) {
      if (a.fila == null && a.col === b.col) return columna(nodo.hoja, a.col);
      throw new Error(`Rango no soportado de otra hoja: ${nodo.hoja}!${nodo.desde}:${nodo.hasta}`);
    }
    const out = [];
    for (let f = a.fila; f <= b.fila; f += 1) {
      for (let c = colANum(a.col); c <= colANum(b.col); c += 1) out.push(valorCelda(`${numACol(c)}${f}`));
    }
    return out;
  }

  const escalar = (v) => (Array.isArray(v) ? (v.length ? v[0] : 0) : v);
  const numero = (v) => {
    if (esError(v)) return v;
    if (typeof v === 'number') return v;
    if (v === '' || v == null) return 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : ERROR;
  };

  function evaluar(n) {
    switch (n.k) {
      case 'lit': return n.v;
      case 'arr': return n.v.slice();
      case 'celda': {
        if (!propia(n.hoja)) throw new Error(`Celda de otra hoja no soportada: ${n.hoja}!${n.ref}`);
        return valorCelda(n.ref);
      }
      case 'rango': return { rango: valoresRango(n) };
      case 'neg': { const x = numero(escalar(evaluar(n.x))); return esError(x) ? x : -x; }
      case 'bin': {
        const a = escalar(evaluar(n.a)); const b = escalar(evaluar(n.b));
        if (esError(a)) return a; if (esError(b)) return b;
        if (n.op === '&') return `${a ?? ''}${b ?? ''}`;
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) {
          const cmp = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).toLowerCase().localeCompare(String(b).toLowerCase());
          return { '=': cmp === 0, '<>': cmp !== 0, '<': cmp < 0, '>': cmp > 0, '<=': cmp <= 0, '>=': cmp >= 0 }[n.op];
        }
        const x = numero(a); const y = numero(b);
        if (esError(x)) return x; if (esError(y)) return y;
        if (n.op === '+') return x + y;
        if (n.op === '-') return x - y;
        if (n.op === '*') return x * y;
        if (n.op === '/') return y === 0 ? { error: '#DIV/0!' } : x / y;
        throw new Error(`Operador ${n.op}`);
      }
      case 'fn': return funcion(n.nombre, n.args);
      default: throw new Error(`Nodo ${n.k}`);
    }
  }

  function aplanar(v) {
    if (v && v.rango) return v.rango;
    return Array.isArray(v) ? v : [v];
  }

  function funcion(nombre, args) {
    if (nombre === 'SUM') {
      let s = 0;
      for (const a of args) {
        const v = evaluar(a);
        const directo = !(v && v.rango) && !Array.isArray(v);
        for (const x of aplanar(v)) {
          if (esError(x)) return x;
          if (typeof x === 'number') s += x;
          else if (directo) { const n = numero(x); if (esError(n)) return n; s += n; }
        }
      }
      return s;
    }
    if (nombre === 'ROUND') {
      const x = numero(escalar(evaluar(args[0])));
      const d = numero(escalar(evaluar(args[1] ?? { k: 'lit', v: 0 })));
      if (esError(x)) return x;
      return redondear(x, d);
    }
    if (nombre === 'IFERROR') {
      const v = escalar(evaluar(args[0]));
      return esError(v) || (typeof v === 'number' && !Number.isFinite(v)) ? escalar(evaluar(args[1])) : v;
    }
    if (nombre === 'SUMIFS') {
      const suma = aplanar(evaluar(args[0]));
      const pares = [];
      for (let i = 1; i < args.length; i += 2) {
        const rango = aplanar(evaluar(args[i]));
        const crit = evaluar(args[i + 1]);
        pares.push({ rango, crit: crit && crit.rango ? crit.rango[0] : crit });
      }
      // Un criterio matricial {a;b} devuelve un resultado por elemento (SUM los suma después).
      const iMatriz = pares.findIndex((p) => Array.isArray(p.crit));
      const variantes = iMatriz === -1 ? [null] : pares[iMatriz].crit;
      const resultados = variantes.map((valorMatriz) => {
        const preds = pares.map((p, i) => ({ rango: p.rango, ok: criterio(i === iMatriz ? valorMatriz : p.crit) }));
        let s = 0;
        for (let r = 0; r < suma.length; r += 1) {
          const v = suma[r];
          if (typeof v !== 'number') continue;
          if (preds.every((p) => p.ok(p.rango[r]))) s += v;
        }
        return s;
      });
      return iMatriz === -1 ? resultados[0] : resultados;
    }
    throw new Error(`Función no soportada: ${nombre}`);
  }

  return { valorCelda };
}
