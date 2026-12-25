"""sam2env/Scripts/python.exe -I authoring/phone-test/decode.py <public folder> <scan.sog> [<scan.sog> ...]

What decode.html and exact.js compare a browser with: one scan's colour image and its true bytes, and the SHA-256 of
every image of every scan given (paths inside the public folder), all read with Pillow. Goes to results/decode."""
import hashlib, io, json, pathlib, sys, zipfile
from PIL import Image

public, out = pathlib.Path(sys.argv[1]), pathlib.Path(__file__).parent / 'results/decode'
out.mkdir(parents=True, exist_ok=True)
truth = {}
for n, scan in enumerate(sys.argv[2:]):
    tag = '-'.join(pathlib.PurePosixPath(scan).parts[1:])[:-4]
    with zipfile.ZipFile(public / scan) as z:
        for name in z.namelist():
            if not name.endswith('.webp'):
                continue
            raw = z.read(name)
            px = Image.open(io.BytesIO(raw)).convert('RGBA').tobytes()
            truth[f'{tag}-{name[:-5]}'] = hashlib.sha256(px).hexdigest()
            if n == 0 and name == 'sh0.webp':
                (out / 'sh0.webp').write_bytes(raw)
                (out / 'sh0.bin').write_bytes(px)
(out / 'truth.json').write_text(json.dumps(truth))
print(len(truth), 'images')
