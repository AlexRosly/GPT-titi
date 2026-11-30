// A tab move leaves the formulas and caches of every worksheet intact. Check whether
// a formula actually relies on tab order before accepting those cached values.
const engine = require('./engine');
const {fail} = require('../files/validation');
const {key} = require('./structureXml');
const {lex} = require('./renameReferences');
const {isExpression} = require('./partReferences');
const dependent = () => { throw fail('XLSX_MOVE_DEPENDENCY'); };
const unquote = s => s?.startsWith("'") ? s.slice(1,-1).replace(/''/g,"'") : s;
const dynamic = /^(?:(?:_xlfn|_xlws)\.)*(SHEET|INDIRECT|EVALUATE|GET\.(?:WORKBOOK|DOCUMENT|CELL))$/i;

function checkOrderDependencies(book, order) {
  const indices = new Map(book.sheets.map((s,i)=>[key(s.name),i]));
  const owners = new Map(book.sheets.map((s,i)=>[s.path,i]));
  const after = new Map(order.map((oldIndex,newIndex)=>[oldIndex,newIndex]));
  const checked = new Set();
  function checkSpan(first,last) {
    const a = indices.get(key(first)), b = indices.get(key(last));
    if (a===undefined || b===undefined) dependent();
    const low=Math.min(a,b), high=Math.max(a,b), id=low+':'+high;
    if (checked.has(id)) return;
    // Moving the whole referenced block together preserves even order-sensitive aggregates.
    for (let i=low;i<=high;i++) if (after.get(i)!==after.get(low)+i-low) dependent();
    checked.add(id);
  }
  function checkFormula(text,owner) {
    if (!(text.includes('!') && text.includes(':')) && !/(?:SHEET|INDIRECT|EVALUATE|GET\.)/i.test(text)) return;
    if (text.length>32767) throw fail('XLSX_RESOURCE_LIMIT');
    let tokens;
    try { tokens=lex(text).filter(token=>!/^\s+$/u.test(token)); }
    catch (e) { if (e.fileError==='XLSX_RENAME_DEPENDENCY') dependent(); throw e; }
    for (const [i,token] of tokens.entries()) {
      const fn=dynamic.exec(token);
      if (fn && tokens[i+1]==='(') {
        const kind=fn[1].toUpperCase();
        if (kind==='SHEET' && tokens[i+2]===')' && owner!==undefined && after.get(owner)===owner) continue;
        if (kind==='INDIRECT' && /^"\$?[A-Z]{1,3}\$?[1-9]\d*(?::\$?[A-Z]{1,3}\$?[1-9]\d*)?"$/i.test(tokens[i+2]) && tokens[i+3]===')') continue;
        dependent();
      }
      if (token!=='!' || i===0) continue;
      const last=unquote(tokens[i-1]);
      if (last.includes('[') || tokens[i-2]?.startsWith('[')) continue; // external workbook
      if (last.includes(':')) {
        const ends=last.split(':');
        if (ends.length!==2) dependent();
        checkSpan(ends[0],ends[1]);
      } else if (tokens[i-2]===':' && i>=3 && tokens[i-4]!=='!') {
        const first=unquote(tokens[i-3]);
        if (first.includes('[') || tokens[i-4]?.startsWith('[')) continue;
        // A1:Sheet!B2 can be a cell range. Known sheet qualifiers take precedence.
        if (!indices.has(key(first)) && /^\$?[A-Z]{1,3}\$?[1-9]\d*$/i.test(first)) continue;
        checkSpan(first,last);
      }
    }
  }
  for (const part of book.parts.keys()) {
    if (!part.startsWith('xl/') || !part.endsWith('.xml') || /^xl\/(?:externalLinks\/|theme\/|sharedStrings\.xml$|styles\.xml$)/i.test(part)) continue;
    let formula=null;
    engine.parse(engine.xmlOf(book.parts,part),{
      open(node) {
        if (formula) dependent();
        if (isExpression(node)) formula={name:node.name,text:''};
      },
      text(value) { if (formula) formula.text+=value; },
      close(name) {
        if (formula?.name!==name) return;
        checkFormula(formula.text,owners.get(part));
        formula=null;
      }
    });
  }
}
module.exports = {checkOrderDependencies};
