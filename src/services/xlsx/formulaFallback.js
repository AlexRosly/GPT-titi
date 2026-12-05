const {validSheetName} = require('../files/office');

const polite = /^(?:please,?\s+)?/.source;
const cell = /(?<cell>[a-z]{1,3}[1-9]\d{0,6})/.source;
const formula = /(?<formula>`?=[\s\S]+)/.source;
const sheet = /(?<sheet>“[^”]+”|«[^»]+»|"[^"]+"|'(?:[^']|'')+')/.source;
const workbook = /the\s+(?<source>attached|previous)\s+workbook/.source;
// Preserve subsequent sentences for normal validation, including restrictions and output names.
const tail = /(?<tail>\.(?:\s+[\s\S]*)?|)$/.source;
const writeFirst = new RegExp([
  polite, '(?:(?:update|edit|change)\\s+', workbook, '\\.\\s+)?',
  '(?:write|enter|put)\\s+(?:the\\s+formula\\s+)?', formula,
  '\\s+(?:to|in|into)\\s+(?:cell\\s+)?', cell, '\\s+on\\s+(?:the\\s+)?', sheet, '\\s+(?:work)?sheet', tail,
].join(''), 'iu');
const cellFirst = new RegExp([
  polite, 'set\\s+(?:cell\\s+)?', cell, '\\s+on\\s+(?:the\\s+)?(?:work)?sheet\\s+', sheet,
  '\\s+to\\s+', formula, '\\s+in\\s+', workbook, tail,
].join(''), 'iu');

function envelope(text) {
  const match = writeFirst.exec(text) || cellFirst.exec(text);
  if (!match) return;
  const {source, formula, cell, sheet, tail} = match.groups;
  const title = sheet.slice(1, -1);
  const name = sheet.startsWith("'") ? title.replace(/''/gu, "'") : title;
  if (!validSheetName(name)) return;
  const target = cell.toUpperCase();
  return {sheet:name, sourceKind:source?.toLowerCase(), body:`In ${target} enter ${formula}${tail}`};
}

module.exports = {envelope};
