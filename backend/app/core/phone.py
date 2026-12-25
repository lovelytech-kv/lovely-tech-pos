"""Shared Sri Lanka phone normalization and display formatting helpers."""
from __future__ import annotations

import re

_STRIP_RE = re.compile(r"[\s\-().]+")


def normalize_phone(raw: str | None) -> str | None:
    """Normalize a Sri Lanka phone number for matching/search.

    Rules (Boss spec):
    - Spaces, dashes, parentheses, and dots removed.
    - Leading ``0094`` -> ``+94``.
    - Leading ``0`` -> ``+94``.
    - Leading ``94`` (11+ digits) -> ``+94...``.
    - Leading ``+94`` kept as-is.
    - 9-digit local number without leading 0 (e.g. ``770290008``) -> ``+94770290008``.
    - Other/foreign/short strings kept stripped as-is so matching still works without corrupting data.
    - Blank/None -> ``None``.
    """
    if raw is None:
        return None
    s = _STRIP_RE.sub("", str(raw).strip())
    if not s:
        return None
    if s.startswith("+94"):
        digits = s[3:]
        if digits.startswith("0") and digits[1:].isdigit():
            return "+94" + digits[1:]
        return s
    if s.startswith("0094") and s[4:].isdigit():
        digits = s[4:]
        if digits.startswith("0") and len(digits) == 10:
            digits = digits[1:]
        return "+94" + digits
    if s.startswith("94") and len(s) >= 11 and s[2:].isdigit():
        return "+" + s
    if s.startswith("0") and len(s) >= 9 and s[1:].isdigit():
        return "+94" + s[1:]
    if len(s) == 9 and s.isdigit():
        return "+94" + s
    return s


def format_phone_display(raw: str | None, normalized: str | None = None) -> str | None:
    """Format Sri Lanka numbers into readable local ``077 029 0008`` (3-3-4) format.

    Any unrecognized/foreign/short number is returned raw as entered.
    """
    raw_clean = str(raw).strip() if raw is not None else ""
    source = raw_clean or (str(normalized).strip() if normalized is not None else "")
    if not source:
        return None
    norm = normalize_phone(normalized or source)
    if norm and norm.startswith("+94"):
        tail = norm[3:]
        if len(tail) == 9 and tail.isdigit():
            local = "0" + tail
            return f"{local[:3]} {local[3:6]} {local[6:]}"
    return raw_clean or source
