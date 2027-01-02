"""Precompress the static dashboard once, without shipping a compression runtime."""
import base64
import gzip
import hashlib
import html
from pathlib import Path
import subprocess
import sys

source, help_file, out = map(Path, sys.argv[1:])
out.mkdir(exist_ok=True, parents=True)
page = source.read_text(encoding="utf-8").replace(
    "<!--cli-help-->", html.escape(help_file.read_text(encoding="utf-8").rstrip())
)
script = page.split("<script>")[1].split("</script>")[0].encode()
(out / "csp").write_bytes(base64.b64encode(hashlib.sha256(script).digest()))
(out / "home").write_bytes(page.encode())
(out / "home.gz").write_bytes(gzip.compress(page.encode(), compresslevel=9, mtime=0))
subprocess.run(["brotli", "-f", "-q", "11", "-o", out / "home.br", out / "home"], check=True)
