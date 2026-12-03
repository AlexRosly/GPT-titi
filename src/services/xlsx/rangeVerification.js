const engine=require('./engine');
const {isDeepStrictEqual}=require('node:util');
const {fail}=require('../files/validation');

const invalid=()=>{throw fail('XLSX_VERIFICATION_FAILED');};

module.exports=function verify(original,book,plan,target,bounds,expected) {
  let verifiedFormulas=0;
  for (const info of book.sheets) {
    const sheet=engine.sheetData(book,info.name,{readShared:true});
    const inTarget=info.path===target.path;
    const states=plan.sheets.get(info.name.toUpperCase()).cells;
    const changed=!original.parts.get(info.path).equals(book.parts.get(info.path));
    const before=changed && engine.sheetData(original,info.name,{readShared:true});
    let oldIndex=0;
    const inBlock=(row,column)=>inTarget && bounds && row>=bounds.r1 && row<=bounds.r2 && column>=bounds.c1 && column<=bounds.c2;
    const checked=new Set();
    for (const row of sheet.rows) {
      const values=engine.cells(book,sheet.xml.slice(row.start,row.end),row.r,sheet.shared);
      const oldRow=before && before.rows[oldIndex];
      if (oldRow && oldRow.r<row.r) invalid();
      const previous=oldRow?.r===row.r?engine.cells(original,before.xml.slice(oldRow.start,oldRow.end),row.r,before.shared):new Map();
      if (oldRow?.r===row.r) oldIndex++;
      for (const cell of values.values()) {
        if (cell.formula) {
          const state=states.get(cell.ref);
          if (!state?.formula || state.result!==cell.value || cell.value==='#REF!' && cell.type!=='e') invalid();
          verifiedFormulas++;
        }
        if (!inBlock(row.r,cell.col)) {
          if (before) {
            const old=previous.get(cell.col);
            if (!old || old.style!==cell.style || old.formula!==cell.formula ||
                (cell.formula?!isDeepStrictEqual(cell.definition,old.definition):cell.type!==old.type || cell.value!==old.value)) invalid();
            previous.delete(cell.col);
          }
          continue;
        }
        const want=expected.get(cell.ref);
        if (!want || (cell.style??target.inherited(row.r,cell.col))!==want.style) invalid();
        if (want.expression!==undefined) {
          if (cell.definition?.type!=='normal' || cell.definition.expression!==want.expression) invalid();
        } else if (cell.formula || cell.type!==want.type || cell.value!==want.value) invalid();
        checked.add(cell.ref);
      }
      for (const col of previous.keys()) if (!inBlock(row.r,col)) invalid();
    }
    if (before && oldIndex!==before.rows.length) invalid();
    if (inTarget && checked.size!==expected.size) invalid();
  }
  return verifiedFormulas;
};
