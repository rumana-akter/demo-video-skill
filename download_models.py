"""Downloads the Kokoro voice models into ./models (or KOKORO_MODELS) and checks their SHA-256.

Usage: python download_models.py [--verify]
  --verify  only check the files that are already there
Standard library only, so it runs before the virtual environment exists.
"""
import hashlib
import os
import sys
import urllib.request
from pathlib import Path

BASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/'
FILES = {
    'kokoro-v1.0.onnx': (325532387, '7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5'),
    'voices-v1.0.bin': (28214398, 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d'),
}
DEST = Path(os.environ.get('KOKORO_MODELS') or Path(__file__).resolve().parent / 'models')


def sha256(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def good(p, size, digest):
    return p.exists() and p.stat().st_size == size and sha256(p) == digest


def main():
    verify_only = '--verify' in sys.argv
    DEST.mkdir(parents=True, exist_ok=True)
    failed = False
    for name, (size, digest) in FILES.items():
        p = DEST / name
        if good(p, size, digest):
            print(f'OK    {name}')
            continue
        if verify_only:
            print(f'FAIL  {name}: missing or checksum mismatch')
            failed = True
            continue
        tmp = p.with_name(name + '.part')
        print(f'Downloading {name} ({size / 1e6:.0f} MB)...')

        shown = [-1]

        def progress(blocks, bs, total):
            mb = int(min(blocks * bs, total or size) / 1e6)
            if mb >= shown[0] + 10 or blocks * bs >= (total or size):
                shown[0] = mb
                print(f'\r  {mb:4d} / {(total or size) / 1e6:.0f} MB', end='', flush=True)

        urllib.request.urlretrieve(BASE + name, tmp, progress)
        print()
        if not good(tmp, size, digest):
            tmp.unlink(missing_ok=True)
            print(f'FAIL  {name}: checksum mismatch after download (file removed)')
            failed = True
            continue
        tmp.replace(p)
        print(f'OK    {name}')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
