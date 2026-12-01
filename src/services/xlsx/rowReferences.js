const formula = require('./formula');
const {column} = require('./policy');
const {key} = require('./structureXml');
const {fail} = require('../files/validation');

const lastRow = 1048576;
const validPosition = (first,count) => Number.isSafeInteger(first) && first>=1 &&
  Number.isSafeInteger(count) && count>=1 && first+count-1<=lastRow;
const unsupported = () => { throw fail('XLSX_INSERT_DEPENDENCY'); };
const qualifier = /^(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{M}\p{N}_.]*))!/u;
const endpoint = /^(\$?[a-z]{1,3})?(\$?[1-9]\d{0,6})?/i;

function rowReferences(book,target,first,count,deleting=false) {
  const targetKey=key(target), names=new Set(book.sheets.map(s=>key(s.name)));
  // Retain the worksheet identity of a lost coordinate. Native readers can then
  // recognize a reference error even when all stored formula results are absent.
  const lostReference="'"+target.replace(/'/g,"''")+"'!#REF!";
  const last=first+count-1;
  function row(n) {
    if (!Number.isSafeInteger(n) || n<1 || n>lastRow) unsupported();
    if (n<first) return n;
    if (deleting) return n>last?n-count:null;
    if (n+count>lastRow) throw fail('XLSX_INSERT_OVERFLOW');
    return n+count;
  }
  // Intersection with surviving rows is taken before rewriting either endpoint.
  // This also preserves the original orientation of a descending reference.
  function span(a,b) {
    if (!deleting) return [row(a),row(b)];
    const low=Math.min(a,b), high=Math.max(a,b);
    const start=row(low)===null?last+1:low, end=row(high)===null?first-1:high;
    if (start>end) return null;
    return a<=b?[row(start),row(end)]:[row(end),row(start)];
  }
  function onTarget(sheet) {
    if (!sheet || !names.has(key(sheet))) unsupported();
    return key(sheet)===targetKey;
  }
  function expression(text,owner) {
    const references=[], edits=[];
    try {
      formula.parse(text,0,0,false,(sheet,n,at,length,start,rangeEnd)=>{
        const point={sheet:sheet??owner,n,at,length,start};
        if (rangeEnd) references.at(-1).push(point);
        else references.push([point]);
      },deleting);
    } catch (error) {
      if (error.fileError==='XLSX_FORMULA_UNSUPPORTED') unsupported();
      throw error;
    }
    for (const points of references) {
      const from=points[0], to=points.at(-1);
      if (!onTarget(from.sheet)) continue;
      const bounds=span(from.n,to.n);
      if (!bounds) {
        edits.push({at:from.start,length:to.at+to.length-from.start,value:lostReference});
      } else for (const [i,p] of points.entries()) {
        if (p.n!==bounds[i]) edits.push({at:p.at,length:p.length,value:String(bounds[i])});
      }
    }
    let pos=0, output='';
    for (const edit of edits) {
      output+=text.slice(pos,edit.at)+edit.value;
      pos=edit.at+edit.length;
    }
    return output+text.slice(pos);
  }
  // Print areas and sqref lists can include quoted sheet names containing commas
  // or spaces. Read each complete area and keep the spelling of surviving references.
  function areas(text,owner,{defined=false,local=false,builtin=false,anchor=false}={}) {
    if (typeof text!=='string' || !text.length || text.length>32767) unsupported();
    let pos=0, output='', separator='';
    function coordinate(defaultSheet) {
      const start=pos, prefix=qualifier.exec(text.slice(pos));
      if (local && prefix) unsupported();
      let sheet=defaultSheet;
      if (prefix) {
        pos+=prefix[0].length;
        sheet=prefix[1]?.replace(/''/g,"'")??prefix[2];
      }
      const hit=endpoint.exec(text.slice(pos));
      if (!hit[0]) unsupported();
      const [,letters,digits]=hit;
      if (letters) column(letters.toUpperCase());
      const affected=onTarget(sheet);
      if (defined && !builtin && digits && !digits.startsWith('$')) unsupported();
      const n=digits?Number(digits.replace('$','')):null;
      if (n>lastRow) unsupported();
      pos+=hit[0].length;
      return {sheet,affected,n,raw:text.slice(start,pos),type:letters ? digits?'cell':'column' : 'row'};
    }
    const render=(p,n)=>p.n===n?p.raw:p.raw.replace(/\d+$/u,String(n));
    while (pos<text.length) {
      const a=coordinate(owner);
      let b;
      if (text[pos]===':') {
        pos++;
        b=coordinate(a.sheet);
        if (key(a.sheet)!==key(b.sheet) || a.type!==b.type) unsupported();
      } else if (a.type!=='cell') unsupported();
      let bounds=[a.n,b?.n??a.n];
      if (a.affected && a.n!==null) bounds=span(...bounds);
      if (!bounds && anchor) bounds=[first,first];
      if (bounds) {
        if (output) output+=separator;
        output+=render(a,bounds[0])+(b?':'+render(b,bounds[1]):'');
      }
      if (pos===text.length) break;
      const match=(defined?/^\s*,\s*/:/^\s+/).exec(text.slice(pos));
      if (!match) unsupported();
      pos+=match[0].length; separator=match[0];
      if (pos===text.length) unsupported();
    }
    return output;
  }
  function frozenRows(n) {
    if (!n || n<first) return n;
    return deleting?n-Math.min(count,n-first+1):row(n);
  }
  return {row,expression,areas,frozenRows,deleting,lostReference};
}
module.exports={rowReferences,validPosition,unsupported};
