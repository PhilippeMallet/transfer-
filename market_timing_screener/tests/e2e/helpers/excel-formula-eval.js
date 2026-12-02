'use strict';

/**
 * Standalone Pure-JS Recursive-Descent Excel FR & International CSV Formula Parser/Evaluator.
 *
 * SECURITY & INTEGRITY:
 *  - ZERO eval() and ZERO new Function() on CSV/formula content.
 *  - Independently parses RFC-4180 CSV grids (UTF-8 BOM, ';' FR or ',' Intl),
 *    validates Excel FR unquoted numeric cells, and evaluates live Excel formulas
 *    including cell references ($A$1), ranges (B2:B7), arithmetic, comparisons,
 *    and French/International Excel functions.
 *  - Usable both as a Node module AND as a CLI (`node excel-formula-eval.js <csvPath> <locale>`)
 *    so Python Playwright browser tests reuse the exact same evaluator.
 */

const fs = require('node:fs');

class FormulaEvalError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code; // '#REF!', '#NAME?', '#DIV/0!', '#VALUE!', '#CIRC!', '#PARSE!'
    this.detail = detail;
  }
}

// =========================================================================
// Independent Standard Normal CDF & Inverse CDF (for NORM.S.DIST / NORM.S.INV)
// =========================================================================

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

function normInv(p) {
  if (!(p > 0 && p < 1)) {
    throw new FormulaEvalError('#NUM!', `NORM.S.INV domain error for p=${p}`);
  }
  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.383577518672690e2,
    -3.066479806614716e1,
    2.506628277459239e0,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838e0,
    -2.549732539343734e0,
    4.374664141464968e0,
    2.938163982698783e0,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996e0,
    3.754408661907416e0,
  ];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let q;
  let r;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p <= pHigh) {
    q = p - 0.5;
    r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

// =========================================================================
// RFC-4180 CSV Grid Parser & Excel FR Unquoted-Number Inspector
// =========================================================================

function parseCsvGrid(csvText, locale = 'fr') {
  const hasBom = csvText.startsWith('\ufeff');
  const text = hasBom ? csvText.slice(1) : csvText;
  const delimiter = locale === 'fr' ? ';' : ',';

  const rows = [];
  const rawTokens = [];
  let row = [];
  let rawRow = [];
  let field = '';
  let rawField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      rawField += ch;
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          rawField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
      rawField += ch;
    } else if (ch === delimiter) {
      row.push(field);
      rawRow.push(rawField);
      field = '';
      rawField = '';
    } else if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') i++;
      row.push(field);
      rawRow.push(rawField);
      rows.push(row);
      rawTokens.push(rawRow);
      row = [];
      rawRow = [];
      field = '';
      rawField = '';
    } else if (ch === '\n') {
      row.push(field);
      rawRow.push(rawField);
      rows.push(row);
      rawTokens.push(rawRow);
      row = [];
      rawRow = [];
      field = '';
      rawField = '';
    } else {
      field += ch;
      rawField += ch;
    }
  }

  if (field.length > 0 || rawField.length > 0 || row.length > 0) {
    row.push(field);
    rawRow.push(rawField);
    rows.push(row);
    rawTokens.push(rawRow);
  }

  // Strip trailing empty line produced by trailing newline
  while (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
    rawTokens.pop();
  }

  return { hasBom, delimiter, rows, rawTokens };
}

/**
 * Checks Excel FR invariant: numeric cells MUST NOT be wrapped in double quotes
 * (e.g., `"12,34"` or `"12,34%"` breaks French Excel numeric recognition).
 */
function checkUnquotedFrNumbers(csvText) {
  const { rawTokens } = parseCsvGrid(csvText, 'fr');
  const violations = [];
  const quotedNumericRe = /^"\s*[+-]?\d+(?:[\s\u00a0]\d{3})*,\d+\s*%?\s*"$/;
  for (let r = 0; r < rawTokens.length; r++) {
    for (let c = 0; c < rawTokens[r].length; c++) {
      const tok = rawTokens[r][c].trim();
      if (quotedNumericRe.test(tok)) {
        violations.push({ row: r + 1, col: c + 1, ref: colIdxToLetters(c) + (r + 1), token: tok });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

// =========================================================================
// Cell Coordinate Utilities
// =========================================================================

function colLettersToIdx(letters) {
  let idx = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function colIdxToLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseCellRef(token) {
  const m = token.match(/^\$?([A-Za-z]{1,3})\$?(\d+)$/);
  if (!m) return null;
  const col = colLettersToIdx(m[1]);
  const row = parseInt(m[2], 10) - 1;
  if (row < 0 || col < 0) return null;
  return { row, col };
}

function parseNumericCellLiteral(raw, locale) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let isPct = false;
  let body = s;
  if (body.endsWith('%')) {
    isPct = true;
    body = body.slice(0, -1).trim();
  }
  body = body.replace(/[\s\u00a0]/g, '');
  if (locale === 'fr') {
    if (!/^[+-]?(?:\d+(?:,\d*)?|,\d+)(?:[eE][+-]?\d+)?$/.test(body)) return null;
    body = body.replace(',', '.');
  } else {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(body)) return null;
  }
  const num = Number(body);
  if (!Number.isFinite(num)) return null;
  return isPct ? num / 100 : num;
}

// =========================================================================
// Recursive-Descent Excel Formula Lexer & Parser
// =========================================================================

function tokenizeFormula(expr, locale) {
  const tokens = [];
  const argSep = locale === 'fr' ? ';' : ',';
  const decChar = locale === 'fr' ? ',' : '.';
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // String literal "..." with "" escape
    if (ch === '"') {
      let s = '';
      i++;
      while (i < expr.length) {
        if (expr[i] === '"') {
          if (i + 1 < expr.length && expr[i + 1] === '"') {
            s += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          s += expr[i++];
        }
      }
      tokens.push({ type: 'STRING', value: s });
      continue;
    }

    // Excel error literal like #DIV/0!, #REF!, #VALUE!, #NAME?, #N/A
    if (ch === '#') {
      const m = expr.slice(i).match(/^#[A-Z0-9/]+[!?]?/i);
      if (m) {
        tokens.push({ type: 'ERROR', value: m[0].toUpperCase() });
        i += m[0].length;
        continue;
      }
    }

    // Numbers (locale-aware decimal separator; also accept scientific notation 1e-9)
    if (/\d/.test(ch) || (ch === decChar && i + 1 < expr.length && /\d/.test(expr[i + 1]))) {
      let numStr = '';
      let seenDec = false;
      while (i < expr.length) {
        const c = expr[i];
        if (/\d/.test(c)) {
          numStr += c;
          i++;
        } else if (c === decChar && !seenDec) {
          seenDec = true;
          numStr += '.';
          i++;
        } else if (locale === 'fr' && c === '.' && !seenDec && /\d/.test(expr[i + 1] || '')) {
          // Guard against accidentally mixing dot decimals inside FR formula!
          throw new FormulaEvalError('#PARSE!', `Dot decimal inside Excel FR formula near "${expr.slice(i, i + 10)}"`);
        } else {
          break;
        }
      }
      if (i < expr.length && (expr[i] === 'e' || expr[i] === 'E')) {
        let expPart = expr[i++];
        if (i < expr.length && (expr[i] === '+' || expr[i] === '-')) expPart += expr[i++];
        let digits = '';
        while (i < expr.length && /\d/.test(expr[i])) digits += expr[i++];
        if (!digits) throw new FormulaEvalError('#PARSE!', `Invalid exponent in "${numStr}${expPart}"`);
        numStr += expPart + digits;
      }
      const val = Number(numStr);
      if (!Number.isFinite(val)) throw new FormulaEvalError('#VALUE!', `Invalid number "${numStr}"`);
      tokens.push({ type: 'NUMBER', value: val });
      continue;
    }

    // Two-character comparison operators
    const two = expr.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      tokens.push({ type: 'OP', value: two });
      i += 2;
      continue;
    }

    // Argument separator
    if (ch === argSep) {
      tokens.push({ type: 'ARGSEP', value: ch });
      i++;
      continue;
    }

    // Single-character operators / punctuation
    if ('+-*/^=<>()&:%'.includes(ch)) {
      if (ch === '(') tokens.push({ type: 'LPAREN', value: ch });
      else if (ch === ')') tokens.push({ type: 'RPAREN', value: ch });
      else if (ch === ':') tokens.push({ type: 'COLON', value: ch });
      else if (ch === '%') tokens.push({ type: 'PERCENT', value: ch });
      else tokens.push({ type: 'OP', value: ch });
      i++;
      continue;
    }

    // Identifiers, cell refs ($A$1), dotted function names (LOI.NORMALE.STANDARD.N, NORM.S.DIST)
    if (/[A-Za-z_$]/.test(ch)) {
      let ident = '';
      while (i < expr.length && /[A-Za-z0-9_.$\u00C0-\u024F]/.test(expr[i])) {
        ident += expr[i++];
      }
      tokens.push({ type: 'IDENT', value: ident });
      continue;
    }

    throw new FormulaEvalError('#PARSE!', `Unexpected character "${ch}" at position ${i} in "${expr}"`);
  }

  tokens.push({ type: 'EOF', value: '' });
  return tokens;
}

function toNumber(val, context = 'operand') {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new FormulaEvalError('#VALUE!', `Non-finite ${context}`);
    return val;
  }
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    const n = Number(trimmed.replace(',', '.'));
    if (Number.isFinite(n)) return n;
  }
  throw new FormulaEvalError('#VALUE!', `Cannot coerce ${JSON.stringify(val)} to number in ${context}`);
}

function toBool(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') {
    const u = val.trim().toUpperCase();
    if (u === 'TRUE' || u === 'VRAI') return true;
    if (u === 'FALSE' || u === 'FAUX' || u === '') return false;
  }
  return Boolean(val);
}

function flattenArgs(args) {
  const out = [];
  for (const a of args) {
    if (a && a.__isRange) {
      for (const v of a.values) out.push(v);
    } else {
      out.push(a);
    }
  }
  return out;
}

function flattenNumeric(args) {
  const flat = flattenArgs(args);
  const nums = [];
  for (const v of flat) {
    if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
  }
  return nums;
}

function evalBuiltinFunction(rawName, args) {
  const name = rawName.toUpperCase();
  const aliasMap = {
    SOMME: 'SUM',
    SOMMEPROD: 'SUMPRODUCT',
    MOYENNE: 'AVERAGE',
    RACINE: 'SQRT',
    SI: 'IF',
    ARRONDI: 'ROUND',
    'LOI.NORMALE.STANDARD.N': 'NORM.S.DIST',
    'LOI.NORMALE.STANDARD': 'NORM.S.DIST',
    NORMSDIST: 'NORM.S.DIST',
    'LOI.NORMALE.STANDARD.INVERSE.N': 'NORM.S.INV',
    'LOI.NORMALE.STANDARD.INVERSE': 'NORM.S.INV',
    NORMSINV: 'NORM.S.INV',
    PUISSANCE: 'POWER',
    ET: 'AND',
    OU: 'OR',
    NON: 'NOT',
    ESTNUM: 'ISNUMBER',
    ESTVIDE: 'ISBLANK',
    SIERREUR: 'IFERROR',
  };
  const fn = aliasMap[name] || name;

  switch (fn) {
    case 'SUM': {
      return flattenNumeric(args).reduce((acc, v) => acc + v, 0);
    }
    case 'AVERAGE': {
      const nums = flattenNumeric(args);
      if (nums.length === 0) throw new FormulaEvalError('#DIV/0!', 'AVERAGE over empty numeric set');
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    }
    case 'SUMPRODUCT': {
      if (args.length < 1) throw new FormulaEvalError('#VALUE!', 'SUMPRODUCT requires >= 1 argument');
      const vecs = args.map((a) => (a && a.__isRange ? a.values : [a]));
      const len = vecs[0].length;
      for (const v of vecs) {
        if (v.length !== len) {
          throw new FormulaEvalError('#VALUE!', `SUMPRODUCT range length mismatch (${v.length} vs ${len})`);
        }
      }
      let total = 0;
      for (let i = 0; i < len; i++) {
        let prod = 1;
        for (const v of vecs) {
          const val = v[i];
          prod *= typeof val === 'number' && Number.isFinite(val) ? val : 0;
        }
        total += prod;
      }
      return total;
    }
    case 'SQRT': {
      const x = toNumber(args[0], 'SQRT');
      if (x < 0) throw new FormulaEvalError('#NUM!', `SQRT of negative value ${x}`);
      return Math.sqrt(x);
    }
    case 'ABS': {
      return Math.abs(toNumber(args[0], 'ABS'));
    }
    case 'LN': {
      const x = toNumber(args[0], 'LN');
      if (x <= 0) throw new FormulaEvalError('#NUM!', `LN of non-positive value ${x}`);
      return Math.log(x);
    }
    case 'EXP': {
      return Math.exp(toNumber(args[0], 'EXP'));
    }
    case 'POWER': {
      return Math.pow(toNumber(args[0], 'POWER'), toNumber(args[1], 'POWER'));
    }
    case 'MAX': {
      const nums = flattenNumeric(args);
      return nums.length === 0 ? 0 : Math.max(...nums);
    }
    case 'MIN': {
      const nums = flattenNumeric(args);
      return nums.length === 0 ? 0 : Math.min(...nums);
    }
    case 'ROUND': {
      const x = toNumber(args[0], 'ROUND');
      const digits = Math.round(toNumber(args[1] ?? 0, 'ROUND digits'));
      const factor = Math.pow(10, digits);
      return Math.round(x * factor) / factor;
    }
    case 'NORM.S.DIST': {
      const z = toNumber(args[0], 'NORM.S.DIST');
      const cumulative = args.length >= 2 ? toBool(args[1]) : true;
      if (cumulative) return normCdf(z);
      return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
    }
    case 'NORM.S.INV': {
      const p = toNumber(args[0], 'NORM.S.INV');
      return normInv(p);
    }
    case 'AND': {
      return flattenArgs(args).every((v) => toBool(v));
    }
    case 'OR': {
      return flattenArgs(args).some((v) => toBool(v));
    }
    case 'NOT': {
      return !toBool(args[0]);
    }
    case 'ISNUMBER': {
      return typeof args[0] === 'number' && Number.isFinite(args[0]);
    }
    case 'ISBLANK': {
      return args[0] === null || args[0] === undefined || args[0] === '';
    }
    case 'COUNT':
    case 'NB': {
      return flattenNumeric(args).length;
    }
    default:
      throw new FormulaEvalError('#NAME?', `Unknown Excel function "${rawName}"`);
  }
}

function evaluateWorkbookCsv(csvText, locale = 'fr') {
  const { hasBom, delimiter, rows, rawTokens } = parseCsvGrid(csvText, locale);
  const unquotedFrCheck = locale === 'fr' ? checkUnquotedFrNumbers(csvText) : { ok: true, violations: [] };

  const numRows = rows.length;
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);

  const memo = new Map();
  const visiting = new Set();
  const formulaRecords = [];
  const errors = [];

  function keyOf(r, c) {
    return `${r}:${c}`;
  }

  function evalCell(r, c) {
    if (r < 0 || c < 0 || r >= numRows || c >= (rows[r] ? rows[r].length : 0)) {
      return null;
    }
    const k = keyOf(r, c);
    if (memo.has(k)) {
      const cached = memo.get(k);
      if (cached && cached.__isError) throw cached.err;
      return cached;
    }
    if (visiting.has(k)) {
      throw new FormulaEvalError('#CIRC!', `Circular reference at ${colIdxToLetters(c)}${r + 1}`);
    }

    const raw = rows[r][c];
    if (typeof raw !== 'string') {
      memo.set(k, raw);
      return raw;
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith('=')) {
      const asNum = parseNumericCellLiteral(trimmed, locale);
      const val = asNum !== null ? asNum : trimmed;
      memo.set(k, val);
      return val;
    }

    visiting.add(k);
    try {
      const expr = trimmed.slice(1);
      const val = parseAndEvalFormula(expr);
      memo.set(k, val);
      return val;
    } catch (err) {
      const ferr = err instanceof FormulaEvalError ? err : new FormulaEvalError('#VALUE!', err.message);
      memo.set(k, { __isError: true, err: ferr });
      throw ferr;
    } finally {
      visiting.delete(k);
    }
  }

  function evalRange(startRef, endRef) {
    const r0 = Math.min(startRef.row, endRef.row);
    const r1 = Math.max(startRef.row, endRef.row);
    const c0 = Math.min(startRef.col, endRef.col);
    const c1 = Math.max(startRef.col, endRef.col);
    if (r1 >= numRows || c1 >= maxCols) {
      throw new FormulaEvalError(
        '#REF!',
        `Range ${colIdxToLetters(c0)}${r0 + 1}:${colIdxToLetters(c1)}${r1 + 1} out of grid bounds (${numRows}x${maxCols})`
      );
    }
    const values = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        values.push(evalCell(r, c));
      }
    }
    return { __isRange: true, values, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
  }

  function parseAndEvalFormula(expr) {
    const tokens = tokenizeFormula(expr, locale);
    let pos = 0;

    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function expect(type, value) {
      const tok = peek();
      if (tok.type !== type || (value !== undefined && tok.value !== value)) {
        throw new FormulaEvalError(
          '#PARSE!',
          `Expected ${type}${value ? `(${value})` : ''}, got ${tok.type}(${tok.value}) in "${expr}"`
        );
      }
      return consume();
    }

    function parseExpression() {
      return parseComparison();
    }

    function parseComparison() {
      let left = parseConcat();
      while (peek().type === 'OP' && ['=', '<>', '<', '<=', '>', '>='].includes(peek().value)) {
        const op = consume().value;
        const right = parseConcat();
        if (op === '=') left = left === right;
        else if (op === '<>') left = left !== right;
        else {
          const ln = toNumber(left, op);
          const rn = toNumber(right, op);
          if (op === '<') left = ln < rn;
          else if (op === '<=') left = ln <= rn;
          else if (op === '>') left = ln > rn;
          else if (op === '>=') left = ln >= rn;
        }
      }
      return left;
    }

    function parseConcat() {
      let left = parseAdditive();
      while (peek().type === 'OP' && peek().value === '&') {
        consume();
        const right = parseAdditive();
        left = `${left == null ? '' : left}${right == null ? '' : right}`;
      }
      return left;
    }

    function parseAdditive() {
      let left = parseMultiplicative();
      while (peek().type === 'OP' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseMultiplicative();
        const ln = toNumber(left, op);
        const rn = toNumber(right, op);
        left = op === '+' ? ln + rn : ln - rn;
      }
      return left;
    }

    function parseMultiplicative() {
      let left = parsePower();
      while (peek().type === 'OP' && (peek().value === '*' || peek().value === '/')) {
        const op = consume().value;
        const right = parsePower();
        const ln = toNumber(left, op);
        const rn = toNumber(right, op);
        if (op === '/') {
          if (rn === 0) throw new FormulaEvalError('#DIV/0!', `Division by zero in "${expr}"`);
          left = ln / rn;
        } else {
          left = ln * rn;
        }
      }
      return left;
    }

    function parsePower() {
      let left = parseUnary();
      if (peek().type === 'OP' && peek().value === '^') {
        consume();
        const right = parsePower();
        left = Math.pow(toNumber(left, '^'), toNumber(right, '^'));
      }
      return left;
    }

    function parseUnary() {
      if (peek().type === 'OP' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const val = parseUnary();
        const n = toNumber(val, `unary ${op}`);
        return op === '-' ? -n : n;
      }
      return parsePostfix();
    }

    function parsePostfix() {
      let val = parsePrimary();
      while (peek().type === 'PERCENT') {
        consume();
        val = toNumber(val, '%') / 100;
      }
      return val;
    }

    function parsePrimary() {
      const tok = peek();
      if (tok.type === 'NUMBER') {
        consume();
        return tok.value;
      }
      if (tok.type === 'STRING') {
        consume();
        return tok.value;
      }
      if (tok.type === 'ERROR') {
        consume();
        throw new FormulaEvalError(tok.value, `Literal Excel error ${tok.value}`);
      }
      if (tok.type === 'LPAREN') {
        consume();
        const inner = parseExpression();
        expect('RPAREN');
        return inner;
      }
      if (tok.type === 'IDENT') {
        const ident = consume().value;
        const upper = ident.toUpperCase();

        // Function call
        if (peek().type === 'LPAREN') {
          consume(); // '('

          // Short-circuit IF / SI and IFERROR / SIERREUR so untaken branches don't trigger #DIV/0!
          if (upper === 'IF' || upper === 'SI') {
            const condVal = parseExpression();
            expect('ARGSEP');
            let trueVal = true;
            let falseVal = false;
            if (toBool(condVal)) {
              trueVal = parseExpression();
              if (peek().type === 'ARGSEP') {
                consume();
                skipBalancedArg();
              }
              expect('RPAREN');
              return trueVal;
            } else {
              skipBalancedArg();
              if (peek().type === 'ARGSEP') {
                consume();
                falseVal = parseExpression();
              }
              expect('RPAREN');
              return falseVal;
            }
          }

          if (upper === 'IFERROR' || upper === 'SIERREUR') {
            let primaryResult;
            let failed = false;
            const savedPos = pos;
            try {
              primaryResult = parseExpression();
            } catch (_) {
              failed = true;
              pos = savedPos;
              skipBalancedArg();
            }
            expect('ARGSEP');
            if (!failed) {
              skipBalancedArg();
              expect('RPAREN');
              return primaryResult;
            }
            const fallback = parseExpression();
            expect('RPAREN');
            return fallback;
          }

          const args = [];
          if (peek().type !== 'RPAREN') {
            args.push(parseExpression());
            while (peek().type === 'ARGSEP') {
              consume();
              args.push(parseExpression());
            }
          }
          expect('RPAREN');
          return evalBuiltinFunction(ident, args);
        }

        // Boolean literals
        if (upper === 'TRUE' || upper === 'VRAI') return true;
        if (upper === 'FALSE' || upper === 'FAUX') return false;

        // Cell ref or range
        const ref = parseCellRef(ident);
        if (!ref) {
          throw new FormulaEvalError('#NAME?', `Unrecognized identifier "${ident}" in "${expr}"`);
        }
        if (peek().type === 'COLON') {
          consume();
          const endTok = expect('IDENT');
          const endRef = parseCellRef(endTok.value);
          if (!endRef) {
            throw new FormulaEvalError('#REF!', `Invalid range end "${endTok.value}"`);
          }
          return evalRange(ref, endRef);
        }
        if (ref.row >= numRows || ref.col >= maxCols) {
          throw new FormulaEvalError('#REF!', `Cell reference ${ident} out of bounds (${numRows}x${maxCols})`);
        }
        return evalCell(ref.row, ref.col);
      }

      throw new FormulaEvalError('#PARSE!', `Unexpected token ${tok.type}(${tok.value}) in "${expr}"`);
    }

    function skipBalancedArg() {
      let depth = 0;
      while (peek().type !== 'EOF') {
        const t = peek();
        if (t.type === 'LPAREN') {
          depth++;
          consume();
        } else if (t.type === 'RPAREN') {
          if (depth === 0) break;
          depth--;
          consume();
        } else if (t.type === 'ARGSEP' && depth === 0) {
          break;
        } else {
          consume();
        }
      }
    }

    const result = parseExpression();
    if (peek().type !== 'EOF') {
      throw new FormulaEvalError('#PARSE!', `Trailing token ${peek().type}(${peek().value}) in "${expr}"`);
    }
    return result;
  }

  const evaluatedGrid = rows.map((r) => new Array(r.length).fill(null));

  for (let r = 0; r < numRows; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      const raw = rows[r][c];
      const isFormula = typeof raw === 'string' && raw.trim().startsWith('=');
      const ref = colIdxToLetters(c) + (r + 1);
      try {
        const val = evalCell(r, c);
        evaluatedGrid[r][c] = val;
        if (isFormula) {
          formulaRecords.push({
            ref,
            row: r + 1,
            col: c + 1,
            formula: raw.trim(),
            value: val,
            error: null,
            rowLabel: rows[r][0] || '',
          });
        }
      } catch (err) {
        const msg = err instanceof FormulaEvalError ? err.message : String(err);
        evaluatedGrid[r][c] = err.code || '#VALUE!';
        const rec = {
          ref,
          row: r + 1,
          col: c + 1,
          formula: isFormula ? raw.trim() : raw,
          value: null,
          error: msg,
          rowLabel: rows[r][0] || '',
        };
        errors.push(rec);
        if (isFormula) formulaRecords.push(rec);
      }
    }
  }

  return {
    hasBom,
    locale,
    delimiter,
    rowCount: numRows,
    colCount: maxCols,
    rows,
    rawTokens,
    evaluatedGrid,
    formulas: formulaRecords,
    errors,
    unquotedFrCheck,
  };
}

/**
 * Domain helper for single-day formula audit sheets:
 * Finds live formula cells, identifies reconciliation/diff rows, and returns numeric summary.
 */
function inspectFormulaAuditCsv(csvText, locale = 'fr') {
  const wb = evaluateWorkbookCsv(csvText, locale);
  const diffRe = /(?:[ée]cart|diff|r[ée]concil|contr[ôo]le|check|v[ée]rif|erreur)/i;
  const exposureRe = /(?:exposition|w_?raw|half.?kelly|poids|allocation|signal)/i;
  const irRe = /(?:ir[_\s]?hat|ratio\s+d['’]information|\bir\b)/i;
  const muRe = /(?:mu[_\s]?hat|rendement\s+attendu|e\[r\])/i;

  const reconciliationCells = [];
  const exposureCells = [];
  const irCells = [];
  const muCells = [];

  for (const f of wb.formulas) {
    const rowContext = (wb.rows[f.row - 1] || []).join(' ');
    if (typeof f.value === 'number' && Number.isFinite(f.value)) {
      if (diffRe.test(rowContext)) reconciliationCells.push(f);
      if (exposureRe.test(rowContext)) exposureCells.push(f);
      if (irRe.test(rowContext)) irCells.push(f);
      if (muRe.test(rowContext)) muCells.push(f);
    }
  }

  return {
    ...wb,
    reconciliationCells,
    exposureCells,
    irCells,
    muCells,
  };
}

// CLI mode so Python Playwright specs reuse this exact evaluator!
if (require.main === module) {
  const [, , csvPath, localeArg] = process.argv;
  if (!csvPath) {
    console.error('Usage: node excel-formula-eval.js <csvPath> [fr|intl]');
    process.exit(2);
  }
  const locale = localeArg === 'intl' ? 'intl' : 'fr';
  const content = fs.readFileSync(csvPath, 'utf8');
  const report = inspectFormulaAuditCsv(content, locale);
  const summary = {
    hasBom: report.hasBom,
    locale: report.locale,
    delimiter: report.delimiter,
    rowCount: report.rowCount,
    colCount: report.colCount,
    formulaCount: report.formulas.length,
    errorCount: report.errors.length,
    errors: report.errors,
    unquotedFrCheck: report.unquotedFrCheck,
    formulas: report.formulas,
    reconciliationCells: report.reconciliationCells,
    exposureCells: report.exposureCells,
    irCells: report.irCells,
    muCells: report.muCells,
  };
  process.stdout.write(JSON.stringify(summary));
}

module.exports = {
  FormulaEvalError,
  parseCsvGrid,
  checkUnquotedFrNumbers,
  evaluateWorkbookCsv,
  inspectFormulaAuditCsv,
};
