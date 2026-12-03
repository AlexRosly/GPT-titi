const {range,column,validCellText}=require('./policy');
const {address}=require('./rangeGeometry');
const {colName}=require('./formula');
const {fail}=require('../files/validation');

function filterGeometry(plan) {
  const invalid=()=>{ throw fail('XLSX_FILTER_RANGE_SCOPE'); };
  let area,keyColumn;
  try {
    area=range(plan.filterRange.toUpperCase());
    if (plan.filterMode==='apply') keyColumn=column(plan.filterColumn.toUpperCase());
  } catch { invalid(); }
  const dataRows=area.r2-area.r1;
  if (!dataRows || !['apply','clear'].includes(plan.filterMode)) invalid();
  if (dataRows>50000) throw fail('XLSX_FILTER_RANGE_LIMIT');
  const geometry={area,filterRange:address(area),filterMode:plan.filterMode,dataRows};
  const {filterOperator,filterValue}=plan;
  if (plan.filterMode==='clear') {
    if ([plan.filterColumn,filterOperator,filterValue].some(v=>v!==undefined)) invalid();
    return geometry;
  }
  if (keyColumn<area.c1 || keyColumn>area.c2 || !['eq','gt','gte','lt','lte'].includes(filterOperator)) invalid();
  if (!Number.isFinite(filterValue) && !(filterOperator==='eq' && validCellText(filterValue,255) && filterValue.length)) invalid();
  return {...geometry,keyColumn,filterColumn:colName(keyColumn),filterOperator,filterValue};
}

module.exports={filterGeometry};
