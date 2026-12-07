const sheet = 'Копія листопада';
const filename = 'GPTiti_dates_test.xlsx';
const explicitMultiline = `У прикріпленій книзі на аркуші «Копія листопада» зміни клітинки O2:R3.

У O2 запиши =DATE(2024,B2,0)
У P2 запиши =YEAR(O2)
У Q2 запиши =MONTH(O2)
У R2 запиши =DAY(O2)

У O3 запиши =DATE(2024,B3,0)
У P3 запиши =YEAR(O3)
У Q3 запиши =MONTH(O3)
У R3 запиши =DAY(O3)

Решту книги залиш без змін. Поверни файл під назвою GPTiti_dates_test.xlsx. Відповідай англійською.`;
const requests = {
  uk: "У прикріпленій книзі на аркуші «Копія листопада» зміни клітинки O2:R3. У O2 запиши =DATE(2024,B2,0), у P2 запиши =YEAR(O2), у Q2 запиши =MONTH(O2), у R2 запиши =DAY(O2). У рядку 3 змісти відносні посилання на один рядок вниз. Поверни файл під назвою GPTiti_dates_test.xlsx.",
  en: "In the attached workbook, on the sheet “Копія листопада”, change cells O2:R3. In O2 enter =DATE(2024,B2,0), in P2 enter =YEAR(O2), in Q2 enter =MONTH(O2), in R2 enter =DAY(O2). In row 3 shift the relative references down one row. Return the file named GPTiti_dates_test.xlsx.",
  pl: "W załączonym skoroszycie na arkuszu „Копія листопада” zmień komórki O2:R3. W O2 wpisz =DATE(2024,B2,0), w P2 wpisz =YEAR(O2), w Q2 wpisz =MONTH(O2), w R2 wpisz =DAY(O2). W wierszu 3 przesuń odwołania względne o jeden wiersz w dół. Zapisz plik pod nazwą GPTiti_dates_test.xlsx.",
  de: "Ändere in der angehängten Arbeitsmappe auf dem Blatt „Копія листопада“ die Zellen O2:R3. Trage in O2 =DATE(2024,B2,0), in P2 =YEAR(O2), in Q2 =MONTH(O2) und in R2 =DAY(O2) ein. Verschiebe in Zeile 3 die relativen Bezüge um eine Zeile nach unten. Gib die Datei unter dem Namen GPTiti_dates_test.xlsx zurück.",
  ar: "في المصنف المرفق، عدّل الخلايا O2:R3 في ورقة «Копія листопада». اكتب في O2 الصيغة =DATE(2024,B2,0)، وفي P2 الصيغة =YEAR(O2)، وفي Q2 الصيغة =MONTH(O2)، وفي R2 الصيغة =DAY(O2). في الصف 3 أزح المراجع النسبية صفًا واحدًا إلى الأسفل. أعد الملف باسم GPTiti_dates_test.xlsx.",
  mixed: "У прикріпленій книзі на аркуші «Копія листопада» зміни клітинки O2:R3. In O2 enter =DATE(2024,B2,0), у P2 запиши =YEAR(O2), у Q2 запиши =MONTH(O2), у R2 запиши =DAY(O2). У рядку 3 змісти відносні посилання на один рядок вниз. Поверни файл під назвою GPTiti_dates_test.xlsx.",
};

const expected = {
  O2:['DATE(2024,B2,0)',45351], P2:['YEAR(O2)',2024], Q2:['MONTH(O2)',2], R2:['DAY(O2)',29],
  O3:['DATE(2024,B3,0)',45322], P3:['YEAR(O3)',2024], Q3:['MONTH(O3)',1], R3:['DAY(O3)',31],
};

module.exports = {requests,expected,sheet,filename,explicitMultiline};
