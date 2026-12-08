import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from PIL import Image, ImageDraw

import verify


class LayoutTests(unittest.TestCase):
    def setUp(self):
        self.original = Image.new("RGB", (240, 80), "white")
        self.result = self.original.copy()
        ImageDraw.Draw(self.original).line((70, 24, 169, 24), fill="black")
        ImageDraw.Draw(self.result).line((20, 24, 219, 24), fill="black")
        self.boxes = [((120, 40), [('Name', ('1', '2', '3', '4'))])]

    def compare(self, result=None, boxes=None):
        result = result if result is not None else self.result
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(verify, "word_boxes", side_effect=[self.boxes, boxes or self.boxes]), \
                patch.object(verify, "raster", side_effect=[self.original, result]):
            return verify.visual(None, None, [[500, 1000, 500]], Path(tmp))

    def test_exact_line(self):
        self.assertEqual(self.compare()["signatures"], 1)

    def test_missing_line_even_if_both_images_are_identical(self):
        with self.assertRaisesRegex(verify.Failure, 'LAYOUT'):
            self.compare(self.original.copy())

    def test_extra_mark(self):
        self.result.putpixel((10, 74), (0, 0, 0))
        with self.assertRaisesRegex(verify.Failure, 'LAYOUT'):
            self.compare()

    def test_text_moved(self):
        with self.assertRaisesRegex(verify.Failure, 'LAYOUT'):
            self.compare(boxes=[((120, 40), [('Name', ('1', '3', '3', '5'))])])

    def test_partial_line(self):
        ImageDraw.Draw(self.result).line((215, 24, 219, 24), fill="white")
        self.result.putpixel((219, 24), (0, 0, 0))
        with self.assertRaisesRegex(verify.Failure, 'LAYOUT'):
            self.compare()

    def test_extra_page(self):
        with self.assertRaisesRegex(verify.Failure, 'LAYOUT'):
            self.compare(boxes=self.boxes * 2)



class TableTextLayoutTests(unittest.TestCase):
    selector = {"oldText": "Draft", "newText": "Ready"}

    def setUp(self):
        self.before = Image.new("RGB", (200, 100), "white")
        self.after = self.before.copy()
        self.after.putpixel((85, 42), (0, 0, 0))
        self.words = [("K2", ("5", "20", "12", "27")), ("Draft", ("40", "20", "64", "27"))]
        self.new_words = [self.words[0], ("Ready", ("40", "20", "66", "27"))]

    def compare(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(verify, "word_boxes", side_effect=[
                [((100,50), self.words)], [((100,50), self.new_words)]]), patch.object(
                verify, "raster", side_effect=[self.before, self.after]):
            return verify.cell_visual(None, None, self.selector, Path(tmp))

    def test_changed_glyphs(self):
        self.assertEqual(self.compare()["changedCells"], 1)

    def test_changed_pixel_elsewhere(self):
        self.after.putpixel((2, 3), (0, 0, 0))
        with self.assertRaisesRegex(verify.Failure, "LAYOUT"):
            self.compare()

    def test_neighbour_moved_or_new_value_invisible(self):
        self.new_words[0] = ("K2", ("6", "20", "13", "27"))
        with self.assertRaisesRegex(verify.Failure, "LAYOUT"):
            self.compare()
        self.new_words[0] = self.words[0]
        self.after = self.before.copy()
        with self.assertRaisesRegex(verify.Failure, "LAYOUT"):
            self.compare()


    def test_rtl_visual_order_uses_the_original_right_edge(self):
        selector = {"oldText": "مسودة", "newText": "مقبول", "rightAligned": True}
        before = [("ةدوسم", ("40", "20", "64", "27"))]
        after = [("لوبقم", ("42", "20", "64", "27"))]
        self.assertEqual(verify.replacement_box(before, after, selector), (78, 38, 130, 56))
        with self.assertRaisesRegex(verify.Failure, "LAYOUT"):
            verify.replacement_box(before, [("لوبقم", ("42", "20", "67", "27"))], selector)
        with self.assertRaisesRegex(verify.Failure, "LAYOUT"):
            verify.replacement_box(before, [("مقبول", after[0][1])], selector)

    def test_visual_reversal_is_not_applied_to_numbers_or_mixed_codes(self):
        for old, new in (("AB12", "AB24"), ("م12", "م34"), ("١٢٣", "١٢٤")):
            with self.assertRaisesRegex(verify.Failure, "LAYOUT"):
                verify.replacement_box([(old[::-1], self.words[1][1])], [(new[::-1], self.words[1][1])],
                                       {"oldText": old, "newText": new, "rightAligned": True})


class RendererIntegrationTest(unittest.TestCase):
    def test_docx_to_pdf_text_and_raster_as_worker_user(self):
        # Tiny, complete OOXML package. Exercises Writer and both Poppler commands at build time.
        data = io.BytesIO()
        with ZipFile(data, "w") as package:
            package.writestr("[Content_Types].xml",
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Override PartName="/word/document.xml" '
                'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
            package.writestr("_rels/.rels",
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="r1" Target="word/document.xml" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"/></Relationships>')
            package.writestr("word/document.xml",
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                '<w:body><w:p><w:r><w:t>RendererProbe</w:t></w:r></w:p></w:body></w:document>')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pdfs = verify.render_pair(data.getvalue(), data.getvalue(), root)
            for index, pdf in enumerate(pdfs):
                pages = verify.word_boxes(pdf, root / f"words{index}.xml")
                self.assertEqual(len(pages), 1)
                self.assertEqual([word for word, _ in pages[0][1]], ["RendererProbe"])
                image = verify.raster(pdf, root, 1, f"page{index}")
                self.assertLess(image.convert("L").getextrema()[0], 128)


if __name__ == "__main__":
    unittest.main()
