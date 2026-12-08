"""Edit selected numeric text objects in a ruled, digital PDF table."""

from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
import hashlib
import io
import json
import math
import re
import unicodedata

import pdfplumber
import pypdfium2 as pdfium
from PIL import ImageChops
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, ByteStringObject, FloatObject, TextStringObject


class Rejected(ValueError):
    pass


def require(condition, code):
    if not condition:
        raise Rejected(code)


def open_source(data):
    require(isinstance(data, bytes) and 0 < len(data) <= 5 * 1024**2, 'PDF_CELL_SIZE')
    reader = PdfReader(io.BytesIO(data), strict=True)
    require(not reader.is_encrypted, 'PDF_CELL_ENCRYPTED')
    root = reader.trailer['/Root']
    require(not any(key in root for key in ('/AcroForm', '/Perms', '/OpenAction', '/AA', '/OCProperties',
                                            '/Names', '/StructTreeRoot', '/Collection', '/AF')),
            'PDF_CELL_UNSUPPORTED')
    require(1 <= len(reader.pages) <= 12, 'PDF_CELL_PAGES')
    for page in reader.pages:
        require(not page.rotation and not any(key in page for key in ('/Annots', '/AA', '/UserUnit')),
                'PDF_CELL_UNSUPPORTED')
        box = tuple(float(x) for x in page.mediabox)
        require(box[:2] == (0, 0) and tuple(float(x) for x in page.cropbox) == box
                and all(1 <= n <= 1000 for n in box[2:]), 'PDF_CELL_UNSUPPORTED')
    return reader


def tables_on(page):
    result = []
    for table in page.find_tables():
        values = table.extract()
        # Only alphabetic Arabic labels need right-to-left spatial reading.
        # Never reverse a numeric value, an ASCII row key, or a mixed-script run.
        rtl = [(i, j) for i, row in enumerate(values) for j, text in enumerate(row)
               if text and all(ch.isspace() or unicodedata.bidirectional(ch) in ('AL', 'NSM')
                               for ch in text)]
        if rtl:
            logical = table.extract(char_dir='rtl', char_dir_render='ltr')
            for i, j in rtl:
                values[i][j] = ''.join(unicodedata.normalize('NFKC', ch)
                    if 0xfb50 <= ord(ch) <= 0xfdff or 0xfe70 <= ord(ch) <= 0xfeff else ch
                    for ch in logical[i][j])
        result.append((table, values))
    return result


def locate(page, row_key, column, old, *, tables=None):
    if tables is None:
        tables = tables_on(page)
    matches = []
    for table, values in tables:
        if not values or len(values[0]) < 2:
            continue
        header = values[0]
        if column not in header:
            continue
        require(header.count(column) == 1, 'PDF_CELL_AMBIGUOUS')
        col = header.index(column)
        for row, geometry in zip(values[1:], table.rows[1:]):
            # The row key can be at either physical edge of a mirrored table.
            keys = [k for k in (0, len(row) - 1) if k != col
                    and row[k] == row_key]
            require(len(keys) < 2, 'PDF_CELL_AMBIGUOUS')
            if keys:
                matches.append((geometry.cells[col], row[col]))
    require(len(matches) == 1, 'PDF_CELL_AMBIGUOUS' if matches else 'PDF_CELL_NOT_FOUND')
    bbox, value = matches[0]
    require(bbox is not None and value == old, 'PDF_CELL_VALUE_MISMATCH')
    return bbox


def char_in(char, box):
    x, y = (char['x0'] + char['x1']) / 2, (char['top'] + char['bottom']) / 2
    return box[0] < x < box[2] and box[1] < y < box[3]


def target_text(page, box):
    return ''.join(c['text'] for c in page.chars if char_in(c, box))


def source_bytes(value):
    if isinstance(value, TextStringObject):
        return value.original_bytes
    if isinstance(value, ByteStringObject):
        return bytes(value)
    return None


def slot(args, operator):
    if operator == b'Tj' and len(args) == 1:
        return args
    if operator == b'TJ' and len(args) == 1 and isinstance(args[0], ArrayObject) and len(args[0]) == 1:
        return args[0]
    return None


def rewritten(reader, index, ids, value, only_page=False):
    writer = PdfWriter()
    if only_page:
        page = writer.add_page(reader.pages[index])
    else:
        writer.clone_document_from_reader(reader)
        page = writer.pages[index]
    replace_operands(page, {i: value for i in ids})
    return write_pdf(writer)


def replace_operands(page, changes):
    stream = page.get_contents()
    ops = stream.operations
    for index, value in changes.items():
        args, operator = ops[index]
        slot(args, operator)[0] = ByteStringObject(value)
    stream.operations = ops
    page.replace_contents(stream)


def write_pdf(writer):
    data = io.BytesIO()
    writer.write(data)
    return data.getvalue()


def anchor(box, left, right):
    left_gap, right_gap = left - box[0], box[2] - right
    if abs(left_gap - right_gap) <= 1:
        return 0.5
    return 1 if right_gap < left_gap else 0


def number_operation(runs, height, box, change):
    from text_edit import encode_font
    # Use the existing document font and its actual character map. The editor
    # accepts a complete horizontal number in one text-showing instruction.
    hits = []
    for run, index in runs.items():
        selected = [c for c in run.chars if box[0] < (c.x0+c.x1)/2 < box[2] and
                    box[1] < height-(c.y0+c.y1)/2 < box[3]]
        if selected:
            hits.append((index, run, selected))
    require(len(hits) == 1, 'PDF_CELL_UNSUPPORTED')
    index, run, chars = hits[0]
    require(chars == run.chars and ''.join(c.get_text() for c in chars) == change.old
            and all(a.x0 < b.x0 and a.matrix[5] == b.matrix[5] for a, b in zip(chars, chars[1:])),
            'PDF_CELL_UNSUPPORTED')
    strings = [i for i, item in enumerate(run.content) if isinstance(item, bytes) and item]
    require(strings, 'PDF_CELL_UNSUPPORTED')
    # Retain positioning already present in a TJ, including copies previously edited.
    leading = sum(n for n in run.content[:strings[0]] if isinstance(n, (int, float)))
    trailing = sum(n for n in run.content[strings[-1]+1:] if isinstance(n, (int, float)))
    first = chars[0]
    require(run.mode == 0 and first.matrix[1:3] == (0, 0) and first.matrix[3] > 0
            and first.matrix[0] > 0 and run.size > 0 and run.scaling > 0
            and not run.font.is_vertical(), 'PDF_CELL_STYLE')
    encoding = encode_font(run.font, chars)
    require(all(c in encoding for c in change.new), 'PDF_CELL_GLYPH')
    scale = first.matrix[0] * run.size * run.scaling
    tracking = first.matrix[0] * run.scaling * run.spacing
    def width(cids):
        return sum(run.font.char_width(cid) for cid in cids) * scale + (len(cids) - 1) * tracking
    old_width = chars[-1].x1 - first.x0
    codes = [encoding[ch] for ch in change.new]
    delta = width([cid for cid, _ in codes]) - old_width
    shift = -delta * anchor(box, first.x0, chars[-1].x1)
    require(box[0]+1 <= first.x0 + shift and chars[-1].x1 + shift + delta <= box[2]-1, 'PDF_CELL_FIT')
    # TJ displacements are in thousandths of a text-space unit. Compensate
    # at the end so following operations retain their original text cursor.
    parts = ArrayObject()
    leading -= shift * 1000 / scale
    if leading:
        parts.append(FloatObject(leading))
    parts.append(ByteStringObject(b''.join(code for _, code in codes)))
    trailing += (shift + delta) * 1000 / scale
    if trailing:
        parts.append(FloatObject(trailing))
    return index, ([parts], b'TJ')


def char_style(c):
    return c['fontname'], c['size'], c['non_stroking_color'], c['stroking_color'], tuple(c['matrix'][:4])


@dataclass(frozen=True)
class Change:
    page_number: int
    row_key: str
    column: str
    old: str
    new: str

    def validate(self, page_count):
        require(type(self.page_number) is int and 1 <= self.page_number <= page_count, 'PDF_CELL_PAGE')
        require(all(isinstance(x, str) and x == x.strip() and x.isprintable() and 0 < len(x) <= 100
                    for x in (self.row_key, self.column)), 'PDF_CELL_SELECTOR')
        require(self.old != self.new and all(
            isinstance(x, str) and len(x) <= 24 and re.fullmatch(r'-?[0-9٠-٩۰-۹]+(?:[.,/٫٬-][0-9٠-٩۰-۹]+)*', x)
            and len({ord(c) - unicodedata.decimal(c) for c in x if c.isdecimal()}) == 1
            for x in (self.old, self.new)), 'PDF_CELL_NUMERIC_VALUE')

    def receipt(self):
        values = [self.page_number, self.row_key, self.column, self.old, self.new]
        encoded = json.dumps(values, ensure_ascii=False, separators=(',', ':')).encode()
        return hashlib.sha256(encoded).hexdigest()


def overlaps(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def resolve_changes(reader, doc, changes):
    targets = defaultdict(list)
    tables = {}
    for ordinal, change in enumerate(changes):
        try:
            change.validate(len(reader.pages))
            index = change.page_number - 1
            page = doc.pages[index]
            require(bool(page.chars), 'PDF_CELL_TEXT_LAYER_REQUIRED')
            if index not in tables:
                tables[index] = tables_on(page)
            box = locate(page, change.row_key, change.column, change.old, tables=tables[index])
            require(not any(overlaps(box, prev) for _, prev in targets[index]), 'PDF_CELL_DUPLICATE_TARGET')
            require(not any(overlaps(box, (img['x0'], img['top'], img['x1'], img['bottom']))
                            for img in page.images), 'PDF_CELL_TEXT_LAYER_REQUIRED')
            require(target_text(page, box) == change.old, 'PDF_CELL_UNSUPPORTED')
            targets[index].append((change, box))
        except Rejected as error:
            error.failed_index = ordinal
            raise
    return targets


def verify_text(a, b, targets):
    require(a.bbox == b.bbox, 'PDF_CELL_LAYOUT')
    def untouched(page):
        return [(c['text'], c['x0'], c['x1'], c['top'], c['bottom'], char_style(c))
                for c in page.chars if not any(char_in(c, box) for _, box in targets)]
    require(untouched(a) == untouched(b), 'PDF_CELL_OTHER_CHANGES')
    tables = tables_on(b) if targets else []
    ink_regions = []
    for change, box in targets:
        require(locate(b, change.row_key, change.column, change.new, tables=tables) == box, 'PDF_CELL_LAYOUT')
        old_chars = [c for c in a.chars if char_in(c, box)]
        new_chars = [c for c in b.chars if char_in(c, box)]
        require(target_text(a, box) == change.old and target_text(b, box) == change.new, 'PDF_CELL_VERIFY')
        sample = old_chars[0]
        require(all(char_style(c) == char_style(sample) and c['top'] == sample['top']
                    for c in old_chars + new_chars), 'PDF_CELL_STYLE')
        old_left, old_right = old_chars[0]['x0'], old_chars[-1]['x1']
        alignment = anchor(box, old_left, old_right)
        def position(chars):
            return (1 - alignment) * chars[0]['x0'] + alignment * chars[-1]['x1']
        require(abs(position(new_chars) - position(old_chars)) < .02, 'PDF_CELL_LAYOUT')
        require(all(box[0]+1 <= c['x0'] <= c['x1'] <= box[2]-1 and
                    box[1]+1 <= c['top'] <= c['bottom'] <= box[3]-1 for c in new_chars), 'PDF_CELL_FIT')
        # Allow a one-point rasterization margin around the old and new glyphs,
        # clipped to the cell interior so a border change remains detectable.
        chars = old_chars + new_chars
        ink_regions.append((max(math.ceil(box[0]*2)+1, math.floor(min(c['x0'] for c in chars)*2)-2),
                            max(math.ceil(box[1]*2)+1, math.floor(min(c['top'] for c in chars)*2)-2),
                            min(math.floor(box[2]*2)-1, math.ceil(max(c['x1'] for c in chars)*2)+2),
                            min(math.floor(box[3]*2)-1, math.ceil(max(c['bottom'] for c in chars)*2)+2)))
    return ink_regions


def render_and_read(page, targets, original):
    if targets:
        with closing(page.get_textpage()) as text:
            height = page.get_height()
            for change, box in targets:
                value = text.get_text_bounded(box[0], height-box[3], box[2], height-box[1])
                require(value.strip() == (change.old if original else change.new), 'PDF_CELL_VERIFY')
    image = page.render(scale=2)
    try:
        return image.to_pil().convert('RGB')
    finally:
        image.close()


def verify_result(source, result, targets):
    open_source(result)
    ink_regions = {}
    with pdfplumber.open(io.BytesIO(source)) as before, pdfplumber.open(io.BytesIO(result)) as after:
        require(len(before.pages) == len(after.pages), 'PDF_CELL_OTHER_CHANGES')
        for index, (a, b) in enumerate(zip(before.pages, after.pages)):
            ink_regions[index] = verify_text(a, b, targets.get(index, []))

    with pdfium.PdfDocument(source) as before, pdfium.PdfDocument(result) as after:
        for index in range(len(before)):
            selected = targets.get(index, [])
            with closing(before[index]) as p, closing(after[index]) as q:
                left = render_and_read(p, selected, True)
                right = render_and_read(q, selected, False)
            require(left.size == right.size, 'PDF_CELL_LAYOUT')
            diff = ImageChops.difference(left, right)
            for region in ink_regions[index]:
                require(diff.crop(region).getbbox() is not None, 'PDF_CELL_VISUAL_CHECK')
                diff.paste((0, 0, 0), region)
            require(not diff.getbbox(), 'PDF_CELL_VISUAL_CHECK' if selected else 'PDF_CELL_OTHER_CHANGES')
        return len(before)


def verify(source, result, index, row_key, column, old, new):
    change = Change(index + 1, row_key, column, old, new)
    with pdfplumber.open(io.BytesIO(source)) as doc:
        targets = resolve_changes(open_source(source), doc, [change])
    pages = verify_result(source, result, targets)
    return {'page': index + 1, 'pages': pages, 'changedPages': 1, 'changedCells': 1}


def edit_changes(source, changes, *, batch, attest=False):
    reader = open_source(source)
    with pdfplumber.open(io.BytesIO(source)) as doc:
        targets = resolve_changes(reader, doc, changes)
    from text_edit import inspect
    _, runs = inspect(source, reader)
    # Prepare every operation from the inspected original before mutating a copy.
    edits = {}
    for index, selected in targets.items():
        height = float(reader.pages[index].mediabox.height)
        operations = {}
        for change, box in selected:
            operator, replacement = number_operation(runs[index], height, box, change)
            require(operator not in operations, 'PDF_CELL_DUPLICATE_TARGET')
            operations[operator] = replacement
        edits[index] = operations
    writer = PdfWriter()
    writer.clone_document_from_reader(reader)
    for index, operations in edits.items():
        page = writer.pages[index]
        stream = page.get_contents()
        ops = stream.operations
        for operator, replacement in operations.items():
            ops[operator] = replacement
        stream.operations = ops
        page.replace_contents(stream)
    result = write_pdf(writer)
    pages = verify_result(source, result, targets)
    report = {'pages': pages, 'changedPages': len(targets), 'changedCells': len(changes)}
    if batch:
        report['verifiedCells'] = [change.receipt() for change in changes]
    else:
        report['page'] = changes[0].page_number
        if attest:
            report['verifiedCells'] = [changes[0].receipt()]
            report['box'] = list(targets[report['page'] - 1][0][1])
            report['sourceChecksum'] = hashlib.sha256(source).hexdigest()
            report['outputChecksum'] = hashlib.sha256(result).hexdigest()
    return result, report


def edit_batch(source, cells):
    require(isinstance(cells, list) and 2 <= len(cells) <= 64, 'PDF_CELL_BATCH_SIZE')
    require(all(isinstance(c, dict) and set(c) == set(Change.__dataclass_fields__) for c in cells), 'PDF_CELL_SELECTOR')
    return edit_changes(source, [Change(**c) for c in cells], batch=True)


def edit(source, page_number, row_key, column, old, new, *, attest=False):
    return edit_changes(source, [Change(page_number, row_key, column, old, new)], batch=False, attest=attest)
