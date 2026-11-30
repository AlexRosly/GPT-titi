const formula = require('./formula');
const {column} = require('./policy');
const {key} = require('./structureXml');
const {fail} = require('../files/validation');

const lastRow = 1048576;
const validPosition = (before,count) => Number.isSafeInteger(before) && before>=1 &&
  Number.isSafeInteger(count) && count>=1 && before+count-1<=lastRow;
const unsupported = () => { throw fail('XLSX_INSERT_DEPENDENCY'); };
const qualifier = /^(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{M}\p{N}_.]*))!/u;
const endpoint = /^(\$?[a-z]{1,3})?(\$?[1-9]\d{0,6})?/i;

function rowReferences(book,target,before,count) {
  const targetKey=key(target), names=new Set(book.sheets.map(s=>key(s.name)));
  function row(n) {
    if (!Number.isSafeInteger(n) || n<1 || n>lastRow) unsupported();
    const result=n<before?n:n+count;
    if (result>lastRow) throw fail('XLSX_INSERT_OVERFLOW');
    return result;
  }
  function onTarget(sheet) {
    if (!sheet || !names.has(key(sheet))) unsupported();
    return key(sheet)===targetKey;
  }
  function expression(text,owner) {
    const edits=[];
    try {
      formula.parse(text,0,0,false,(sheet,n,start,length)=>{
        if (onTarget(sheet??owner) && n>=before) edits.push({start,length,value:row(n)});
      });
    } catch (error) {
      if (error.fileError==='XLSX_FORMULA_UNSUPPORTED') unsupported();
      throw error;
    }
    let end=text.length, result='';
    for (let i=edits.length-1;i>=0;i--) {
      const edit=edits[i];
      result=edit.value+text.slice(edit.start+edit.length,end)+result;
      end=edit.start;
    }
    return text.slice(0,end)+result;
  }
  // Read full A1 areas without splitting quoted sheet names at commas or spaces.
  // The second endpoint inherits the first qualifier, just as in a cell formula.
  function areas(text,owner,{defined=false,local=false,builtin=false}={}) {
    if (typeof text!=='string' || !text.length || text.length>32767) unsupported();
    let pos=0, output='';
    function coordinate(defaultSheet) {
      const prefix=qualifier.exec(text.slice(pos));
      if (local && prefix) unsupported();
      let sheet=defaultSheet;
      if (prefix) {
        output+=prefix[0]; pos+=prefix[0].length;
        sheet=prefix[1]?.replace(/''/g,"'")??prefix[2];
      }
      const hit=endpoint.exec(text.slice(pos));
      if (!hit[0]) unsupported();
      const [,letters,digits]=hit;
      if (letters) column(letters.toUpperCase());
      const affected=onTarget(sheet);
      if (defined && !builtin && digits && !digits.startsWith('$')) unsupported(); // relative to the active cell
      const n=digits && Number(digits.replace('$',''));
      if (digits && n>lastRow) unsupported();
      output+=(letters||'')+(digits && affected && n>=before ? (digits.startsWith('$')?'$':'')+row(n) : digits||'');
      pos+=hit[0].length;
      return {sheet,type:letters ? digits?'cell':'column' : 'row'};
    }
    while (pos<text.length) {
      const a=coordinate(owner);
      if (text[pos]===':') {
        output+=':'; pos++;
        const b=coordinate(a.sheet);
        if (key(a.sheet)!==key(b.sheet) || a.type!==b.type) unsupported();
      } else if (a.type!=='cell') unsupported();
      if (pos===text.length) break;
      const separator=(defined?/^\s*,\s*/:/^\s+/).exec(text.slice(pos));
      if (!separator) unsupported();
      pos+=separator[0].length; output+=separator[0];
      if (pos===text.length) unsupported();
    }
    return output;
  }
  return {row,expression,areas};
}
module.exports={rowReferences,validPosition,unsupported};
