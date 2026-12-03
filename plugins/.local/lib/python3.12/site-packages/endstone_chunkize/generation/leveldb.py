"""Read Bedrock LevelDB snapshots without opening the live database or taking its lock."""

import re
import struct
import zlib

TABLE_MAGIC = bytes.fromhex("57fb808b247547db")
DB_FILE = re.compile(r"(?:CURRENT|MANIFEST-\d+|\d+\.(?:ldb|sst|log))")
VERSION = 0x2C
LEGACY_VERSION = 0x76
TERRAIN = 0x2F
BIOMES = 0x2B
FINALIZED = 0x36


def varint(data, position):
    value = 0
    for shift in range(0, 70, 7):
        byte = data[position]
        position += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, position
    raise ValueError("invalid LevelDB varint")


def field(data, position):
    size, position = varint(data, position)
    end = position + size
    if end > len(data):
        raise ValueError("truncated LevelDB field")
    return data[position:end], end


def log_records(data):
    fragments = None
    for start in range(0, len(data), 32768):
        block = data[start:start + 32768]
        cursor = 0
        while cursor + 7 <= len(block):
            _, size, kind = struct.unpack_from("<IHB", block, cursor)
            cursor += 7
            if kind == 0 and size == 0:
                break
            end = cursor + size
            if end > len(block):
                raise ValueError("truncated LevelDB log block")
            fragment = block[cursor:end]
            cursor = end
            if kind == 1 and fragments is None:
                yield fragment
            elif kind == 2 and fragments is None:
                fragments = [fragment]
            elif kind in (3, 4) and fragments is not None:
                fragments.append(fragment)
                if kind == 4:
                    yield b"".join(fragments)
                    fragments = None
            else:
                raise ValueError("invalid LevelDB log fragment")
    if fragments is not None:
        raise ValueError("unfinished LevelDB log record")


def manifest_files(data):
    tables = set()
    current_log = previous_log = 0
    for record in log_records(data):
        cursor = 0
        while cursor < len(record):
            tag, cursor = varint(record, cursor)
            if tag == 1:
                _, cursor = field(record, cursor)
            elif tag in (2, 3, 4, 9):
                number, cursor = varint(record, cursor)
                if tag == 2:
                    current_log = number
                elif tag == 9:
                    previous_log = number
            elif tag == 5:
                _, cursor = varint(record, cursor)
                _, cursor = field(record, cursor)
            elif tag in (6, 7):
                _, cursor = varint(record, cursor)
                number, cursor = varint(record, cursor)
                if tag == 6:
                    tables.discard(number)
                else:
                    tables.add(number)
                    _, cursor = varint(record, cursor)
                    _, cursor = field(record, cursor)
                    _, cursor = field(record, cursor)
            else:
                raise ValueError(f"unsupported LevelDB manifest tag {tag}")
    return tables, current_log, previous_log


def table_block(data, handle, cursor=0):
    start, cursor = varint(handle, cursor)
    size, _ = varint(handle, cursor)
    end = start + size
    if end + 5 > len(data):
        raise ValueError("truncated LevelDB table block")
    codec = data[end]
    payload = data[start:end]
    if codec == 0:
        return payload
    if codec in (2, 4):
        return zlib.decompress(payload, -15 if codec == 4 else 15)
    raise ValueError(f"unsupported Bedrock LevelDB compression type {codec}")


def block_entries(data):
    cursor = 0
    key = b""
    restart_count = struct.unpack_from("<I", data, len(data) - 4)[0]
    end = len(data) - 4 * (restart_count + 1)
    if end < 0:
        raise ValueError("invalid LevelDB restart index")
    while cursor < end:
        shared, cursor = varint(data, cursor)
        suffix, cursor = varint(data, cursor)
        size, cursor = varint(data, cursor)
        if shared > len(key) or cursor + suffix + size > end:
            raise ValueError("invalid LevelDB table entry")
        key = key[:shared] + data[cursor:cursor + suffix]
        cursor += suffix
        yield key, data[cursor:cursor + size]
        cursor += size


def table_entries(data):
    if len(data) < 48 or data[-8:] != TABLE_MAGIC:
        raise ValueError("invalid Bedrock LevelDB table footer")
    _, cursor = varint(data, len(data) - 48)
    _, cursor = varint(data, cursor)
    for _, handle in block_entries(table_block(data, data, cursor)):
        for key, value in block_entries(table_block(data, handle)):
            if len(key) in (17, 18, 21, 22):
                sequence = struct.unpack_from("<Q", key, len(key) - 8)[0]
                yield key[:-8], sequence >> 8, sequence & 255, value


def wal_entries(data):
    for record in log_records(data):
        sequence, count = struct.unpack_from("<QI", record)
        cursor = 12
        for index in range(count):
            kind = record[cursor]
            key, cursor = field(record, cursor + 1)
            value = b""
            if kind == 1:
                value, cursor = field(record, cursor)
            elif kind != 0:
                raise ValueError(f"unsupported LevelDB write kind {kind}")
            yield key, sequence + index, kind, value
        if cursor != len(record):
            raise ValueError("invalid LevelDB write batch length")


class Snapshot:
    """Pinned descriptors and byte lengths returned by Bedrock's save query."""

    def __init__(self, directory, lengths):
        self.files = {}
        try:
            for name, length in lengths.items():
                if DB_FILE.fullmatch(name):
                    self.files[name] = (length, (directory / name).open("rb"))
        except BaseException:
            self.close()
            raise

    def read(self, name):
        length, stream = self.files[name]
        stream.seek(0)
        content = stream.read(length)
        if len(content) != length:
            raise ValueError(f"Bedrock snapshot was truncated at {name}")
        return content

    def close(self):
        for _, stream in self.files.values():
            stream.close()
        self.files.clear()


class CoverageIndex:
    """Reuse immutable table indexes across saves. Always replay the active WAL."""

    def __init__(self, dimension, coordinates):
        self.dimension = dimension
        self.coordinates = coordinates
        self.tables = {}

    def records(self, entries):
        result = {}
        for key, sequence, kind, value in entries:
            size = len(key)
            if size in (9, 10):
                dimension, offset = 0, 8
            elif size in (13, 14):
                dimension, offset = struct.unpack_from("<i", key, 8)[0], 12
            else:
                continue
            tag = key[offset]
            if dimension != self.dimension or tag not in (VERSION, LEGACY_VERSION, TERRAIN, BIOMES, FINALIZED):
                continue
            if size != offset + (2 if tag == TERRAIN else 1):
                continue
            coord = struct.unpack_from("<ii", key)
            if coord not in self.coordinates:
                continue
            marker = (tag << 8) | (key[-1] if tag == TERRAIN else 0)
            markers = result.setdefault(coord, {})
            previous = markers.get(marker)
            if previous is None or sequence > previous[0]:
                present = kind == 1 and (tag != FINALIZED or value == b"\x02\x00\x00\x00")
                markers[marker] = (sequence, present)
        return result

    def read(self, snapshot, targets):
        try:
            manifest = snapshot.read("CURRENT").decode("ascii").strip()
            if not re.fullmatch(r"MANIFEST-\d+", manifest):
                raise ValueError("invalid Bedrock CURRENT record")
            active, log, previous_log = manifest_files(snapshot.read(manifest))
            tables = {}
            for number in sorted(active):
                names = (f"{number:06d}.ldb", f"{number:06d}.sst")
                name = next((name for name in names if name in snapshot.files), None)
                if name is None:
                    raise ValueError(f"Bedrock snapshot omitted active table {number}")
                length = snapshot.files[name][0]
                identity = (name, length)
                if identity not in self.tables:
                    tables[identity] = self.records(table_entries(snapshot.read(name)))
                else:
                    tables[identity] = self.tables[identity]
            self.tables = tables

            indexes = list(tables.values())
            for name in sorted(snapshot.files):
                if not name.endswith(".log"):
                    continue
                number = int(name[:-4])
                if number >= log or number == previous_log:
                    indexes.append(self.records(wal_entries(snapshot.read(name))))

            merged = {}
            for index in indexes:
                smaller = targets if len(targets) < len(index) else index
                for coord in smaller:
                    if coord not in targets or coord not in index:
                        continue
                    markers = merged.setdefault(coord, {})
                    for marker, record in index[coord].items():
                        previous = markers.get(marker)
                        if previous is None or record[0] > previous[0]:
                            markers[marker] = record

            persisted = set()
            for coord, markers in merged.items():
                tags = {marker >> 8 for marker, (_, present) in markers.items() if present}
                # The End contains genuinely empty columns. Modern Bedrock
                # persists their biome data even when they have no solid subchunk.
                terrain = TERRAIN in tags or (self.dimension == 2 and BIOMES in tags)
                if FINALIZED in tags and tags.intersection((VERSION, LEGACY_VERSION)) and terrain:
                    persisted.add(coord)
            return persisted
        finally:
            snapshot.close()
