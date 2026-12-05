const {fail} = require('../files/validation');

const dayMs = 86400000;
const epoch1900 = Date.UTC(1899, 11, 31);
const epoch1904 = Date.UTC(1904, 0, 1);
const march1900 = Date.UTC(1900, 2, 1);
const arities = new Map([['DATE', 3], ['YEAR', 1], ['MONTH', 1], ['DAY', 1]]);

function integerPart(value, round) {
  const integer = round(value);
  const nearest = Math.round(value);
  // A 15-digit spreadsheet read can already be on the other side of midnight
  // or of a component's integer boundary. Do not certify an adjacent date.
  if (integer !== nearest && Math.abs(value - nearest) <= Math.max(1,Math.abs(value)) * 1e-14)
    throw fail('XLSX_FORMULA_UNSUPPORTED');
  return integer;
}

function checkedDay(serial, date1904) {
  const day = integerPart(serial, Math.floor);
  if (!Number.isFinite(day) || day < 0 || day > (date1904 ? 2957003 : 2958465))
    throw fail('XLSX_FORMULA_NUMERIC_ERROR');
  return day;
}

function compose(values, date1904) {
  let [year, month, day] = values.map(value => integerPart(value, Math.trunc));
  if (year < 0 || year > 9999) throw fail('XLSX_FORMULA_NUMERIC_ERROR');
  if (year < 1900) year += 1900;
  if (date1904 && year < 1904) throw fail('XLSX_FORMULA_NUMERIC_ERROR');
  // Excel's coercion of arguments beyond the signed 16-bit range varies by argument.
  if (Math.abs(month) > 32766 || Math.abs(day) > 32766) throw fail('XLSX_FORMULA_UNSUPPORTED');
  const first = Date.UTC(year, month - 1, 1);
  const epoch = date1904 ? epoch1904 : epoch1900;
  // Days carry in Excel serial space, including the fictitious 1900-02-29.
  const firstSerial = (first - epoch) / dayMs + (!date1904 && first >= march1900 ? 1 : 0);
  return checkedDay(firstSerial + day - 1, date1904);
}

function evaluate(name, values, date1904) {
  if (name === 'DATE') return compose(values, date1904);
  let serial = checkedDay(values[0], date1904);
  if (!date1904 && (serial === 0 || serial === 60)) {
    if (name === 'YEAR') return 1900;
    if (name === 'MONTH') return serial === 60 ? 2 : 1;
    return serial === 60 ? 29 : 0;
  }
  if (!date1904 && serial > 60) serial--;
  const date = new Date((date1904 ? epoch1904 : epoch1900) + serial * dayMs);
  if (name === 'YEAR') return date.getUTCFullYear();
  if (name === 'MONTH') return date.getUTCMonth() + 1;
  return date.getUTCDate();
}

module.exports = {arities, evaluate};
