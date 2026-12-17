"""Offline voice for demo narration (Kokoro ONNX; nothing leaves the machine). demo.mjs calls this.

Usage: python tts.py <storyboard.json> <voice_dir> [--voice af_heart] [--speed 1.0]
Writes <voice_dir>/<id>.wav (mono PCM16) and <voice_dir>/manifest.json ({id: {"dur": seconds, "key": hash}}).

Clips are cached in .cache/tts by a hash of the model, voice, speed and spoken text, so only new or edited lines are
synthesized. Pronunciation: pronunciations.json (shared terms) plus "pronounce" in the storyboard; a line's own "speak"
wins over both.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys
from pathlib import Path

import soundfile as sf

HERE = Path(__file__).resolve().parent
MODEL_ID = 'kokoro-v1.0'


def load_json(p):
    return json.loads(p.read_text(encoding='utf-8')) if p.exists() else {}


def apply_dictionary(text, pron):
    for term in sorted(pron, key=len, reverse=True):
        text = re.sub(r'(?<![\w-])' + re.escape(term) + r'(?![\w-])', pron[term], text)
    return text


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('story')
    ap.add_argument('out')
    ap.add_argument('--voice', default='af_heart')
    ap.add_argument('--speed', type=float, default=1.0)
    a = ap.parse_args()

    story = json.loads(Path(a.story).read_text(encoding='utf-8'))
    lines = story['narration'] if isinstance(story, dict) else story
    pron = {k: v for k, v in load_json(HERE / 'pronunciations.json').items() if not k.startswith('_')}
    if isinstance(story, dict):
        pron.update(story.get('pronounce') or {})

    models = Path(os.environ.get('KOKORO_MODELS') or HERE / 'models')
    cache = HERE / '.cache' / 'tts'
    out = Path(a.out)
    cache.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    lang = 'en-gb' if a.voice.startswith('b') else 'en-us'

    kokoro, made, reused, manifest = None, 0, 0, {}
    for line in lines:
        spoken = line.get('speak') or apply_dictionary(line['text'], pron)
        key = hashlib.sha256(f'{MODEL_ID}|{a.voice}|{a.speed}|{lang}|{spoken}'.encode()).hexdigest()[:24]
        clip = cache / f'{key}.wav'
        if clip.exists():
            reused += 1
        else:
            if kokoro is None:
                if not (models / 'kokoro-v1.0.onnx').exists() or not (models / 'voices-v1.0.bin').exists():
                    sys.exit(f'Kokoro models not found in {models}. Run: npm run models')
                from kokoro_onnx import Kokoro
                kokoro = Kokoro(str(models / 'kokoro-v1.0.onnx'), str(models / 'voices-v1.0.bin'))
            samples, sr = kokoro.create(spoken, voice=a.voice, speed=a.speed, lang=lang)
            tmp = clip.with_name(clip.stem + '.tmp.wav')
            sf.write(str(tmp), samples, sr, subtype='PCM_16')
            tmp.replace(clip)
            made += 1
        shutil.copyfile(clip, out / f"{line['id']}.wav")
        info = sf.info(str(clip))
        manifest[line['id']] = {'dur': round(info.frames / info.samplerate, 3), 'key': key}

    (out / 'manifest.json').write_text(json.dumps(manifest, indent=1), encoding='utf-8')
    total = sum(m['dur'] for m in manifest.values())
    print(f'  {len(manifest)} lines, {total:.0f} s of speech ({made} new, {reused} from cache)')


if __name__ == '__main__':
    main()
