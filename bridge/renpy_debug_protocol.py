# DAP protocol helpers for Ren'Py debug bridge (Python 2/3 compatible subset)

from __future__ import division, absolute_import, with_statement, print_function, unicode_literals

import json
import struct


def read_message(read_fn):
    """Read one DAP message from a file-like object with a read(size) method."""
    header = b""
    while b"\r\n\r\n" not in header:
        chunk = read_fn(1)
        if not chunk:
            return None
        header += chunk
        if len(header) > 65536:
            return None

    header_text = header.decode("utf-8", "replace")
    content_length = None
    for line in header_text.split("\r\n"):
        if line.lower().startswith("content-length:"):
            content_length = int(line.split(":", 1)[1].strip())
            break

    if content_length is None:
        return None

    body = b""
    while len(body) < content_length:
        chunk = read_fn(content_length - len(body))
        if not chunk:
            return None
        body += chunk

    try:
        return json.loads(body.decode("utf-8"))
    except Exception:
        return None


def write_message(write_fn, message):
    body = json.dumps(message, ensure_ascii=False).encode("utf-8")
    header = ("Content-Length: %d\r\n\r\n" % len(body)).encode("utf-8")
    write_fn(header + body)


def make_response(request_seq, success, command, body=None, message=None):
    resp = {
        "type": "response",
        "request_seq": request_seq,
        "success": success,
        "command": command,
    }
    if body is not None:
        resp["body"] = body
    if message is not None:
        resp["message"] = message
    return resp


def make_event(event, body=None):
    msg = {"type": "event", "event": event}
    if body is not None:
        msg["body"] = body
    return msg
