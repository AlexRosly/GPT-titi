"""Independent regression checks for a single date in a named PDF section."""
import base64
from contextlib import closing
import hashlib
import io
import json
from pathlib import Path
import sys
import unittest

import pdfplumber
import pypdfium2 as pdfium
from PIL import ImageChops
from pypdf import PdfWriter
from pypdf.generic import ByteStringObject, NumberObject

from cell import Rejected, open_source, write_pdf
from scoped_date import date_target
from text_edit import inspect, verify
from worker import process

LTR, RTL = [Path(sys.argv.pop(1)).read_bytes() for _ in range(2)]
TITLE = 'Умови оплати'
OLD, NEW = '13.11.2026', '07.11.2026'


def command(section=TITLE, old=OLD, new=NEW, page=2):
    return {'scope':{'page':page, 'section':section, 'party':None},
            'changes':[{'old':old, 'new':new}]}


def run(data, plan):
    result = process({'source':base64.b64encode(data), 'textVerification':2, 'text':plan})
    return base64.b64decode(result['exports'][0]), json.loads(result['text'])


def image(data, index):
    with pdfium.PdfDocument(data) as doc, closing(doc[index]) as page, closing(page.render(scale=2)) as bmp:
        return bmp.to_pil().convert('RGB')


def modified(field=None, sibling='unchanged', mark=False, body_title=False):
    writer = PdfWriter(open_source(LTR), full=True)
    page = writer.pages[1]
    stream = page.get_contents()
    ops = stream.operations
    draws = [i for i,(_,op) in enumerate(ops) if op == b'Tj']
    # title, subtitle, header, date, sibling header, sibling date, footers
    sel, target, peer = draws[2:5]
    if field is not None:
        ops[target] = ([ByteStringObject(field.encode('ascii'))], b'Tj')
    if sibling == 'duplicate':
        ops[peer] = ops[sel]
    if sibling == 'other-face':
        ops[peer] = ([ByteStringObject(b'Delivery terms')],b'Tj')
        font = next(i for i in range(peer-1,0,-1) if ops[i][1] == b'Tf')
        ops[font] = ([ops[font][0][0].__class__('/F3+0'),NumberObject(13)],b'Tf')
    if body_title:
        ops[target] = ([ByteStringObject(b'Payment')],b'Tj')
    stream.operations = ops
    if mark:
        stream.set_data(stream.get_data()+b'\nq 0 g 151 216 2 2 re f Q')
    page.replace_contents(stream)
    return write_pdf(writer)


class DateTest(unittest.TestCase):
    def test_four_identical_dates_change_only_requested_occurrence_with_bound_receipt(self):
        for raw,title,left in [(LTR,TITLE,48), (RTL,'شروط الدفع',371.84)]:
            with self.subTest(section=title):
                out, report = run(raw,command(section=title))
                self.assertEqual((report['pages'],report['targetPages'],report['changedPages'],report['changedTexts']),
                                 (2,[2],1,1))
                digest = lambda value: hashlib.sha256(value).hexdigest()
                self.assertEqual(report['sourceChecksum'], digest(raw))
                self.assertEqual(report['outputChecksum'], digest(out))
                fields = json.dumps([OLD,NEW,2,title], ensure_ascii=False, separators=(',',':')).encode()
                self.assertEqual(report['verifiedTexts'], [digest(fields)])
                self.assertAlmostEqual(report['box'][0],left,places=2)
                self.assertIsNone(ImageChops.difference(image(raw,0),image(out,0)).getbbox())
                diff = ImageChops.difference(image(raw,1),image(out,1))
                self.assertIsNotNone(diff.getbbox())
                diff.paste((0,0,0), (int((left-.1)*2),334,int((left+81)*2),364))
                self.assertIsNone(diff.getbbox())
                with pdfplumber.open(io.BytesIO(out)) as doc:
                    text = [p.extract_text() for p in doc.pages]
                self.assertEqual((text[0].count(OLD),text[1].count(OLD),text[1].count(NEW)),(2,1,1))

    def test_shorter_date_keeps_anchor_and_supports_a_second_edit(self):
        for data,title in [(LTR,TITLE),(RTL,'شروط الدفع')]:
            with self.subTest(section=title):
                shorter, _ = run(data, command(section=title, new='7.1.2026'))
                restored, _ = run(shorter, command(section=title,old='7.1.2026',new=OLD))
                self.assertIsNone(ImageChops.difference(image(data,1),image(restored,1)).getbbox())
                spans = []
                for src, literal in [(data,OLD),(shorter,'7.1.2026')]:
                    with pdfplumber.open(io.BytesIO(src)) as pdf:
                        spans.append(next(w for w in pdf.pages[1].extract_words() if w['text']==literal))
                edge = 'x0' if data is LTR else 'x1'
                for coordinate in [edge, 'top', 'bottom']:
                    self.assertAlmostEqual(spans[0][coordinate],spans[1][coordinate],places=3)

    def test_inline_context_within_same_text_draw_stays_in_place(self):
        raw = modified(field='Due: '+OLD+'  QA-207')
        out,_ = run(raw, command(new='7.1.2026'))
        for literal in ('Due:', 'QA-207'):
            spans = []
            for data in (raw,out):
                with pdfplumber.open(io.BytesIO(data)) as doc:
                    spans.append(next(w for w in doc.pages[1].extract_words() if w['text']==literal))
            for k in ('x0','x1','top','bottom'):
                self.assertAlmostEqual(spans[0][k],spans[1][k],places=3)

    def test_stale_missing_ambiguous_or_partial_match_stops_before_copy(self):
        for data,plan in [
            (LTR,command(section='Умови')), (LTR,command(page=3)), (LTR,command(section='Missing')),
            (LTR,command(old='12.11.2026')), (LTR,command(new='31.02.2026')),
            (modified(field=OLD+' '+OLD),command()),
            (modified(field='00.'+OLD+'.42'),command()), (modified(sibling='duplicate'),command()),
            (modified(field='14.11.2026',sibling='other-face'),command()),
            (modified(body_title=True),command(section='Payment')),
        ]:
            with self.subTest(plan=plan), self.assertRaises(Rejected):
                run(data,plan)

    def test_wrong_section_and_extra_ink_near_date_fail_verification(self):
        lines,_ = inspect(LTR,open_source(LTR))
        changes,_,_,rtl = date_target(lines, command())
        line, = changes
        wrong,_ = run(LTR,command(section='Умови доставки'))
        for bad in (wrong, modified(field=NEW,mark=True)):
            with self.assertRaises(Rejected):
                verify(LTR,bad,{line:NEW},lines,changes,rtl)

    def test_protocol_rejects_wrong_versions_mixed_markers_and_wider_edits(self):
        for extra in [{'textVerification':1},{'textVerification':True},{'textVerification':2,'cellVerification':2},
                      {'textVerification':2,'cells':[]}]:
            with self.assertRaises(Rejected):
                process({'source':base64.b64encode(LTR), 'text':command(), **extra})
        for plan in [command(page=None),command(section=None),command(old='2026-11-13')]:
            with self.assertRaises(Rejected):
                run(LTR,plan)
        plan = command()
        plan['changes'] *= 2
        with self.assertRaises(Rejected):
            run(LTR,plan)


if __name__ == '__main__':
    unittest.main()
