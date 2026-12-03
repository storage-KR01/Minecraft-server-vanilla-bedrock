"""Build the patched distribution from the checked-in source."""

import base64
import csv
import hashlib
import io
from pathlib import Path
import sys
import zipfile


source = Path(__file__).resolve().parent
name = "endstone_chunkize-1.1.0+verified.1"
if len(sys.argv) != 2:
    raise SystemExit("Usage: python3 build_wheel.py <output-directory>")
output = Path(sys.argv[1])
metadata = {
    f"{name}.dist-info/WHEEL": b"Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    f"{name}.dist-info/METADATA": (
        b"Metadata-Version: 2.4\nName: endstone-chunkize\nVersion: 1.1.0+verified.1\n"
        b"Summary: Chunk pregeneration with Bedrock LevelDB verification\nAuthor: ozz\n"
        b"License-Expression: MIT\nLicense-File: LICENSE\nRequires-Python: >=3.11\n"
        b"Requires-Dist: endstone>=0.11\n\n"
    ),
    f"{name}.dist-info/entry_points.txt": b"[endstone]\nchunkize = endstone_chunkize:ChunkizePlugin\n",
    f"{name}.dist-info/licenses/LICENSE": (source / "LICENSE").read_bytes(),
}
files = {
    path.relative_to(source).as_posix(): path.read_bytes()
    for path in (source / "endstone_chunkize").rglob("*.py")
}
files.update(metadata)
record_name = f"{name}.dist-info/RECORD"
record = io.StringIO(newline="")
writer = csv.writer(record)
for path, data in sorted(files.items()):
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
    writer.writerow((path, f"sha256={digest}", len(data)))
writer.writerow((record_name, "", ""))
files[record_name] = record.getvalue().encode()
output.mkdir(parents=True, exist_ok=True)
archive = output / f"{name}-py3-none-any.whl"
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as wheel:
    for path, data in sorted(files.items()):
        entry = zipfile.ZipInfo(path)
        entry.compress_type = zipfile.ZIP_DEFLATED
        wheel.writestr(entry, data)
print(archive)
