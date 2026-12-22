#!/usr/bin/env python3
"""Upload an extension zip to extensions.gnome.org.

Same requests as `gnome-extensions upload` (GNOME 49 and later), for CI runners
that do not have it: log in to /api/v1/accounts/login/, then POST the zip to
/api/v1/extensions with the token. Standard library only.

Credentials come from the EGO_USERNAME and EGO_PASSWORD environment variables,
never from the command line. EGO_API overrides the API base URL, for tests.

Usage: EGO_USERNAME=... EGO_PASSWORD=... scripts/ego-upload.py --accept-tos dist/x.zip
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

API = os.environ.get("EGO_API", "https://extensions.gnome.org/api/v1").rstrip("/")
TIMEOUT = 120


def send(req):
    """Return (status, decoded JSON body) for a request, HTTP errors included."""
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as e:
        raw = e.read()
        status = e.code
    try:
        body = json.loads(raw) if raw else {}
    except ValueError:
        body = {"detail": raw.decode(errors="replace")[:500]}
    return status, body if isinstance(body, dict) else {"detail": body}


def login(user, password):
    data = urllib.parse.urlencode({"login": user, "password": password}).encode()
    status, body = send(urllib.request.Request(f"{API}/accounts/login/", data=data, method="POST"))
    if status != 200:
        sys.exit(f"login failed: HTTP {status} {body.get('detail', '')}".rstrip())
    token = body.get("token")
    if isinstance(token, dict) and token.get("token"):
        return token["token"]
    error = token.get("error") if isinstance(token, dict) else None
    sys.exit(f"login failed: {error or 'no token in the response'}")


def multipart(path):
    boundary = uuid.uuid4().hex
    with open(path, "rb") as f:
        content = f.read()
    name = os.path.basename(path)
    parts = [
        (f'--{boundary}\r\nContent-Disposition: form-data; name="source"; filename="{name}"\r\n'
         'Content-Type: application/zip\r\n\r\n').encode() + content + b"\r\n",
    ]
    for field in ("shell_license_compliant", "tos_compliant"):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\ntrue\r\n'.encode())
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def upload(token, path):
    body, content_type = multipart(path)
    req = urllib.request.Request(f"{API}/extensions", data=body, method="POST", headers={
        "Authorization": f"Token {token}",
        "Content-Type": content_type,
    })
    status, resp = send(req)
    if status != 201:
        sys.exit(f"upload of {path} failed: HTTP {status} {resp.get('detail', json.dumps(resp))}")
    print(f"uploaded {path}: {json.dumps(resp)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--accept-tos", action="store_true",
                        help="accept the terms of service shown at https://extensions.gnome.org/upload/")
    parser.add_argument("zips", nargs="+")
    args = parser.parse_args()

    if not args.accept_tos:
        sys.exit("refusing to upload: pass --accept-tos after reading https://extensions.gnome.org/upload/")
    user = os.environ.get("EGO_USERNAME")
    password = os.environ.get("EGO_PASSWORD")
    if not user or not password:
        sys.exit("EGO_USERNAME and EGO_PASSWORD must be set")
    for path in args.zips:
        if not os.path.isfile(path):
            sys.exit(f"no such file: {path}")

    token = login(user, password)
    for path in args.zips:
        upload(token, path)


if __name__ == "__main__":
    main()
