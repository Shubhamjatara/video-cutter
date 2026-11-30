"""Stream an ordered manifest of private MP4 files as an uncompressed ZIP."""
import json
import sys
import zipfile

class OutputPipe:
    # Windows pipes can report a misleading seek position. Let zipfile count bytes.
    write = sys.stdout.buffer.write
    flush = sys.stdout.buffer.flush


with zipfile.ZipFile(OutputPipe(), "w", compression=zipfile.ZIP_STORED) as archive:
    for entry in json.load(sys.stdin.buffer):
        archive.write(entry["path"], entry["name"])
