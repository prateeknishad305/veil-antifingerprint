#!/usr/bin/env python3
"""Prepare the README that ships inside a bundle.

A bundle cannot contain its own checksum - the file would change the
moment the checksum is written into it. The copy inside the bundle
therefore points at the checksum file instead, while the README in the
repository keeps the real hashes.
"""
import re
import sys

path = sys.argv[1]
text = open(path, encoding='utf-8').read()
q = chr(96)
text = re.sub(r'\| ' + q + '[0-9a-f]{16}' + q + ' \|', '| see SHA256SUMS |', text)
open(path, 'w', encoding='utf-8').write(text)
