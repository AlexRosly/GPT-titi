"""Independently check the known physical rectangles of the mirrored two-page fixture."""
import base64
from contextlib import closing
import hashlib
import io
from pathlib import Path
import sys
import unittest

import pdfplumber
import pypdfium2 as pdfium
from PIL import ImageChops

from cell import Change, Rejected, edit, open_source, rewritten, slot, source_bytes, verify
from worker import process

SOURCE = Path(sys.argv.pop(1)).read_bytes()
TARGET = Change(2, 'QA-202', 'المبلغ', '٧٦٠٫١٨', '٧٦٠٦٫١٨')
BOX = (44., 147., 168., 179.)
BALANCE = (168., 147., 310., 179.)


def read_box(page, box):
    with closing(page.get_textpage()) as text:
        h = page.get_height()
        return text.get_text_bounded(box[0], h-box[3], box[2], h-box[1]).strip()


def copy_with_duplicate_key():
    reader = open_source(SOURCE)
    ids = [i for i, (args, op) in enumerate(reader.pages[1].get_contents().operations)
           if slot(args, op) and source_bytes(slot(args, op)[0]) == b'QA-203']
    assert len(ids) == 1
    return rewritten(reader, 1, ids, b'QA-202')


class NumberTest(unittest.TestCase):
    def test_two_number_scripts_keep_their_cell_and_right_edge(self):
        for header, old, new, box in [(TARGET.column, TARGET.old, TARGET.new, BOX),
                                      ('الرصيد', '760,18', '7606,18', BALANCE)]:
            with self.subTest(header=header):
                change = Change(2, 'QA-202', header, old, new)
                out, report = edit(SOURCE, **change.__dict__, attest=True)
                self.assertEqual(report['verifiedCells'], [change.receipt()])
                self.assertEqual(report['box'], list(box))
                self.assertEqual(report['sourceChecksum'], hashlib.sha256(SOURCE).hexdigest())
                self.assertEqual(report['outputChecksum'], hashlib.sha256(out).hexdigest())
                self.assertEqual((report['page'], report['pages'], report['changedCells']), (2,2,1))
                with pdfplumber.open(io.BytesIO(SOURCE)) as a, pdfplumber.open(io.BytesIO(out)) as b:
                    left, right = [d.pages[1].crop(box).chars for d in (a,b)]
                    self.assertAlmostEqual(left[-1]['x1'], right[-1]['x1'], places=3)
                    self.assertLess(right[0]['x0'], left[0]['x0'])
                with pdfium.PdfDocument(SOURCE) as a, pdfium.PdfDocument(out) as b:
                    for i in range(2):
                        with closing(a[i]) as p, closing(b[i]) as q:
                            with closing(p.render(scale=2)) as im, closing(q.render(scale=2)) as jm:
                                diff = ImageChops.difference(im.to_pil().convert('RGB'), jm.to_pil().convert('RGB'))
                            if i == 0:
                                self.assertIsNone(diff.getbbox())
                                continue
                            self.assertEqual(read_box(q,box),new)
                            for offset in (-32,32):
                                neighbor = (box[0],box[1]+offset,box[2],box[3]+offset)
                                self.assertEqual(read_box(q,neighbor),old)
                            excluded = (int(box[0]*2)+1,int(box[1]*2)+1,int(box[2]*2)-1,int(box[3]*2)-1)
                            self.assertIsNotNone(diff.crop(excluded).getbbox())
                            diff.paste((0,0,0),excluded)
                            self.assertIsNone(diff.getbbox())

    def test_reedit_a_generated_right_aligned_field(self):
        out, _ = edit(SOURCE, **TARGET.__dict__)
        again, _ = edit(out, 2, 'QA-202', TARGET.column, TARGET.new, TARGET.old)
        with pdfium.PdfDocument(SOURCE) as a, pdfium.PdfDocument(again) as b:
            with closing(a[1]) as p, closing(b[1]) as q:
                self.assertEqual(read_box(q,BOX),TARGET.old)
                with closing(p.render(scale=2)) as pi, closing(q.render(scale=2)) as qi:
                    self.assertIsNone(ImageChops.difference(pi.to_pil(),qi.to_pil()).getbbox())

    def test_stale_ambiguous_overflow_and_mixed_digits_stop_without_copy(self):
        for src, delta, code in [
            (SOURCE, {'old':'٧٦٠٫١٩'},'VALUE_MISMATCH'),
            (SOURCE, {'old':'760,18'},'VALUE_MISMATCH'),
            (SOURCE, {'row_key':'QA-999'},'NOT_FOUND'),
            (SOURCE, {'page_number':1},'NOT_FOUND'),
            (copy_with_duplicate_key(), {},'AMBIGUOUS'),
            (SOURCE, {'new':'٦'*24},'FIT'),
            (SOURCE, {'new':'٧6٠٫١٨'},'NUMERIC_VALUE'),
            (SOURCE, {'new':'٧٦٠٫٫١٨'},'NUMERIC_VALUE'),
            (SOURCE, {'new':'۷۶۰۶٫۱۸'},'GLYPH'),
        ]:
            with self.subTest(code=code), self.assertRaisesRegex(Rejected,code):
                process({'source':base64.b64encode(src),'cell':{**TARGET.__dict__,**delta},'cellVerification':2})

    def test_verifier_refuses_a_valid_edit_to_another_row_or_number_column(self):
        for row, header, old, new in [('QA-203',TARGET.column,TARGET.old,TARGET.new),
                                      ('QA-202','الرصيد','760,18','7606,18')]:
            wrong,_ = edit(SOURCE,2,row,header,old,new)
            with self.assertRaises(Rejected):
                verify(SOURCE,wrong,1,TARGET.row_key,TARGET.column,TARGET.old,TARGET.new)


if __name__ == '__main__':
    unittest.main()
