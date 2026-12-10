"""Resolve a literal date by physical page and a single, typographically distinct section."""
import hashlib
import json
import re
import unicodedata
from datetime import date

from text_edit import check, section_label


def valid_literal(value):
    # Preserve the requested digit script and exact spelling, including padding.
    digits = r'(?:[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}|[٠-٩]{1,2}\.[٠-٩]{1,2}\.[٠-٩]{4}|[۰-۹]{1,2}\.[۰-۹]{1,2}\.[۰-۹]{4})'
    if not re.fullmatch(digits, value):
        return False
    day, month, year = map(int, value.split('.'))
    try:
        date(year, month, day)
    except ValueError:
        return False
    return True


def heading_text(line):
    value = line.text.strip()
    # The collector sorts glyphs by increasing x. Pure Arabic section titles
    # can be read from the other edge. Do not reverse digits or mixed text.
    if value and all(c.isspace() or unicodedata.bidirectional(c) in ('AL', 'R') for c in value):
        logical = ''.join(unicodedata.normalize('NFKC', c) for c in reversed(value))
        return logical, True
    return value, False


def heading_matches(line, section):
    title, _ = heading_text(line)
    options = {title, title.rstrip(':').rstrip()}
    if section_label(line) is not None:
        options.add(re.sub(r'^\d+[.)]\s+', '', title).rstrip(':').rstrip())
    return section in options


def date_target(lines, plan):
    scope, changes = plan['scope'], plan['changes']
    check(scope['page'] and scope['section'] and scope['party'] is None and len(changes) == 1
          and 'scope' not in changes[0], 'SYNTAX')
    old, new = changes[0]['old'], changes[0]['new']
    check(valid_literal(old) and valid_literal(new), 'SYNTAX')

    page_lines = [line for line in lines if line.page + 1 == scope['page']]
    headers = [line for line in page_lines if heading_matches(line, scope['section'])]
    check(headers, 'SCOPE')
    check(len(headers) == 1, 'AMBIGUOUS')
    header = headers[0]
    check(not any(other is not header and abs(other.y-header.y) <= 1 for other in page_lines), 'SCOPE')
    face = header.chars[0]
    check(all(c.fontname == face.fontname and abs(c.size-face.size) < .01 for c in header.chars), 'SCOPE')
    below = [line for line in page_lines if line.y < header.y-1]
    # End at another heading, including a restarted numbering sequence. The
    # available subset supports a single column with a distinct heading style.
    peers = [line.y for line in below if section_label(line) is not None or
             line.chars[0].size > face.size+.01 or
             (line.chars[0].fontname == face.fontname and line.chars[0].size >= face.size-.01)]
    end_y = max(peers, default=float('-inf'))
    body = [line for line in below if line.y > end_y]
    rx = re.compile(r'(?<!\w)(?<!\d[./-])' + re.escape(old) + r'(?!\w|[./-]\d)')
    hits = [(line, m) for line in body for m in rx.finditer(line.text)]
    check(hits, 'NOT_FOUND')
    check(len(hits) == 1, 'AMBIGUOUS')
    line, match = hits[0]
    check(not any(other is not line and abs(other.y-line.y) <= 1 for other in page_lines), 'SCOPE')
    # A date at the opposite side of the page, below a different column, is
    # insufficient evidence of membership in the specified section.
    # If heading styles vary, a smaller intervening heading can still end the
    # section. Only cross unambiguous prose matching the target's body style.
    for previous in body:
        if previous.y > line.y and any(c.isalpha() for c in previous.text):
            body_face = line.chars[0]
            check(previous.chars[0].fontname == body_face.fontname and
                  abs(previous.chars[0].size-body_face.size) < .01 and
                  previous.text.rstrip().endswith(('.', '!', '?', '؟')), 'SCOPE')
    _, rtl = heading_text(header)
    inset = header.right-line.right if rtl else line.x-header.x
    check(-2 <= inset <= 40, 'SCOPE')
    check(section_label(header) is not None or face.size > line.chars[0].size+.01 or
          face.fontname != line.chars[0].fontname, 'SCOPE')
    receipt_fields = [old, new, scope['page'], scope['section']]
    receipt = hashlib.sha256(json.dumps(receipt_fields, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    return {line: [(match.start(), match.end(), new)]}, [receipt], [scope['page']], rtl
