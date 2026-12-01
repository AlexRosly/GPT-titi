const formula = require('./formula');
const {column} = require('./policy');
const {key} = require('./structureXml');
const {fail} = require('../files/validation');

const lastRow = 1048576, lastColumn = 16384;
const validPosition = (first,count,limit=lastRow) => Number.isSafeInteger(first) && first>=1 &&
  Number.isSafeInteger(count) && count>=1 && first+count-1<=limit;
const unsupported = () => { throw fail('XLSX_INSERT_DEPENDENCY'); };
const qualifier = /^(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{M}\p{N}_.]*))!/u;
const endpoint = /^(\$?[a-z]{1,3})?(\$?[1-9]\d{0,6})?/i;

function columnLetters(n,original) {
  const name=formula.colName(n);
  return original===original.toLowerCase()?name.toLowerCase():name;
}

function gridReferences(book,target,first,count,deleting,columns) {
  const limit=columns?lastColumn:lastRow;
  const targetKey=key(target), names=new Set(book.sheets.map(s=>key(s.name)));
  // Retain the worksheet identity of a lost coordinate. Native readers can then
  // recognize a reference error even when all stored formula results are absent.
  const lostReference="'"+target.replace(/'/g,"''")+"'!#REF!";
  const last=first+count-1;
  function shift(n) {
    if (!Number.isSafeInteger(n) || n<1 || n>limit) unsupported();
    if (n<first) return n;
    if (deleting) return n>last?n-count:null;
    if (n+count>limit) throw fail(columns?'XLSX_COLUMN_OVERFLOW':'XLSX_INSERT_OVERFLOW');
    return n+count;
  }
  // Intersection with surviving coordinates is taken before rewriting either endpoint.
  // This also preserves the original orientation of a descending reference.
  function span(a,b) {
    if (!deleting) return [shift(a),shift(b)];
    const low=Math.min(a,b), high=Math.max(a,b);
    const start=shift(low)===null?last+1:low, end=shift(high)===null?first-1:high;
    if (start>end) return null;
    return a<=b?[shift(start),shift(end)]:[shift(end),shift(start)];
  }
  function onTarget(sheet) {
    if (!sheet || !names.has(key(sheet))) unsupported();
    return key(sheet)===targetKey;
  }
  function expression(text,owner) {
    const references=[], edits=[];
    try {
      formula.parse(text,0,0,false,(sheet,n,at,length,start,rangeEnd,col)=>{
        const end=at+length;
        const point=columns
          ? {sheet:sheet??owner,start,end,n:col.number,at:col.at,length:col.letters.length,letters:col.letters}
          : {sheet:sheet??owner,start,end,n,at,length};
        if (rangeEnd) references.at(-1).push(point);
        else references.push([point]);
      },deleting || columns);
    } catch (error) {
      if (error.fileError==='XLSX_FORMULA_UNSUPPORTED') unsupported();
      throw error;
    }
    for (const points of references) {
      const from=points[0], to=points.at(-1);
      if (!onTarget(from.sheet)) continue;
      const bounds=span(from.n,to.n);
      if (!bounds) {
        edits.push({at:from.start,length:to.end-from.start,value:lostReference});
      } else for (const [i,p] of points.entries()) {
        if (p.n!==bounds[i]) edits.push({at:p.at,length:p.length,value:columns?columnLetters(bounds[i],p.letters):String(bounds[i])});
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
      const c=letters?column(letters.toUpperCase()):null;
      const r=digits?Number(digits.replace('$','')):null;
      if (r>lastRow) unsupported();
      const axis=columns?letters:digits;
      if (defined && !builtin && axis && !axis.startsWith('$')) unsupported();
      const token=axis?.replace('$','')??'';
      const at=columns ? pos-start+Number(letters?.startsWith('$')||false) : pos-start+hit[0].length-token.length;
      pos+=hit[0].length;
      return {sheet,affected:onTarget(sheet),n:columns?c:r,token,at,raw:text.slice(start,pos),
        type:letters ? digits?'cell':'column' : 'row'};
    }
    function render(p,n) {
      if (p.n===n) return p.raw;
      const value=columns?columnLetters(n,p.token):String(n);
      return p.raw.slice(0,p.at)+value+p.raw.slice(p.at+p.token.length);
    }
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
  function frozen(n) {
    if (!n || n<first) return n;
    return deleting?n-Math.min(count,n-first+1):shift(n);
  }
  return {row:columns?n=>n:shift, column:columns?shift:n=>n, expression,areas,
    span,frozenBoundary:frozen,deleting,columns,lostReference};
}

function rowReferences(book,target,first,count,deleting=false) {
  return gridReferences(book,target,first,count,deleting,false);
}

function columnReferences(book,target,first,count,deleting=false) {
  return gridReferences(book,target,first,count,deleting,true);
}
module.exports={rowReferences,columnReferences,validPosition,lastColumn,unsupported};
