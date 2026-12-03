const {range,column}=require('./policy');
const {colName}=require('./formula');
const {fail}=require('../files/validation');

const cellAt=(c,r)=>colName(c)+r;
function address(b) {
  const first=cellAt(b.c1,b.r1), last=cellAt(b.c2,b.r2);
  return first===last?first:first+':'+last;
}
function geometry(source,destination) {
  const invalid=()=>{throw fail('XLSX_COPY_RANGE_POSITION');};
  let from, to;
  try { from=range(source.toUpperCase()); to=range(destination.toUpperCase()); }
  catch { invalid(); }
  const width=from.c2-from.c1+1, height=from.r2-from.r1+1, size=width*height;
  if (destination.includes(':') && (to.c2-to.c1+1!==width || to.r2-to.r1+1!==height)) invalid();
  to={...to,c2:to.c1+width-1,r2:to.r1+height-1};
  if (size>50000 || to.c2>16384 || to.r2>1048576) invalid();
  return {from,to,size,dc:to.c1-from.c1,dr:to.r1-from.r1,sourceRange:address(from),
    destination:cellAt(to.c1,to.r1),destinationRange:address(to)};
}
// Excel Fill Down repeats the top row; Fill Right repeats the left column.
function fillGeometry(value,direction) {
  const invalid=()=>{throw fail('XLSX_FILL_RANGE_POSITION');};
  let area;
  try { area=range(value.toUpperCase()); } catch { invalid(); }
  const from={...area}, to={...area};
  if (direction==='down') {
    if (area.r1===area.r2) invalid();
    from.r2=area.r1;
    to.r1++;
  } else if (direction==='right') {
    if (area.c1===area.c2) invalid();
    from.c2=area.c1;
    to.c1++;
  } else invalid();
  const filledCells=(to.r2-to.r1+1)*(to.c2-to.c1+1);
  if (filledCells>50000) invalid();
  return {from,to,fillRange:address(area),direction,filledCells};
}
function sortGeometry(value,key,direction) {
  const invalid=()=>{throw fail('XLSX_SORT_RANGE_SCOPE');};
  let area, keyColumn;
  try { area=range(value.toUpperCase()); keyColumn=column(key.toUpperCase()); }
  catch { invalid(); }
  if (!['asc','desc'].includes(direction) || keyColumn<area.c1 || keyColumn>area.c2) invalid();
  const sortedRows=area.r2-area.r1+1;
  if (sortedRows*(area.c2-area.c1+1)>50000) throw fail('XLSX_SORT_RANGE_LIMIT');
  return {area,keyColumn,sortRange:address(area),sortColumn:colName(keyColumn),direction,sortedRows};
}
const overlaps=(a,b)=>a.c1<=b.c2 && b.c1<=a.c2 && a.r1<=b.r2 && b.r1<=a.r2;
module.exports={cellAt,address,geometry,fillGeometry,sortGeometry,overlaps};
