const messages = {
  uk: {
    noCopy:'Відредаговану копію не видано.',
    success:'Відредагований PDF додано. Перевірено одну клітинку таблиці. Порівняно сторінок — {pages}.',
    address:'Уточни фізичну сторінку, ключ рядка, назву колонки, точне старе й нове значення для однієї клітинки.',
    source:'Прикріпи один вихідний PDF для цієї правки.',
    filename:'Укажи одну назву нової копії з розширенням .pdf.',
    missing:'Перевір номер сторінки, ключ рядка й назву колонки. Таку клітинку не знайдено.',
    ambiguous:'Цій адресі відповідають кілька клітинок. Уточни, яку саме змінити.',
    stale:'У вибраній клітинці інше число. Уточни його точне поточне написання.',
    fit:'Нове число не вміщується зі збереженням меж та вирівнювання клітинки.',
    unsupported:'Не вдалося підтвердити текстовий шар, шрифт або формат числа для цієї правки.',
    failed:'Підтвердити відредаговану копію PDF не вдалося.',
  },
  en: {
    noCopy:'No edited copy was delivered.',
    success:'Edited PDF attached. Verified one table cell. Number of pages compared — {pages}.',
    address:'Specify the physical page, row key, column heading, exact old value and new value for one cell.',
    source:'Attach one source PDF for this edit.',
    filename:'Specify one new filename ending in .pdf.',
    missing:'Check the page, row key and column heading. The requested cell was not found.',
    ambiguous:'Several cells match this address. Specify which one to change.',
    stale:'The selected cell contains a different number. Specify its exact current text.',
    fit:'The new number does not fit within the cell with the original alignment.',
    unsupported:'The text layer, font or number format could not be verified for this edit.',
    failed:'The edited PDF could not be verified.',
  },
  pl: {
    noCopy:'Nie przekazano zmienionej kopii.',
    success:'Załączono zmieniony PDF. Sprawdzono jedną komórkę tabeli. Liczba porównanych stron wynosi {pages}.',
    address:'Podaj numer strony pliku, klucz wiersza, nagłówek kolumny oraz dokładną starą i nową wartość jednej komórki.',
    source:'Dołącz jeden źródłowy plik PDF do edycji.',
    filename:'Podaj jedną nową nazwę pliku z rozszerzeniem .pdf.',
    missing:'Sprawdź numer strony, klucz wiersza i nagłówek kolumny. Nie znaleziono wskazanej komórki.',
    ambiguous:'Do tego adresu pasuje kilka komórek. Wskaż tę, którą chcesz zmienić.',
    stale:'W wybranej komórce jest inna liczba. Podaj jej dokładny obecny zapis.',
    fit:'Nowa liczba nie mieści się w komórce z zachowaniem pierwotnego wyrównania.',
    unsupported:'Nie udało się potwierdzić warstwy tekstowej, czcionki lub formatu liczby dla tej zmiany.',
    failed:'Nie udało się zweryfikować zmienionej kopii PDF.',
  },
  de: {
    noCopy:'Es wurde keine bearbeitete Kopie ausgegeben.',
    success:'Die bearbeitete PDF-Datei ist angehängt. Eine Tabellenzelle wurde überprüft. Anzahl der verglichenen Seiten — {pages}.',
    address:'Gib die physische Seite, den Zeilenschlüssel, die Spaltenüberschrift sowie den genauen alten und neuen Wert einer Zelle an.',
    source:'Hänge für diese Änderung eine PDF-Quelldatei an.',
    filename:'Gib einen neuen Dateinamen mit der Endung .pdf an.',
    missing:'Prüfe die Seite, den Zeilenschlüssel und die Spaltenüberschrift. Die angegebene Zelle wurde nicht gefunden.',
    ambiguous:'Mehrere Zellen entsprechen dieser Angabe. Gib an, welche geändert werden soll.',
    stale:'Die ausgewählte Zelle enthält eine andere Zahl. Gib ihre genaue aktuelle Schreibweise an.',
    fit:'Die neue Zahl passt mit der ursprünglichen Ausrichtung nicht in die Zelle.',
    unsupported:'Die Textebene, die Schrift oder das Zahlenformat konnte für diese Änderung nicht bestätigt werden.',
    failed:'Die bearbeitete PDF-Kopie konnte nicht überprüft werden.',
  },
  ar: {
    noCopy:'لم تُسلَّم نسخة معدلة.',
    success:'أُرفقت نسخة PDF المعدلة. تم التحقق من خلية واحدة في الجدول. بلغ عدد الصفحات التي تمت مقارنتها {pages}.',
    address:'حدّد رقم الصفحة الفعلي ورمز الصف وعنوان العمود والقيمة القديمة والجديدة بدقة لخلية واحدة.',
    source:'أرفق ملف PDF أصليًا واحدًا لهذا التعديل.',
    filename:'حدّد اسمًا جديدًا واحدًا للنسخة بامتداد ‎.pdf.',
    missing:'تحقّق من رقم الصفحة ورمز الصف وعنوان العمود. لم يُعثر على الخلية المطلوبة.',
    ambiguous:'تطابق هذه البيانات أكثر من خلية. حدّد الخلية المراد تعديلها.',
    stale:'تحتوي الخلية المحددة على رقم مختلف. اكتب قيمته الحالية كما تظهر تمامًا.',
    fit:'لا يتّسع الحقل للرقم الجديد مع الحفاظ على المحاذاة الأصلية.',
    unsupported:'تعذّر التحقق من طبقة النص أو الخط أو تنسيق الرقم لهذا التعديل.',
    failed:'تعذّر التحقق من نسخة PDF المعدلة.',
  },
};

const errors = {
  PDF_CELL_ADDRESS:'address', PDF_CELL_SELECTOR:'address', PDF_CELL_SOURCE:'source',
  PDF_CELL_SOURCE_MISMATCH:'source', PDF_CELL_NEW_FILENAME_REQUIRED:'filename',
  PDF_CELL_PAGE:'missing', PDF_CELL_NOT_FOUND:'missing', PDF_CELL_AMBIGUOUS:'ambiguous',
  PDF_CELL_VALUE_MISMATCH:'stale', PDF_CELL_FIT:'fit', PDF_CELL_GLYPH:'unsupported',
  PDF_CELL_STYLE:'unsupported', PDF_CELL_TEXT_LAYER_REQUIRED:'unsupported',
  PDF_CELL_NUMERIC_VALUE:'unsupported', PDF_CELL_UNSUPPORTED:'unsupported',
};

function problem(plan, reason) {
  const text = messages[plan.responseLanguage] || messages.en;
  return text[errors[reason] || 'failed'] + ' ' + text.noCopy;
}

function success(plan, evidence) {
  return (messages[plan.responseLanguage] || messages.en).success.replace('{pages}', String(evidence.pages));
}

module.exports = {success, problem};
