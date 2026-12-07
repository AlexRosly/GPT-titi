const ExcelJS = require('exceljs');
const {fail} = require('../files/validation');
const {preview} = require('../files/office');
const {inspectGeneratedXlsx} = require('../files/xlsxStorageIdentity');
const engine = require('./engine');
const formula = require('./formula');

function formatSheet(sheet) {
  sheet.getRow(1).font = {bold: true, color: {argb: 'FF142443'}};
  sheet.getRow(1).fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: 'FFE9EEF5'}};
  for (const column of sheet.columns) {
    let width = 12;
    column.eachCell(cell => {
      width = Math.max(width, Math.min(45, String(cell.result ?? cell.value ?? '').length + 2));
      cell.alignment = {vertical: 'top', wrapText: true};
    });
    column.width = width;
  }
  sheet.autoFilter = {from: {row: 1, column: 1}, to: {row: Math.max(1, sheet.rowCount), column: Math.max(1, sheet.columnCount)}};
  sheet.pageSetup = {paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0};
}

// Resolve against the complete manifest, including sheets and cells appearing
// later in the request. Reading blank references must not allocate Excel cells.
function calculateFormulas(sheets, formulas, date1904) {
  const byName = new Map(sheets.map(sheet => [sheet.name.toLowerCase(), sheet]));
  const calculate = formula.workbookCalculator((item, ref, calculateDependency) => {
    const source = ref.sheet ? byName.get(ref.sheet.toLowerCase()) : item.source;
    if (!source) throw fail('XLSX_FORMULA_SHEET_NOT_FOUND');
    const input = source.rows[ref.r - 1]?.[ref.c - 1] ?? null;
    if (input?.type === 'formula') return calculateDependency(formulas.get(input));
    return input?.type === 'number' ? input.value : input;
  }, false, name => {
    if (!byName.has(name.toLowerCase())) throw fail('XLSX_FORMULA_SHEET_NOT_FOUND');
  }, date1904);
  for (const item of formulas.values()) {
    item.cell.value = {formula: item.formula.expression, result: calculate(item)};
  }
}

function verifiedPreview(manifest, buffer, formulas) {
  // Read the serialized numbers directly. A date-styled value imported as a JS
  // Date loses its sub-millisecond precision and cannot represent 1900-02-29.
  const saved = engine.load(buffer);
  if (saved.date1904 !== Boolean(manifest.date1904)) throw fail('XLSX_VERIFICATION_FAILED');
  const sheets = manifest.sheets.map((source, i) => {
    if (saved.sheets[i]?.name !== source.name) throw fail('XLSX_VERIFICATION_FAILED');
    const sheet = engine.sheetData(saved,source.name,{readShared:true});
    const stored = new Map(sheet.rows.map(row => [row.r,row]));
    const rows = source.rows.map((row, r) => {
      const span = stored.get(r+1);
      const cells = span && engine.cells(saved,sheet.xml.slice(span.start,span.end),span.r,sheet.shared);
      return row.map((input, c) => {
        const cell = cells?.get(c+1), expected = formulas.get(input);
        const value = cell?.value ?? null;
        const target = expected ? expected.result : input?.type === 'number' ? input.value : input;
        const style = saved.styles[Number(cell?.style || 0)];
        const numberFormat = style?.numberFormatId === 0 ? 'General' : style?.numberFormat;
        const matchesFormula = expected ? cell?.definition?.type === 'normal' &&
          cell.definition.expression === expected.formula.expression : !cell?.formula;
        if (value !== target || !matchesFormula || cell?.type === 'e' || cell?.type === 'd' ||
            (input?.numberFormat && numberFormat !== input.numberFormat)) {
          throw fail('XLSX_VERIFICATION_FAILED ('+source.name+'!'+formula.colName(c+1)+(r+1)+')');
        }
        return value;
      });
    });
    return {name: sheet.name, rows};
  });
  return preview('xlsx', {sheets});
}

module.exports = async function generate(manifest, maxBytes) {
  const book = new ExcelJS.Workbook();
  book.creator = 'GPTiti';
  book.properties.date1904 = manifest.date1904 ?? false;
  const formulas = new Map();
  let hasTypedCells = false;
  for (const source of manifest.sheets) {
    const sheet = book.addWorksheet(source.name, {views: [{state: 'frozen', ySplit: 1}]});
    source.rows.forEach((row, r) => row.forEach((input, c) => {
      const cell = sheet.getCell(r + 1, c + 1);
      if (input?.type) {
        hasTypedCells = true;
        if (input.numberFormat) cell.numFmt = input.numberFormat;
      }
      if (input?.type === 'formula') {
        const parsed = formula.atCell(source.name, cell.address, () => formula.parse(input.formula));
        formulas.set(input, {source, sheetName: source.name, ref: cell.address, cell, formula: parsed});
      } else if (typeof input === 'string') {
        cell.value = engine.encodeCellText(input);
      } else {
        cell.value = input?.type === 'number' ? input.value : input;
      }
    }));
  }
  if (formulas.size) {
    calculateFormulas(manifest.sheets, formulas, book.properties.date1904);
    book.calcProperties.fullCalcOnLoad = true;
  }
  book.worksheets.forEach(formatSheet);
  const serialized = Buffer.from(await book.xlsx.writeBuffer());
  if (serialized.length > maxBytes) throw fail('FILE_TOO_LARGE');
  // ExcelJS assigns wall-clock times to ZIP members; retain workbook metadata
  // and normalize only container headers before verifying the published bytes.
  const buffer = inspectGeneratedXlsx(serialized)?.canonical ?? serialized;
  if (!hasTypedCells && manifest.date1904 === undefined) return {buffer, generatedPreview: preview('xlsx', manifest)};

  return {buffer, generatedPreview: verifiedPreview(manifest, buffer, formulas)};
};
