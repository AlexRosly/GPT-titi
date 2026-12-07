// Parse the prose around explicit spreadsheet coordinates. Keep user-provided sheet names,
// filenames and formula expressions intact, including punctuation inside Excel literals.
const {safeName} = require('../files/validation');
const {validSheetName} = require('../files/office');
const {stripResponseDirective} = require('../documentJobs/responseLanguage');

const address = '[A-Z]{1,3}[1-9]\\d{0,6}';
const area = address+'(?::'+address+')?';
const quotedSheet = '(?<sheet>«[^«»]+»|“[^“”]+”|„[^„“”]+[“”]|"[^"]+"|\'(?:[^\']|\'\')+\')';
const target = '(?<target>'+area+')';
const pattern = source => new RegExp(source.replace(/ /g,'\\s+'),'iu');
function header(source) {
  return pattern('^'+source.replace('@sheet',()=>quotedSheet).replace('@target',()=>target));
}
const headers = [
  header('(?:[ув] (?<source>попередній|прикріпленій) книзі )?на аркуші @sheet(?: зміни (?:клітинки|клітинку) @target[.:]\\s*|[:,]\\s*)'),
  header('(?:in the (?<source>attached|previous) workbook,? )?on (?:the )?(?:work)?sheet @sheet(?:,? (?:change|edit|update) (?:the )?(?:cells?|range) @target[.:]\\s*|[:,]\\s*)'),
  header('(?:w (?<source>załączonym|poprzednim) skoroszycie,? )?na arkuszu @sheet(?:,? zmień (?:komórki|komórkę|zakres) @target[.:]\\s*|[:,]\\s*)'),
  header('(?:ändere (?:in der (?<source>angehängten|beigefügten|vorherigen) arbeitsmappe )?)?auf dem (?:arbeits)?blatt @sheet(?: (?:die zellen?|den bereich) @target[.:]\\s*|[:,]\\s*)'),
  header('(?:في المصنف (?<source>المرفق|السابق)[،,]? )?(?:عدّل|عدل|غيّر|غير) (?:الخلايا|الخلية|النطاق) @target في (?:ورقة|الورقة) @sheet[.:]\\s*'),
  header('(?:في المصنف (?<source>المرفق|السابق)[،,]? )?في (?:ورقة|الورقة) @sheet[،,:]\\s*'),
  // A qualified Excel address is already a precise scope in any request language.
  header('@sheet!(?='+area+'\\s*[:=])'),

];
const previous = /^(?:попередній|previous|poprzednim|vorherigen|السابق)$/iu;

function scope(message) {
  if(typeof message!=='string' || message.length>8192) return;
  const text=stripResponseDirective(message).trim().replace(/^(?:please|proszę|bitte|будь ласка|من فضلك|رجاءً)[،,]?\s+/iu,'');
  for(const rule of headers) {
    const match=rule.exec(text);
    if(!match) continue;
    const {sheet,target,source}=match.groups;
    const name=sheet.startsWith("'")?sheet.slice(1,-1).replace(/''/gu,"'"):sheet.slice(1,-1);
    if(!validSheetName(name)) return;
    const sourceKind=source?(previous.test(source)?'previous':'attached'):undefined;
    return {sheet:name,target:target?.toUpperCase(),sourceKind,body:text.slice(match[0].length)};
  }
  return require('./formulaFallback').envelope(text);
}

const filename = '(?<filename>"[^"]+\\.xlsx"|«[^»]+\\.xlsx»|“[^”]+\\.xlsx”|„[^“”]+\\.xlsx[“”]|[^\\s"«»“”„/\\\\]+\\.xlsx)';
const outputPhrases = [
  '(?:поверни|збережи) файл (?:під назвою|як) @file',
  '(?:return|save) (?:the )?(?:file|copy|workbook) (?:named|as|under the name) @file',
  '(?:zapisz|zwróć) plik (?:pod nazwą|jako) @file',
  'gib die datei unter dem namen @file zurück',
  'speichere die datei (?:als|unter dem namen) @file',
  'speichern sie (?:sie|die datei) (?:als|unter dem namen) @file',
  'أعد الملف باسم @file',
];
const output = outputPhrases.map(phrase=>pattern('(?:^|[.][\\s]+)'+phrase.replace('@file',()=>filename)+'[.!]?$'));

function requestedOutput(message) {
  if(typeof message!=='string' || message.length>8192) return;
  const text=stripResponseDirective(message).trim();
  for(const rule of output) {
    const match=rule.exec(text);
    if(!match) continue;
    try { return {filename:safeName(match.groups.filename.replace(/^["«“„]|["»“”]$/gu,'')),index:match.index}; }
    catch(error) { if(!error.fileError) throw error; return; }
  }
}

function envelope(message) {
  const location=scope(message);
  if(!location) return;
  const last=requestedOutput(location.body);
  const body=(last?location.body.slice(0,last.index):location.body).replace(/\.$/u,'').trim();
  return {...location,filename:last?.filename,body};
}

// Only separate instructions between complete expressions. Quoted sheet names,
// strings and function arguments may contain every punctuation mark used in prose.
function clauses(text) {
  const parts=[];
  let start=0, quote='', depth=0;
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if(quote) {
      if(ch===quote) {
        if(text[i+1]===quote) i++;
        else quote='';
      }
    } else if(ch==='"' || ch==="'") quote=ch;
    else if(ch==='(') depth++;
    else if(ch===')') { if(--depth<0) return []; }
    else if(!depth && (ch==='\n' || ch==='\r')) {
      const current=text.slice(start,i).trim(), rest=text.slice(i+1).trimStart();
      const firstLine=rest.split(/\r?\n/u,1)[0].replace(/[.;]$/u,'').trim();
      // Separate explicit instructions, never a wrapped expression or quoted
      // literal. Unknown prose stays in the clause and still fails closed.
      if(instruction(current) && (instruction(firstLine) || instruction(rest))) {
        parts.push(current);
        start=i+1;
      }
    }
    else if(!depth && ch===',' && /^in\s+row\s+\d+$/iu.test(text.slice(start,i).trim())) continue;
    else if(!depth && (ch==='.' || ch===',' || ch==='،' || ch===';' || ch==='؛') && /\s/u.test(text[i+1]||'')) {
      parts.push(text.slice(start,i).trim());
      start=i+1;
    } else if(!depth && ch===' ' && /^und\s+in\s/iu.test(text.slice(i+1,i+12))) {
      // German "Trage in A1 …, in B1 … und in C1 … ein" shares one verb.
      parts.push(text.slice(start,i).trim());
      start=i+5;
      i+=4;
    }
  }
  if(quote || depth) return [];
  parts.push(text.slice(start).trim());
  return parts;
}

function statement(source) {
  return pattern('^'+source.replace('@cell',()=>target)+'$');
}
const expression='(?<formula>[`"“«„\']?=[\\s\\S]+?)';
const formulaWrappers = {'`':'`','"':'"','«':'»','“':'”','„':'“”',"'":"'"};
function unquote(formula) {
  const closing=formulaWrappers[formula[0]];
  return closing?.includes(formula.at(-1))?formula.slice(1,-1):formula;
}
const assignments=[
  '(?:[ву]|для) @cell запиши (?:формулу )?#',
  '(?:in|for) @cell (?:enter|write|set|put) (?:the formula )?#',
  '(?:enter|write|put) (?:the formula )?# in(?:to)? (?:cell )?@cell',
  '(?:set|change) (?:cell )?@cell to #',
  'w @cell (?:wpisz|wprowadź) (?:formułę )?#',
  '(?:trage |schreibe )?in @cell (?:die formel )?#(?: ein)?',
  '(?:اكتب في|وفي|في) @cell (?:الصيغة )?#',
  '@cell\\s*[:=]\\s*#',
  '@cell\\s*#',
].map(rule=>statement(rule.replace('#',()=>expression)));
// B2=3.5 describes a numeric value; B2: =3.5 explicitly supplies a formula.
const numericAssignment = pattern('^'+area+'\\s*=\\s*[+-]?(?:\\d+(?:[.,]\\d+)?|[.,]\\d+)$');
function assignment(part) {
  if(numericAssignment.test(part)) return;
  for(const rule of assignments) {
    const match=rule.exec(part);
    if(match) return {type:'set_formula',range:match.groups.target.toUpperCase(),
      formula:unquote(match.groups.formula)};
  }
}

const blankRules=[
  '@cell залиш порожньою','(?:leave|keep) (?:cell )?@cell (?:blank|empty)',
  '(?:pozostaw|zostaw) (?:komórkę )?@cell pustą','(?:lasse?|belasse) (?:die zelle )?@cell leer',
  'اترك (?:الخلية )?@cell فارغة',
].map(statement);
const preserveRules=[
  '@cell залиш без змін','(?:leave|keep) (?:cell )?@cell unchanged','do not (?:change|modify) (?:cell )?@cell',
  '(?:pozostaw|zostaw) (?:komórkę )?@cell bez zmian','(?:lasse?|belasse) (?:die zelle )?@cell unverändert',
  'اترك (?:الخلية )?@cell دون تغيير',
].map(statement);
const preserveRestRules=[
  'решту книги залиш без змін',
  '(?:leave|keep) (?:the )?rest of the workbook unchanged',
].map(rule=>pattern('^'+rule+'$'));
const shifts=[
  '[ув] рядку (\\d+) змісти відносні посилання на один рядок вниз',
  'in row (\\d+),? shift (?:the )?relative references down one row',
  'w wierszu (\\d+) przesuń odwołania względne o jeden wiersz w dół',
  'verschiebe in zeile (\\d+) die relativen bezüge um eine zeile nach unten',
  'في الصف (\\d+) أزح المراجع النسبية صف[ًا]* واحد[ًا]* إلى الأسفل',
].map(rule=>pattern('^'+rule+'$'));

function matchValue(rules,part) {
  for(const rule of rules) {
    const match=rule.exec(part);
    if(match) return match.groups?.target?.toUpperCase()||match[1];
  }
}
function instruction(part) {
  if(preserveRestRules.some(rule=>rule.test(part))) return {preserveRest:true};
  const op=assignment(part);
  if(op) return {op};
  const blank=matchValue(blankRules,part);
  if(blank) return {blank};
  const preserve=matchValue(preserveRules,part);
  if(preserve) return {preserve};
  const row=matchValue(shifts,part);
  if(row) return {shift:Number(row)};
}

module.exports={address,scope,requestedOutput,envelope,clauses,instruction};
