const engine = require('./engine');
const {fail} = require('../files/validation');
const {main,rel,docRel,key,attr,attribute,change} = require('./structureXml');
const chart = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const xm = 'http://schemas.microsoft.com/office/excel/2006/main';
const expressions = new Set(['f','formula','formula1','formula2','definedName','calculatedColumnFormula','totalsRowFormula']);
const sheetExpressions = new Set(['formula','f']);
const dependency = () => { throw fail('XLSX_RENAME_DEPENDENCY'); };

function isExpression(node) {
  if (node.uri===main) return expressions.has(node.local);
  if (node.uri===chart || node.uri===xm) return node.local==='f';
  return /^(?:http:\/\/schemas\.microsoft\.com\/office\/(?:spreadsheetml|drawing)\/)/u.test(node.uri) && sheetExpressions.has(node.local);
}

// Processing is streaming within each part. Capture only formula bodies and hyperlink/source attributes.
// Everything outside changed spans, including formula caches, stays byte-for-byte identical.
function rewritePart(xml,settings,patches=[]) {
  const {reference,oldName,newName,stats}=settings;
  let formula=null;
  engine.parse(xml,{
    open(node,start,end) {
      if (formula) dependency(); // Nested markup is not a plain formula expression.
      if (isExpression(node)) {
        formula={name:node.name,start:end,text:'',cell:node.uri===main && node.local==='f'};
        return;
      }
      let name, value;
      if (node.uri===main && node.local==='hyperlink') {
        name='location';
        const original=attr(node,name);
        if (!original) return;
        value=reference(original);
        if (value!==original) stats.links++;
      } else if (node.uri===rel && node.local==='Relationship' && attr(node,'Type')===docRel+'/hyperlink') {
        name='Target';
        const original=attr(node,name);
        if (!original?.startsWith('#')) return;
        value=reference(original);
        if (value!==original) stats.links++;
      } else if (node.uri===main && ['worksheetSource','dataRef'].includes(node.local)) {
        name='sheet';
        const original=attr(node,name);
        if (!original || key(original)!==key(oldName)) return;
        if (Object.values(node.attributes).some(a=>a.local==='id' && a.uri.endsWith('/relationships'))) dependency();
        value=newName;
        stats.links++;
      }
      if (name && value!==attr(node,name)) patches.push(attribute(xml,start,end,name,value));
    },
    text(value) { if (formula) formula.text+=value; },
    close(name,end) {
      if (!formula || formula.name!==name) return;
      const updated=reference(formula.text);
      if (updated!==formula.text) {
        const close=xml.lastIndexOf('</',end-1);
        if (close<formula.start) dependency();
        patches.push({start:formula.start,end:close,value:engine.escape(updated)});
        if (formula.cell) stats.cells++;
        else stats.links++;
      }
      formula=null;
    }
  });
  return patches.length ? change(xml,patches) : null;
}
module.exports = {rewritePart,isExpression};
