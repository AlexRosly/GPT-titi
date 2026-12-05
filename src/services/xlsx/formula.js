// Numeric Excel subset. Parsed references drive both fill translation and calculation.
const {fail} = require('../files/validation');
const {column} = require('./policy');
const dateFormula = require('./dateFormula');

const invalid = () => { throw fail('XLSX_FORMULA_UNSUPPORTED'); };
const numeric = n => {
  if (!Number.isFinite(n)) throw fail('XLSX_FORMULA_NUMERIC_ERROR');
  return n;
};
function colName(n) {
  let name = '';
  while (n) { n--; name = String.fromCharCode(65 + n % 26) + name; n = Math.floor(n / 26); }
  return name;
}
const reference = /^(?:(('(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!))?(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6})(?![\p{L}\p{N}_.$])/iu;
const referenceError = /^(?:(?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?#REF!/iu;
// These functions have explicit inputs. Their references can be indexed even
// though this numeric evaluator cannot produce their results.
const staticFunctions = new Set(['ABS','AVERAGE','MIN','MAX','COUNT','COUNTA','PRODUCT','COUNTIF']);
const lookupFunctions = new Set(['VLOOKUP','XLOOKUP','MATCH']);
const computedFunctions = new Set(['SUM','ROUND','SUMPRODUCT','IF','IFERROR','SUMIFS','COUNTIFS','INDEX',...lookupFunctions,...dateFormula.arities.keys()]);
const comparisons = ['<>','<=','>=','=','<','>'];
const maxReferences = 1000000;
// A calculation error may include the address of the referenced formula that raised it.
const excelError = /^XLSX_FORMULA_(?:DIV_ZERO|NUMERIC_ERROR|REF_ERROR|INPUT_ERROR|NOT_FOUND)(?: \([\s\S]*\))?$/u;

const criteriaFunctions = new Set(['SUMIFS','COUNTIFS']);
const quotedString = /^"((?:[^"]|"")*)"/;
const numericCriterion = /^(<>|<=|>=|=|<|>)?([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i;

function rangeBounds(node) {
  const from = node.from || node, to = node.to || node;
  return {sheet:from.sheet, row:Math.min(from.r,to.r), column:Math.min(from.c,to.c),
    height:Math.abs(from.r-to.r)+1, width:Math.abs(from.c-to.c)+1};
}

function validCriteriaArgs(name,args) {
  const sum = name === 'SUMIFS', start = sum ? 1 : 0;
  const pairs = (args.length-start)/2;
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > 127) return false;
  let shape;
  return args.every((arg,index) => {
    if (arg.kind === 'refError') return true;
    if (index >= start && (index-start)%2 === 1)
      return ['number','criterion','ref'].includes(arg.kind) ||
        arg.kind === 'unary' && arg.child.kind === 'number';
    if (arg.kind !== 'range' && arg.kind !== 'ref') return false;
    const bounds = rangeBounds(arg);
    if (!shape) shape = bounds;
    return bounds.width === shape.width && bounds.height === shape.height;
  });
}

const rangeArgument = arg => arg && ['ref','range','refError'].includes(arg.kind);
function isVector(arg) {
  if (arg.kind === 'refError') return true;
  const {height,width} = rangeBounds(arg);
  return height === 1 || width === 1;
}
function validIndexArgs(args) {
  const [source,row,column] = args;
  return (args.length === 2 || args.length === 3) && rangeArgument(source) &&
    scalarShape(row) && (column ? scalarShape(column) : isVector(source));
}
function validLookupArgs(name,args) {
  const [key, keys, result, option, mode, direction] = args;
  const literal = (arg,n) => arg?.kind === 'number' && arg.value === n;
  if (!key || !scalarShape(key) || !rangeArgument(keys)) return false;
  if (name === 'MATCH') return args.length === 3 && literal(result,0) && isVector(keys);
  if (name === 'VLOOKUP') {
    return args.length === 4 && result.kind === 'number' && Number.isInteger(result.value) &&
      (literal(option,0) || option.kind === 'false');
  }
  if (args.length < 3 || args.length > 6 || !rangeArgument(result)) return false;
  if ((option && !scalarShape(option)) || (mode && !literal(mode,0)) || (direction && !literal(direction,1))) return false;
  if (keys.kind === 'refError' || result.kind === 'refError') return true;
  const lookup = rangeBounds(keys), output = rangeBounds(result);
  return (lookup.width === 1 || lookup.height === 1) &&
    lookup.width === output.width && lookup.height === output.height;
}

// Scalar conditionals cannot represent a spill. Ranges inside SUM and SUMPRODUCT
// are aggregated, including SUMPRODUCT's supported vectorized ROUND argument.
function scalarShape(node) {
  if (node.kind === 'range') return false;
  if (node.kind === 'unary') return scalarShape(node.child);
  if (node.kind === 'binary' || node.kind === 'comparison') return scalarShape(node.left) && scalarShape(node.right);
  if (node.kind === 'call' && node.name === 'ROUND') return node.args.every(scalarShape);
  return true;
}
function parse(input, dc = 0, dr = 0, dependenciesOnly = false, visitReference, allowRefError = false) {
  if (typeof input !== 'string' || input.length > 1024) invalid();
  const source = input.trim().replace(/^=/, '');
  const offset = visitReference ? input.indexOf(source) : 0;
  let pos = 0, count = 0, depth = 0, expression = '', calculable = true;
  let guardedRefError = allowRefError;
  function skip() { while (source[pos] === ' ') pos++; }
  function take(s) {
    skip();
    if (!source.startsWith(s, pos)) return false;
    pos += s.length; expression += s; return true;
  }
  function ref(inheritedSheet, rangeEnd=false) {
    skip();
    const match = reference.exec(source.slice(pos));
    if (!match) invalid();
    const [, prefix, quoted, fixedCol, letters, fixedRow, digits] = match;
    const c = column(letters.toUpperCase()) + (fixedCol ? 0 : dc);
    const r = Number(digits) + (fixedRow ? 0 : dr);
    if (c < 1 || c > 16384 || r < 1 || r > 1048576) throw fail('XLSX_FORMULA_REFERENCE');
    const sheet = quoted?.startsWith("'") ? quoted.slice(1,-1).replace(/''/g,"'") : quoted;
    if (visitReference) visitReference(sheet ?? inheritedSheet, r,
      offset + pos + match[0].length - digits.length, digits.length, offset+pos, rangeEnd,
      {number:c,letters,at:offset+pos+(prefix?.length||0)+fixedCol.length});
    expression += (prefix || '') + fixedCol + colName(c) + fixedRow + r;
    pos += match[0].length;
    return {kind:'ref', sheet, c, r};
  }
  function functionArgument(name,index) {
    skip();
    const lookup = lookupFunctions.has(name);
    const criterion = criteriaFunctions.has(name) && index%2 === (name === 'SUMIFS' ? 0 : 1) && index > 0;
    const literal = (criterion || lookup && index === 0) && quotedString.exec(source.slice(pos));
    if (literal) {
      expression += literal[0]; pos += literal[0].length;
      if (!criterion) {
        const value = literal[1].replace(/""/g,'"');
        if (value.length > 255) {
          if (!dependenciesOnly) invalid();
          calculable = false;
        }
        return {kind:'text',value};
      }
      const parsed = numericCriterion.exec(literal[1]);
      if (!parsed || !Number.isFinite(Number(parsed[2]))) {
        if (!dependenciesOnly) invalid();
        calculable = false;
      }
      return {kind:'criterion',op:parsed?.[1] || '=',value:Number(parsed?.[2])};
    }
    if (name === 'XLOOKUP' && index === 3 && [',',')'].includes(source[pos])) return {kind:'omitted'};
    if (name === 'VLOOKUP' && index === 3) {
      const exact = /^FALSE(?:\s*\(\s*\))?(?=\s*[,)])/i.exec(source.slice(pos));
      if (exact) {
        pos += exact[0].length; expression += exact[0].toUpperCase().replace(/\s/g,'');
        return {kind:'false'};
      }
    }
    return argument(name === 'IF' && index === 0);
  }
  function atom(condition) {
    if (++count > 256 || ++depth > 40) throw fail('XLSX_FORMULA_LIMIT');
    let node;
    skip();
    if (take('+') || take('-')) {
      const op = expression.at(-1);
      node = {kind:'unary', op, child:atom(condition)};
    } else if (take('(')) {
      node = argument(condition); if (!take(')')) invalid();
    } else {
      const rest = source.slice(pos);
      const fn = /^((?:_xlfn\.)?[A-Z][A-Z0-9_.]*)\s*\(/i.exec(rest);
      const num = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
      const lost = guardedRefError && referenceError.exec(rest);
      if (fn) {
        const spelling = fn[1].toUpperCase();
        const name = spelling === '_XLFN.XLOOKUP' ? 'XLOOKUP' : spelling;
        if (!computedFunctions.has(name)) {
          if (!dependenciesOnly || !staticFunctions.has(name)) invalid();
          calculable = false;
        }
        pos += fn[0].length;
        expression += (name === 'XLOOKUP' ? '_xlfn.XLOOKUP' : name) + '(';
        const outerRefError = guardedRefError;
        if (name === 'IFERROR') guardedRefError = true;
        const args = [functionArgument(name,0)];
        guardedRefError = outerRefError;
        while (take(',')) args.push(functionArgument(name,args.length));
        if ((criteriaFunctions.has(name) && !validCriteriaArgs(name,args)) ||
            (lookupFunctions.has(name) && !validLookupArgs(name,args)) ||
            (name === 'INDEX' && !validIndexArgs(args)) ||
            (dateFormula.arities.has(name) && (args.length !== dateFormula.arities.get(name) || !args.every(scalarShape)))) {
          if (!dependenciesOnly) invalid();
          calculable = false;
        }
        if (!take(')') || (name === 'ROUND' && args.length !== 2) || (name === 'SUMPRODUCT' && args.length !== 1)) invalid();
        if (name === 'IF' || name === 'IFERROR') {
          const arity = name === 'IF' ? 3 : 2;
          if (args.length !== arity || !args.every(scalarShape)) {
            if (!dependenciesOnly) invalid();
            calculable = false;
          }
        }
        node = {kind:'call', name, args};
      } else if (lost) {
        pos+=lost[0].length; expression+=lost[0];
        node = {kind:'refError'};
      } else if (num) {
        pos += num[0].length; expression += num[0];
        node = {kind:'number', value:numeric(Number(num[0]))};
      } else {
        node = ref();
        if (take(':')) {
          const end = ref(node.sheet,true);
          if (end.sheet && end.sheet !== node.sheet) invalid();
          node = {kind:'range', from:node, to:end};
        }
      }
    }
    depth--;
    return node;
  }
  function binary(level, condition) {
    if (level === 2) return atom(condition);
    let left = binary(level + 1, condition);
    const ops = level === 0 ? ['+','-'] : ['*','/'];
    while (true) {
      const op = ops.find(take);
      if (!op) return left;
      left = {kind:'binary', op, left, right:binary(level + 1, condition)};
    }
  }
  function argument(condition) {
    const left = binary(0,condition);
    const op = condition && comparisons.find(take);
    return op ? {kind:'comparison',op,left,right:binary(0,condition)} : left;
  }
  const tree = argument(false); skip();
  if (pos !== source.length) invalid();
  if (expression.length > 1024) throw fail('XLSX_FORMULA_LIMIT');
  return {expression, tree, calculable};
}

function eachReference(tree, visit, range) {
  switch (tree.kind) {
    case 'ref': return visit(tree);
    case 'range': return range(tree);
    case 'unary': return eachReference(tree.child,visit,range);
    case 'comparison':
    case 'binary': eachReference(tree.left,visit,range); return eachReference(tree.right,visit,range);
    case 'call': for (const arg of tree.args) eachReference(arg,visit,range);
  }
}

function eachRangeCell({from,to}, visit) {
  for (let r = Math.min(from.r,to.r); r <= Math.max(from.r,to.r); r++)
    for (let c = Math.min(from.c,to.c); c <= Math.max(from.c,to.c); c++)
      visit({sheet:from.sheet,c,r});
}

function scalar(value) {
  if (value === null) return 0;
  if (typeof value !== 'number') throw fail('XLSX_FORMULA_NON_NUMERIC');
  return value;
}
function equalNumbers(a,b) {
  if (a === b) return true;
  if (Math.abs(a-b) > Math.max(Math.abs(a),Math.abs(b))*1e-14) return false;
  return a.toExponential(14) === b.toExponential(14);
}
function matchNumbers(a,b) {
  if (a === b) return true;
  if (Math.abs(a-b) > Math.max(Math.abs(a),Math.abs(b))*1e-14) return false;
  // Adjacent floats cover arithmetic roundoff such as 0.1+0.2 versus 0.3.
  // Wider near-ties can compare differently in spreadsheet engines. Skipping
  // such a candidate could return a later occurrence or a false missing key.
  const numbers = new Float64Array([a,b]);
  const [left,right] = new BigUint64Array(numbers.buffer);
  if (left === right+1n || right === left+1n) return true;
  return invalid();
}
function compareNumbers(a,op,b) {
  const order = equalNumbers(a,b) ? 0 : Math.sign(a-b);
  switch (op) {
    case '=': return order === 0;
    case '<>': return order !== 0;
    case '<': return order < 0;
    case '<=': return order <= 0;
    case '>': return order > 0;
    case '>=': return order >= 0;
    default: return invalid();
  }
}

function numericSum() {
  let total = 0, correction = 0;
  return {
    add(value) {
      const next = numeric(total+value);
      correction += Math.abs(total) >= Math.abs(value) ? (total-next)+value : (value-next)+total;
      total = next;
    },
    result() { return numeric(total+correction); },
  };
}

// The criterion expressions apply to the entire range. Only matching positions
// contribute a value from the sum range, including any Excel error in that value.
function evaluateCriteria({name,args},read) {
  const sum = name === 'SUMIFS', conditions = [];
  if (args.some(arg => arg.kind === 'refError')) throw fail('XLSX_FORMULA_REF_ERROR');
  // A missing sheet is invalid even when no row reaches that criterion or sum.
  if (read.validateSheet) for (const arg of args) {
    const sheet = (arg.from || arg).sheet;
    if (sheet) read.validateSheet(sheet);
  }
  let reads = 0;
  function cell(ref) {
    if (++reads > maxReferences) throw fail('XLSX_FORMULA_LIMIT');
    return read(ref);
  }
  for (let i = sum ? 1 : 0; i < args.length; i += 2) {
    const arg = args[i+1];
    const condition = arg.kind === 'criterion' ? arg : {op:'=',value:scalar(evaluate(arg,cell))};
    conditions.push({range:rangeBounds(args[i]), op:condition.op, value:condition.value});
  }
  const output = sum ? rangeBounds(args[0]) : conditions[0].range;
  const {width,height} = output;
  if (width*height > maxReferences) throw fail('XLSX_FORMULA_LIMIT');
  function at(range,row,column) {
    return cell({sheet:range.sheet, r:range.row+row, c:range.column+column});
  }
  function matches(condition,row,column) {
    let candidate;
    try { candidate = at(condition.range,row,column); }
    catch (error) {
      // Matching a criterion against error-valued cells is outside this numeric subset.
      if (excelError.test(error.fileError)) invalid();
      throw error;
    }
    if (candidate === null) return condition.op === '<>';
    return compareNumbers(scalar(candidate),condition.op,condition.value);
  }
  const total = numericSum();
  let count = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      if (!conditions.every(condition => matches(condition,row,column))) continue;
      count++;
      if (!sum) continue;
      const value = at(output,row,column);
      if (typeof value === 'number' || typeof value === 'boolean') total.add(Number(value));
    }
  }
  return sum ? total.result() : count;
}

function checkedRange(arg,read) {
  if (arg.kind === 'refError') throw fail('XLSX_FORMULA_REF_ERROR');
  const bounds = rangeBounds(arg);
  if (bounds.sheet && read.validateSheet) read.validateSheet(bounds.sheet);
  return bounds;
}

// Scan in worksheet order and stop at the first exact match. The caller decides
// whether to return its position, read the corresponding value, or use a fallback.
function exactPosition(name,keyArg,keys,horizontal,read) {
  const length = horizontal ? keys.width : keys.height;
  if (length > maxReferences) throw fail('XLSX_FORMULA_LIMIT');
  const key = keyArg.kind === 'text' ? keyArg.value : evaluate(keyArg,read);
  if (typeof key !== 'number' && typeof key !== 'string') throw fail('XLSX_FORMULA_NON_NUMERIC');
  if (name !== 'XLOOKUP' && typeof key === 'string') {
    if (key.length > 255) {
      if (name === 'MATCH' || [...key].length <= 255) invalid();
      throw fail('XLSX_FORMULA_INPUT_ERROR');
    }
    if (/[?*~]/u.test(key)) invalid();
  }
  const wanted = typeof key === 'string' ? key.toLowerCase() : key;
  for (let i = 0; i < length; i++) {
    const row = horizontal ? 0 : i, column = horizontal ? i : 0;
    let value;
    try { value = read({sheet:keys.sheet,r:keys.row+row,c:keys.column+column}); }
    catch (error) {
      // Error-valued keys have distinct search semantics; a numeric IFERROR fallback is not proof of a miss.
      if (excelError.test(error.fileError)) invalid();
      throw error;
    }
    if (typeof value === 'boolean' || (value === null && (key === 0 || key === ''))) invalid();
    // Calc can match a text key to a number's formatted display, including
    // arbitrary custom labels. Reading its raw number cannot rule out a match.
    if (name === 'MATCH' && typeof key === 'string' && typeof value === 'number') invalid();
    if (typeof value !== typeof key) continue;
    const candidate = typeof value === 'string' ? value.toLowerCase() : value;
    if (candidate === wanted || name === 'MATCH' && typeof value === 'number' && matchNumbers(value,key)) return i;
  }
  return -1;
}

function evaluateLookup({name,args},read) {
  const [keyArg, keysArg, resultArg, fallback] = args;
  const keys = checkedRange(keysArg,read);
  const out = name === 'XLOOKUP' ? checkedRange(resultArg,read) : keys;
  const vertical = name === 'VLOOKUP';
  const columnOffset = vertical ? resultArg.value-1 : 0;
  if (columnOffset < 0) throw fail('XLSX_FORMULA_INPUT_ERROR');
  if (columnOffset >= out.width) throw fail('XLSX_FORMULA_REF_ERROR');
  const horizontal = !vertical && keys.width > 1;
  const i = exactPosition(name,keyArg,keys,horizontal,read);
  if (i < 0) {
    if (name === 'XLOOKUP' && fallback && fallback.kind !== 'omitted') return scalar(evaluate(fallback,read));
    throw fail('XLSX_FORMULA_NOT_FOUND');
  }
  if (name === 'MATCH') return i+1;
  return scalar(read({sheet:out.sheet,r:out.row+(horizontal ? 0 : i),c:out.column+(horizontal ? i : 0)+columnOffset}));
}

function evaluateIndex({args:[source,rowArg,columnArg]},read) {
  const range = checkedRange(source,read);
  if (range.height*range.width > maxReferences) throw fail('XLSX_FORMULA_LIMIT');
  function position(arg) {
    const value = scalar(evaluate(arg,read));
    // Zero can select a whole row/column and fractional selectors require coercion.
    if (!Number.isInteger(value) || value === 0) invalid();
    if (value < 0) throw fail('XLSX_FORMULA_INPUT_ERROR');
    return value;
  }
  const first = position(rowArg);
  const rowVector = !columnArg && range.height === 1 && range.width > 1;
  const row = rowVector ? 1 : first;
  let column = columnArg ? position(columnArg) : 1;
  if (rowVector) column = first;
  if (row > range.height || column > range.width) throw fail('XLSX_FORMULA_REF_ERROR');
  return scalar(read({sheet:range.sheet,r:range.row+row-1,c:range.column+column-1}));
}

function rounded(value, places) {
  if (!Number.isInteger(places) || Math.abs(places) > 15) invalid();
  // Normalize binary products to 15 significant decimal digits before rounding a midpoint.
  const [mantissa, exp] = Math.abs(value).toExponential(14).split('e');
  const digits = BigInt(mantissa.replace('.', ''));
  const shift = Number(exp) - 14 + places;
  if (shift >= 0) return value;
  const divisor = 10n ** BigInt(-shift);
  const integer = digits / divisor + (digits % divisor * 2n >= divisor ? 1n : 0n);
  return numeric(Math.sign(value) * Number(integer.toString() + 'e' + -places));
}
function evaluate(tree, read, vectorRound = false) {
  switch (tree.kind) {
    case 'refError': throw fail('XLSX_FORMULA_REF_ERROR');
    case 'number': return tree.value;
    case 'ref': return read(tree);
    case 'range': {
      const rows = Math.abs(tree.from.r-tree.to.r)+1, cols = Math.abs(tree.from.c-tree.to.c)+1;
      if (rows*cols > maxReferences) throw fail('XLSX_FORMULA_LIMIT');
      const values = [];
      eachRangeCell(tree,ref=>values.push(read(ref)));
      return values;
    }
    case 'unary': {
      const value = scalar(evaluate(tree.child,read));
      return tree.op === '-' ? -value : value;
    }
    case 'comparison': {
      const a = scalar(evaluate(tree.left,read)), b = scalar(evaluate(tree.right,read));
      return compareNumbers(a,tree.op,b);
    }
    case 'binary': {
      const a = scalar(evaluate(tree.left,read)), b = scalar(evaluate(tree.right,read));
      if (tree.op === '/') { if (b === 0) throw fail('XLSX_FORMULA_DIV_ZERO'); return numeric(a/b); }
      if (tree.op === '*') return numeric(a*b);
      const term = tree.op === '+' ? b : -b;
      // Cancelling equal Excel values produces an exact zero for IF tests and divisors.
      return equalNumbers(a,-term) ? 0 : numeric(a+term);
    }
    case 'call': {
      if (tree.name === 'IF') {
        const test = evaluate(tree.args[0],read);
        const truth = typeof test === 'boolean' ? test : scalar(test) !== 0;
        return scalar(evaluate(tree.args[truth ? 1 : 2],read));
      }
      if (tree.name === 'IFERROR') {
        try {
          return scalar(evaluate(tree.args[0],read));
        } catch (error) {
          if (!excelError.test(error.fileError)) throw error;
          return scalar(evaluate(tree.args[1],read));
        }
      }
      if (criteriaFunctions.has(tree.name)) return evaluateCriteria(tree,read);
      if (tree.name === 'INDEX') return evaluateIndex(tree,read);
      if (lookupFunctions.has(tree.name)) return evaluateLookup(tree,read);
      const values = tree.args.map(arg => evaluate(arg,read,tree.name === 'SUMPRODUCT'));
      if (dateFormula.arities.has(tree.name)) return dateFormula.evaluate(tree.name,values.map(scalar),read?.date1904);
      if (tree.name === 'ROUND') {
        const [value, places] = values;
        const round = n => rounded(scalar(n),scalar(places));
        if (Array.isArray(value) && !vectorRound) invalid();
        return Array.isArray(value) ? value.map(round) : round(value);
      }
      const total = numericSum();
      for (const group of values) for (const value of Array.isArray(group) ? group : [group]) {
        if (typeof value === 'number') total.add(value);
      }
      return total.result();
    }
    default: return invalid();
  }
}

function atCell(sheet, address, operation) {
  try { return operation(); }
  catch (error) {
    if (error.fileError && !error.fileError.includes(' (')) {
      throw fail(error.fileError+' ('+sheet+'!'+address+')');
    }
    throw error;
  }
}

// A new workbook and an edit use different sources for input cells. Both walk
// the same numeric dependency graph and calculate each formula only once.
function workbookCalculator(readReference, allowRefError = false, validateSheet, date1904 = false) {
  const active = new Set();
  let visits = 0;
  return function calculate(item) {
    if (item.result !== undefined) return item.result;
    return atCell(item.sheetName, item.ref, () => {
      if (active.has(item)) throw fail('XLSX_FORMULA_CYCLE');
      if (active.size > 256) throw fail('XLSX_FORMULA_LIMIT');
      active.add(item);
      try {
        const read = ref => {
          if (++visits > maxReferences) throw fail('XLSX_FORMULA_LIMIT');
          return readReference(item, ref, calculate);
        };
        read.validateSheet = validateSheet;
        read.date1904 = date1904;
        item.result = scalar(evaluate(item.formula.tree,read));
        return item.result;
      } catch (error) {
        if (!allowRefError || error.fileError!=='XLSX_FORMULA_REF_ERROR') throw error;
        item.result='#REF!';
        return item.result;
      } finally {
        active.delete(item);
      }
    });
  };
}

module.exports = {parse, evaluate, scalar, colName, eachReference, atCell, workbookCalculator};
