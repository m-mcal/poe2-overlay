#!/usr/bin/env python3
"""Convert a Claude Doc's XML export (the `data.xml` field of a Docs `read`
of the tab node) into Markdown for the in-app Build Guide tab.

Usage:  python3 -I tools/doc-xml-to-md.py doc.xml > guides/plant-oracle.md

Handles the elements the guide uses: headings, paragraphs, bold, links,
inline code, bullet/numbered lists and tables. Text is escaped so the doc
can't inject HTML into the overlay.
"""
import html
import re
import sys
import xml.etree.ElementTree as ET


def esc(s: str) -> str:
    # Markdown-safe and HTML-safe plain text.
    s = html.escape(s, quote=False)
    return re.sub(r'([\\`*_\[\]|])', r'\\\1', s)


def inline(el) -> str:
    out = []
    for c in el:
        tag = c.tag
        if tag == 'text':
            out.append(inline(c) if len(c) else esc(c.text or ''))
        elif tag == 'bold':
            inner = inline(c) if len(c) else esc(c.text or '')
            out.append(f'**{inner.strip()}**' + (' ' if inner.endswith(' ') else ''))
        elif tag == 'italic':
            inner = inline(c) if len(c) else esc(c.text or '')
            out.append(f'*{inner.strip()}*')
        elif tag == 'code':
            out.append('`' + (c.text or '').replace('`', "'") + '`')
        elif tag == 'link':
            href = c.get('href', '')
            label = inline(c) if len(c) else esc(c.text or href)
            if href.startswith(('https://', 'http://')):
                out.append(f'[{label}]({href})')
            else:
                out.append(label)
        elif tag == 'date':
            out.append(c.get('value', ''))
        elif tag == 'mention':
            out.append(esc(c.get('name', '')))
        else:
            out.append(inline(c) if len(c) else esc(c.text or ''))
    return ''.join(out)


def block(el, depth=0) -> list[str]:
    tag = el.tag
    if tag == 'paragraph':
        txt = inline(el).strip()
        h = el.get('heading')
        if h:
            return [f"{'#' * int(h)} {txt}", '']
        return [txt, ''] if txt else []
    if tag == 'list':
        ordered = el.get('kind') in ('number', 'ordered', 'numbered')
        lines = []
        for i, item in enumerate([c for c in el if c.tag == 'listItem'], 1):
            marker = f'{i}.' if ordered else '-'
            first = True
            for c in item:
                if c.tag == 'paragraph':
                    txt = inline(c).strip()
                    pad = '  ' * depth
                    lines.append(f'{pad}{marker} {txt}' if first else f'{pad}  {txt}')
                    first = False
                elif c.tag == 'list':
                    lines.extend(l for l in block(c, depth + 1) if l)
        return lines + ([''] if depth == 0 else [])
    if tag == 'table':
        rows = []
        for r in el:
            if r.tag != 'row':
                continue
            cells = [' '.join(inline(p).strip() for p in c if p.tag == 'paragraph') for c in r if c.tag == 'cell']
            rows.append(cells)
        if not rows:
            return []
        width = max(len(r) for r in rows)
        rows = [r + [''] * (width - len(r)) for r in rows]
        out = ['| ' + ' | '.join(rows[0]) + ' |', '|' + '---|' * width]
        out += ['| ' + ' | '.join(r) + ' |' for r in rows[1:]]
        return out + ['']
    lines = []
    for c in el:
        lines += block(c, depth)
    return lines


def main():
    root = ET.fromstring(open(sys.argv[1], encoding='utf-8').read())
    md = '\n'.join(block(root))
    md = re.sub(r'\n{3,}', '\n\n', md).strip() + '\n'
    sys.stdout.write(md)


if __name__ == '__main__':
    main()
