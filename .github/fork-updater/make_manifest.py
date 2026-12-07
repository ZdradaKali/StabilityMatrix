"""Builds the signed update manifest read by the fork's in-app updater.

Same format and signature as LykosAI's cdn.lykos.ai/update-v3.json (see UpdateInfo.GetSignedData),
signed with the fork's own Ed25519 key (public key in SignatureChecker.cs).

Usage: make_manifest.py <exe> <version> <exe_url> <changelog_url> <out.json>
Env:   UPDATE_SIGNING_KEY = PEM private key (GitHub secret)
"""
import json
import os
import sys
from datetime import datetime, timezone

import blake3
from cryptography.hazmat.primitives.serialization import load_pem_private_key

exe, version, url, changelog, out = sys.argv[1:6]

h = blake3.blake3()
with open(exe, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
hash_b3 = h.hexdigest()

# C#: ReleaseDate.ToString("yyyy-MM-ddTHH:mm:ss.ffffffzzz")
date = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f+00:00")
channel, update_type = "stable", 1  # UpdateChannel.Stable, UpdateType.Normal

signed = f"{version};{date};{channel};{update_type};{url};{changelog};{hash_b3}"
key = load_pem_private_key(os.environ["UPDATE_SIGNING_KEY"].encode(), password=None)
import base64

signature = base64.b64encode(key.sign(signed.encode())).decode()

info = {
    "version": version,
    "releaseDate": date,
    "channel": "Stable",
    "type": update_type,
    "url": url,
    "changelog": changelog,
    "hashBlake3": hash_b3,
    "signature": signature,
}
manifest = {"updates": {"Stable": {"win-x64": info}}}
with open(out, "w") as f:
    json.dump(manifest, f, indent=2)
print(signed)
