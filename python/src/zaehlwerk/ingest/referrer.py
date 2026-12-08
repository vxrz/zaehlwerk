"""The host of a referrer URL.

TypeScript reads it with `new URL(referrer).hostname.toLowerCase()`, which
follows the WHATWG URL standard. This is the part of that standard the
host needs: the scheme, the authority, percent-decoding, IDNA, IPv4 and
IPv6 forms, and the forbidden host code points.
"""

from __future__ import annotations

import ipaddress
import re
from urllib.parse import unquote_to_bytes

__all__ = ["referrer_host"]

_SPECIAL = ("http", "https", "ws", "wss", "ftp", "file")
_SCHEME = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*):", re.ASCII)
# Tab, newline and carriage return are removed from a URL before parsing.
_STRIP_INSIDE = re.compile(r"[\t\n\r]")
_C0_SPACE = "".join(chr(c) for c in range(0x21))
_FORBIDDEN_HOST = set("\x00\t\n\r #/:<>?@[\\]^|")
_FORBIDDEN_DOMAIN = _FORBIDDEN_HOST | {chr(c) for c in range(0x20)} | {"%", "\x7f"}


def _ipv4_number(part: str) -> int | None:
    if part == "":
        return None
    if re.fullmatch(r"0[xX][0-9a-fA-F]*", part):
        return int(part[2:] or "0", 16)
    if re.fullmatch(r"0[0-7]+", part):
        return int(part, 8)
    if re.fullmatch(r"[0-9]+", part):
        return int(part)
    return None


def _ends_in_number(host: str) -> bool:
    parts = host.split(".")
    if parts[-1] == "":
        if len(parts) == 1:
            return False
        parts.pop()
    last = parts[-1]
    return bool(re.fullmatch(r"[0-9]+", last)) or (
        re.fullmatch(r"0[xX][0-9a-fA-F]*", last) is not None
    )


def _ipv4(host: str) -> str | None:
    parts = host.split(".")
    if parts[-1] == "" and len(parts) > 1:
        parts.pop()
    if len(parts) > 4:
        return None
    nums = [_ipv4_number(p) for p in parts]
    if any(n is None for n in nums):
        return None
    ints = [n for n in nums if n is not None]
    if any(n > 255 for n in ints[:-1]) or ints[-1] >= 256 ** (5 - len(ints)):
        return None
    value = ints[-1] + sum(n * 256 ** (3 - i) for i, n in enumerate(ints[:-1]))
    return str(ipaddress.IPv4Address(value))


def _ipv6(addr: ipaddress.IPv6Address) -> str:
    """The WHATWG serialisation: lower-case hex pieces, the first longest
    run of two or more zero pieces as `::`; no dotted IPv4 tail."""
    b = addr.packed
    pieces = [int.from_bytes(b[i : i + 2], "big") for i in range(0, 16, 2)]
    best, best_len, i = -1, 1, 0
    while i < 8:
        if pieces[i] != 0:
            i += 1
            continue
        j = i
        while j < 8 and pieces[j] == 0:
            j += 1
        if j - i > best_len:
            best, best_len = i, j - i
        i = j
    out = ""
    ignore0 = False
    for k, piece in enumerate(pieces):
        if ignore0 and piece == 0:
            continue
        ignore0 = False
        if best == k:
            out += "::" if k == 0 else ":"
            ignore0 = True
            continue
        out += f"{piece:x}"
        if k != 7:
            out += ":"
    return out


def _decode(s: str) -> str | None:
    try:
        return unquote_to_bytes(s).decode("utf-8")
    except UnicodeDecodeError:
        return None


def _domain(raw: str) -> str | None:
    decoded = _decode(raw)
    if decoded is None:
        return None
    try:
        ascii_host = decoded.lower() if decoded.isascii() else _to_ascii(decoded)
    except UnicodeError:
        return None
    if ascii_host == "" or any(c in _FORBIDDEN_DOMAIN for c in ascii_host):
        return None
    if _ends_in_number(ascii_host):
        return _ipv4(ascii_host)
    return ascii_host


def _to_ascii(host: str) -> str:
    labels = []
    for label in re.split(r"[.。．｡]", host):
        label = label.lower()
        labels.append(label if label.isascii() else label.encode("idna").decode())
    return ".".join(labels)


def _opaque(raw: str) -> str | None:
    if raw == "" or any(c in _FORBIDDEN_HOST for c in raw):
        return None
    return raw


def referrer_host(referrer: str | None) -> str | None:
    """Lowercase host of a referrer URL; no port, path or query. None if
    the text is not an absolute URL with a host."""
    if referrer is None or referrer == "":
        return None
    text = _STRIP_INSIDE.sub("", referrer.strip(_C0_SPACE))
    m = _SCHEME.match(text)
    if m is None:
        return None
    scheme = m.group(1).lower()
    rest = text[m.end() :]
    special = scheme in _SPECIAL
    if special:
        rest = rest.replace("\\", "/")
        if scheme == "file":
            return None  # `file:` has no host that a referrer would carry
        rest = rest.lstrip("/")
    elif rest.startswith("//"):
        rest = rest[2:]
    else:
        return None
    end = len(rest)
    for stop in "/?#":
        i = rest.find(stop)
        if i != -1:
            end = min(end, i)
    authority = rest[:end]
    if "@" in authority:
        authority = authority.rpartition("@")[2]
    if authority.startswith("["):
        close = authority.find("]")
        if close == -1:
            return None
        literal = authority[1:close]
        tail = authority[close + 1 :]
        if tail != "" and (
            not re.fullmatch(r":[0-9]*", tail) or int(tail[1:] or "0") > 65535
        ):
            return None
        try:
            addr = ipaddress.IPv6Address(literal)
        except ValueError:
            return None
        return f"[{_ipv6(addr)}]"
    host, sep, port = authority.partition(":")
    if sep and (not re.fullmatch(r"[0-9]*", port) or int(port or "0") > 65535):
        return None
    if host == "":
        return None
    result = _domain(host) if special else _opaque(host)
    return None if result is None else result.lower()
