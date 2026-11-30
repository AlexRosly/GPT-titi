// Excel sheet qualifiers are identifiers. String literals, structured table references and
// qualifiers belonging to external books must keep their original meaning and spelling.
const {fail} = require('../files/validation');
const {key} = require('./structureXml');
const dependent = () => { throw fail('XLSX_RENAME_DEPENDENCY'); };
const nameFunctions = /^(?:(?:_xlfn|_xlws)\.)*(?:INDIRECT|SHEET|CELL|FORMULATEXT|EVALUATE|GET\.CELL|GET\.FORMULA|GET\.DOCUMENT|GET\.WORKBOOK|HYPERLINK)$/i;
const quote = name => "'" + name.replace(/'/g,"''") + "'";
const unquote = name => name.startsWith("'") ? name.slice(1,-1).replace(/''/g,"'") : name;

function lex(formula) {
  const tokens = [];
  const pattern = /"(?:[^"]|"")*"|'(?:[^']|'')*'|[\p{L}\p{M}\p{N}_.$\\]+|./gsu;
  let match;
  while ((match = pattern.exec(formula))) {
    let raw = match[0];
    if (raw === '[') {
      let depth = 1, end = pattern.lastIndex;
      while (depth && end < formula.length) {
        const ch = formula[end++];
        if (ch === "'" && /[[\]'#@]/.test(formula[end] || ' ')) end++;
        else if (ch === '[') depth++;
        else if (ch === ']') depth--;
      }
      if (depth) dependent();
      raw = formula.slice(match.index,end);
      pattern.lastIndex = end;
    }
    if (raw === '"' || raw === "'") dependent();
    tokens.push(raw);
  }
  return tokens;
}
const isName = value => Boolean(value && /^(?:'|[\p{L}\p{M}\p{N}_.$\\])/u.test(value));
function safeLiteralCall(name,tokens,open) {
  let i=open+1;
  while (i<tokens.length && /^\s$/u.test(tokens[i])) i++;
  const arg=tokens[i]||'';
  if (name==='SHEET' && arg===')') return true;
  if (!arg.startsWith('"')) return false;
  let stop=i+1;
  while (stop<tokens.length && /^\s$/u.test(tokens[stop])) stop++;
  if (tokens[stop]!==',' && tokens[stop]!==')') return false;
  const literal=arg.slice(1,-1).replace(/""/g,'"');
  if (name==='CELL') return ['row','col','contents','type','width','color','format','parentheses','prefix','protect']
    .includes(literal.toLowerCase());
  if (name==='INDIRECT') return /^\$?[A-Z]{1,3}\$?[1-9]\d*(?::\$?[A-Z]{1,3}\$?[1-9]\d*)?$/i.test(literal);
  if (name==='HYPERLINK') return /^[a-z][a-z\d+.-]*:\/\//i.test(literal);
  return false;
}
function rewriter(oldName, newName, names, onRangeChange) {
  const oldKey = key(oldName), newKey = key(newName);
  const existing = new Set(names.map(key));
  function target(value) {
    if (key(value) === oldKey) return newName;
    if (key(value) === newKey) dependent(); // A formerly unresolved local reference would acquire a target.
    return value;
  }
  return function rewrite(formula) {
    if (!/[!(]/.test(formula)) return formula;
    if (formula.length>32767) throw fail('XLSX_RESOURCE_LIMIT');
    const tokens = lex(formula);
    for (let i=0;i<tokens.length;i++) {
      const raw = tokens[i];
      if (!isName(raw)) continue;
      if (nameFunctions.test(raw)) {
        let next=i+1;
        while (next<tokens.length && /^\s$/u.test(tokens[next])) next++;
        if (tokens[next]==='(' && !safeLiteralCall(raw.replace(/^(?:(?:_xlfn|_xlws)\.)+/i,'').toUpperCase(),tokens,next)) dependent();
      }
      if (tokens[i+1] !== '!') continue;
      const last = unquote(raw);
      if (last.includes('[') || tokens[i-1]?.startsWith('[') || tokens[i-1]==='#' && /^REF$/i.test(raw)) continue;
      // The usual serialized 3-D spelling is 'First sheet:Last sheet'!A1.
      // Also recognize unquoted or separately quoted endpoints, without taking
      // the left-hand cell of Sheet!A1:Other!B2 for a worksheet.
      const left = i>1 && tokens[i-1]===':' && isName(tokens[i-2]) && tokens[i-3]!=='!' ? unquote(tokens[i-2]) : null;
      if (left !== null && (left.includes('[') || tokens[i-3]?.startsWith('['))) continue;
      if (left !== null && (key(left)===oldKey || key(left)===newKey) && !existing.has(key(last)) && key(last)!==newKey)
        dependent();
      if (left !== null && existing.has(key(left)) && (existing.has(key(last)) || key(last)===newKey)) {
        const start = target(left), end = target(last);
        if (start!==left || end!==last) {
          onRangeChange?.();
          tokens[i-2]=''; tokens[i-1]=''; tokens[i]=quote(start+':'+end);
        }
        continue;
      }
      const pieces = last.split(':');
      if (pieces.length>2) dependent();
      const typed = pieces.map(target);
      if (typed.some((name,j)=>name!==pieces[j])) {
        if (pieces.length>1) onRangeChange?.();
        tokens[i]=quote(typed.join(':'));
      }
    }
    return tokens.join('');
  };
}
module.exports = {rewriter,lex};
