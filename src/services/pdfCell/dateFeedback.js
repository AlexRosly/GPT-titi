const shared = require('./numberFeedback');

const messages = {
  uk: {
    success: 'Відредагований PDF додано. Перевірено одну заміну дати. Порівняно сторінок — {pages}.',
    syntax: 'Вкажи номер сторінки у файлі, точний заголовок розділу, стару й нову дати у форматі ДД.ММ.РРРР.',
    section: 'Перевір номер сторінки і точний заголовок розділу. Потрібний розділ не знайдено.',
    missing: 'У вказаному розділі не знайдено старої дати. Перевір, як саме вона записана.',
    ambiguous: 'Знайдено кілька відповідників. Уточни, який саме заголовок або входження дати потрібно змінити.',
    unchanged: 'Укажи нову дату, яка відрізняється від початкової.',
    protected: 'Для цієї правки потрібна доступна для редагування копія PDF без шифрування.',
    structure: 'Редактор не підтримує структуру цього PDF для точкової заміни дати.',
    sourceChanged: 'Вихідний PDF змінився. Прикріпи версію, яку потрібно відредагувати.',
    fit: 'Нову дату не вдалося розмістити зі збереженням верстки.',
    unsupported: 'Для цієї правки потрібен PDF із доступним текстовим шаром і шрифтом, що підтримує нову дату.',
    limit: 'PDF перевищує допустимий розмір файла або кількість сторінок для цієї правки.',
    noCopy: 'Відредаговану копію не видано.',
  },
  en: {
    success: 'Edited PDF attached. Verified one date replacement. Number of pages compared — {pages}.',
    syntax: 'Specify the page number in the file, the exact section heading, the old date and the new date in DD.MM.YYYY format.',
    section: 'Check the page number and exact section heading. The requested section was not found.',
    missing: 'The old date was not found in the specified section. Check how it is written in the PDF.',
    ambiguous: 'Several matches were found. Specify which heading or occurrence of the date to change.',
    unchanged: 'Specify a new date that differs from the original.',
    protected: 'Attach an editable, unencrypted PDF for this change.',
    structure: 'This PDF structure is not supported for an exact date replacement.',
    sourceChanged: 'The source PDF has changed. Attach the version you want to edit.',
    fit: 'The new date could not be placed while preserving the layout.',
    unsupported: 'This edit requires a readable PDF text layer and a font that supports the new date.',
    limit: 'The PDF exceeds the file size or page limit for this edit.',
    noCopy: 'No edited copy was delivered.',
  },
  pl: {
    success: 'Załączono zmieniony PDF. Sprawdzono jedną zmianę daty. Liczba porównanych stron wynosi {pages}.',
    syntax: 'Podaj numer strony w pliku, dokładny nagłówek sekcji oraz starą i nową datę w formacie DD.MM.RRRR.',
    section: 'Sprawdź numer strony i dokładny nagłówek sekcji. Nie znaleziono wskazanej sekcji.',
    missing: 'We wskazanej sekcji nie znaleziono starej daty. Sprawdź jej dokładny zapis.',
    ambiguous: 'Znaleziono kilka dopasowań. Wskaż nagłówek lub wystąpienie daty do zmiany.',
    unchanged: 'Podaj nową datę różniącą się od pierwotnej.',
    protected: 'Do tej zmiany dołącz edytowalny, niezaszyfrowany plik PDF.',
    structure: 'Struktura tego pliku PDF nie jest obsługiwana przy punktowej zmianie daty.',
    sourceChanged: 'Źródłowy PDF uległ zmianie. Dołącz wersję, którą chcesz edytować.',
    fit: 'Nie udało się wstawić nowej daty z zachowaniem układu strony.',
    unsupported: 'Ta zmiana wymaga czytelnej warstwy tekstowej PDF i czcionki obsługującej znaki nowej daty.',
    limit: 'PDF przekracza limit rozmiaru pliku lub liczby stron dla tej zmiany.',
    noCopy: 'Nie przekazano zmienionej kopii.',
  },
  de: {
    success: 'Die bearbeitete PDF-Datei ist angehängt. Eine Datumsänderung wurde überprüft. Anzahl der verglichenen Seiten — {pages}.',
    syntax: 'Gib die Seitennummer in der Datei, die genaue Abschnittsüberschrift sowie das alte und neue Datum im Format TT.MM.JJJJ an.',
    section: 'Prüfe die Seitennummer und den genauen Wortlaut der Abschnittsüberschrift. Der angegebene Abschnitt wurde nicht gefunden.',
    missing: 'Das alte Datum wurde im angegebenen Abschnitt nicht gefunden. Prüfe die genaue Schreibweise.',
    ambiguous: 'Es gibt mehrere Treffer. Gib an, welche Überschrift oder welche Datumsangabe gemeint ist.',
    unchanged: 'Gib ein neues Datum an, das sich vom bisherigen unterscheidet.',
    protected: 'Hänge für diese Änderung eine bearbeitbare, unverschlüsselte PDF-Datei an.',
    structure: 'Die Struktur dieser PDF-Datei wird für eine gezielte Datumsänderung nicht unterstützt.',
    sourceChanged: 'Die PDF-Quelldatei hat sich geändert. Hänge die zu bearbeitende Version an.',
    fit: 'Das neue Datum lässt sich nicht unter Beibehaltung des Layouts einfügen.',
    unsupported: 'Für diese Änderung sind eine lesbare Textebene und eine Schrift mit den Zeichen des neuen Datums erforderlich.',
    limit: 'Die PDF-Datei überschreitet die zulässige Dateigröße oder Seitenzahl für diese Änderung.',
    noCopy: 'Es wurde keine bearbeitete Kopie ausgegeben.',
  },
  ar: {
    success: 'أُرفقت نسخة PDF المعدلة. تم التحقق من تغيير تاريخ واحد. عدد الصفحات التي تمت مقارنتها هو {pages}.',
    syntax: 'حدّد رقم الصفحة في الملف وعنوان القسم كما كُتب، ثم اكتب التاريخ القديم والجديد بصيغة يوم.شهر.سنة (DD.MM.YYYY).',
    section: 'تحقّق من رقم الصفحة والنص الدقيق لعنوان القسم. لم يُعثر على القسم المطلوب.',
    missing: 'لم يُعثر على التاريخ القديم في القسم المحدد. تحقّق من طريقة كتابته في المستند.',
    ambiguous: 'وُجد أكثر من تطابق. حدّد العنوان المقصود أو الموضع الذي تريد تغيير التاريخ فيه.',
    unchanged: 'أدخل تاريخًا جديدًا يختلف عن التاريخ الأصلي.',
    protected: 'أرفق ملف PDF قابلًا للتحرير وغير مشفّر لإجراء هذا التعديل.',
    structure: 'بنية ملف PDF هذا غير مدعومة لاستبدال التاريخ في موضع محدد.',
    sourceChanged: 'تغيّر ملف PDF الأصلي. أرفق النسخة التي تريد تعديلها.',
    fit: 'تعذّر إدراج التاريخ الجديد مع الحفاظ على تنسيق الصفحة.',
    unsupported: 'يتطلب هذا التعديل طبقة نصية قابلة للقراءة وخطًا يدعم أحرف التاريخ الجديد.',
    limit: 'يتجاوز ملف PDF الحد المسموح به لحجم الملف أو عدد الصفحات لهذا التعديل.',
    noCopy: 'لم تُسلَّم نسخة معدلة.',
  },
};

const errors = {
  PDF_CELL_TEXT_SYNTAX: 'syntax',
  PDF_CELL_TEXT_SCOPE: 'section',
  PDF_CELL_TEXT_NOT_FOUND: 'missing',
  PDF_CELL_TEXT_AMBIGUOUS: 'ambiguous',
  PDF_CELL_TEXT_NO_CHANGE: 'unchanged',
  PDF_CELL_ENCRYPTED: 'protected',
  PDF_CELL_UNSUPPORTED: 'structure',
  PDF_CELL_SOURCE_MISMATCH: 'sourceChanged',
  PDF_CELL_TEXT_FIT: 'fit',
  PDF_CELL_TEXT_LAYER: 'unsupported',
  PDF_CELL_TEXT_STYLE: 'unsupported',
  PDF_CELL_TEXT_GLYPH: 'unsupported',
  PDF_CELL_PAGES: 'limit',
  PDF_CELL_SIZE: 'limit',
};

function success(plan, evidence) {
  const text = messages[plan.responseLanguage] || messages.en;
  return text.success.replace('{pages}', String(evidence.pages));
}

function problem(plan, reason) {
  if (reason === 'PDF_CELL_SOURCE' || reason === 'PDF_CELL_NEW_FILENAME_REQUIRED') {
    return shared.problem(plan, reason);
  }
  const text = messages[plan.responseLanguage] || messages.en;
  const key = errors[reason];
  return key ? text[key] + ' ' + text.noCopy : shared.problem(plan, 'PDF_CELL_UNVERIFIED');
}

module.exports = {success, problem};
