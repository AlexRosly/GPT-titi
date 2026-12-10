// Shared grammar for protected PDF edits. Quoted document text is opaque to the
// parser and language detector and is restored only after the role is known.
const quotes = /«([^«»\r\n]+)»|„([^„“”\r\n]+)[“”]|“([^“”\r\n]+)”|"([^"\r\n]+)"|‘([^‘’\r\n]+)’|(?<![\p{L}\p{N}])'([^'\r\n]+)'(?![\p{L}\p{N}])/gu;
const marker = '⟦[0-9]+⟧';
const decimal = '[0-9٠-٩۰-۹]';
const commonSlots = {
  page:'(?:' + marker + '|' + decimal + '{1,6})',
  filename:'(?:' + marker + '|[\\p{L}\\p{N}_-][\\p{L}\\p{M}\\p{N}_.-]*\\.pdf)',
};
const separator = /^[\s,.:;!?،؛؟]+/u;
function compileClause(pattern, names) {
  const source = pattern.replaceAll(' ', '\\s+').replace(/\{(\w+)\}/g, (_, name) => '(?<' + name + '>' + names[name] + ')');
  return new RegExp('^(?:' + source + ')(?=$|[\\s,.:;!?،؛؟])', 'iu');
}
const contextClauses = [
  '(?:please|будь ласка|proszę|bitte|من فضلك)',
  '(?:(?:у|в) (?:прикріпленому )?(?:PDF|ПДФ)|(?:in|of) (?:the )?(?:attached )?PDF(?: file)?|w (?:załączonym )?(?:pliku )?PDF|(?:in der|in dem|im) (?:angehängten |beigefügten )?PDF(?:-Datei)?|في (?:ملف )?PDF(?: المرفق)?)',
  '(?:(?:на )?сторін(?:ці|ка)|(?:on )?(?:physical )?page|(?:na )?stron(?:ie|a)|(?:auf )?Seite|(?:في )?الصفحة)(?:\\s*[:=]\\s*| ){page}',
];
const deliveryClauses = [
  '(?:поверни (?:відредаговану )?(?:копію|файл|PDF) (?:з назвою|під назвою|як)|return (?:the )?(?:edited )?(?:copy|file|PDF) (?:as|named)|save (?:the (?:edited )?(?:copy|file|PDF) )?as|zwróć (?:edytowaną |poprawioną )?(?:kopię|plik|PDF) (?:pod nazwą|jako)|zapisz (?:plik )?jako|speichere (?:die (?:bearbeitete )?(?:Kopie|Datei) )?als|و?أعد (?:النسخة(?: المعدلة)?|الملف) باسم) {filename}',
  '(?:(?:і |й |та )?поверни (?:відредаговану копію|копію|файл|PDF)|(?:and )?return the (?:edited )?(?:file|copy|PDF)|zwróć (?:plik|kopię)|أعد النسخة)',
  'gib die (?:bearbeitete )?(?:Kopie|Datei) (?:unter dem Namen|als) {filename} zurück',
];
const rowOrColumn = /ряд(?:ку|ок)|колон(?:ці|ка)|стовпці|(?<!\p{L})(?:row|column|wierszu?|wiersz|kolumnie|kolumna|zeile|spalte)(?!\p{L})|الصف(?!حة)|عمود/u;
const namedPdf = /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} _().'’\-]*\.pdf$/iu;
function pageIndex(token) {
  if (!/^[0-9]{1,6}$|^[٠-٩]{1,6}$|^[۰-۹]{1,6}$/u.test(token)) return 0;
  return Number(token.replace(/[٠-٩]/gu, d=>String(d.charCodeAt(0)-0x660))
    .replace(/[۰-۹]/gu, d=>String(d.charCodeAt(0)-0x6f0)));
}

function protect(message) {
  const values = [];
  const prose = message.replace(quotes, (...parts) => {
    values.push(parts.slice(1, 7).find(s => s !== undefined));
    return '⟦' + (values.length-1) + '⟧';
  });
  return {prose, values, forgedMarker:/[⟦⟧]/u.test(message.replace(quotes, ''))};
}

// Every clause must be consumed. Capturing the same role twice would leave
// more than one candidate for a single field, so refuse the command.
function parseClauses(rest, rules, values) {
  const slots = {};
  while (rest) {
    let matched;
    for (const rule of rules) {
      matched = rule.exec(rest);
      if (matched) break;
    }
    if (!matched) return null;
    for (const [role, token] of Object.entries(matched.groups || {})) {
      const ref = /^⟦(\d+)⟧$/u.exec(token);
      const value = ref ? values[Number(ref[1])] : token;
      if (Object.hasOwn(slots, role) || !value || value.trim() !== value || /\p{C}/u.test(value)) return null;
      slots[role] = value;
    }
    rest = rest.slice(matched[0].length).replace(separator,'');
  }
  return slots;
}

module.exports = {
  marker, decimal, commonSlots, compileClause, contextClauses, deliveryClauses,
  rowOrColumn, namedPdf, pageIndex, protect, parseClauses,
};
