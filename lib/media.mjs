import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const FPS = 25;
export const CELLS = 16;

export function run(cmd, args, { input, maxBuffer = 1 << 30 } = {}) {
    const r = spawnSync(cmd, args, { input, maxBuffer, windowsHide: true });
    if (r.error) throw new Error(`${cmd} could not start: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`${cmd} failed (${r.status}): ${String(r.stderr || '').trim().split('\n').slice(-6).join('\n')}`);
    return r.stdout;
}
const ffmpeg = args => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const X264 = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-an'];

export function frameCount(file) {
    const out = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]);
    return parseInt(String(out).trim(), 10);
}

// ---- WAV (PCM16 or float32, any channel count; returned as mono float) ----
export function readWav(file) {
    const b = fs.readFileSync(file);
    if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${file} is not a WAV file`);
    let off = 12, fmt = null, data = null;
    while (off + 8 <= b.length) {
        const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4);
        if (id === 'fmt ') fmt = { format: b.readUInt16LE(off + 8), ch: b.readUInt16LE(off + 10), sr: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
        if (id === 'data') data = b.subarray(off + 8, off + 8 + size);
        off += 8 + size + (size & 1);
    }
    if (!fmt || !data) throw new Error(`${file}: missing fmt or data chunk`);
    const bytes = fmt.bits / 8, n = Math.floor(data.length / bytes / fmt.ch);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) {
            const o = (i * fmt.ch + c) * bytes;
            s += fmt.format === 3 ? data.readFloatLE(o) : fmt.bits === 16 ? data.readInt16LE(o) / 32768 : data.readInt32LE(o) / 2147483648;
        }
        out[i] = s / fmt.ch;
    }
    return { sr: fmt.sr, samples: out };
}

export function writeWav(file, samples, sr) {
    const b = Buffer.alloc(44 + samples.length * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVE', 8);
    b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
    for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
    fs.writeFileSync(file, b);
}

// ---- Sync strip: first video time each line number appears in the bottom strip ----
export function decodeMarkers(webm, strip) {
    const raw = run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', webm, '-vf',
        `fps=${FPS},crop=iw:${strip}:0:ih-${strip},scale=${CELLS}:1:flags=area,format=gray`, '-f', 'rawvideo', '-']);
    const first = new Map();
    let last = -1;
    for (let k = 0; (k + 1) * CELLS <= raw.length; k++) {
        const f = raw.subarray(k * CELLS, (k + 1) * CELLS);
        if (!(f[0] > 170 && f[1] < 85 && f[CELLS - 2] > 170 && f[CELLS - 1] < 85)) continue;
        let v = 0;
        for (let i = 2; i < CELLS - 2; i++) v = (v << 1) | (f[i] > 127 ? 1 : 0);
        if (v !== last && v > 0 && !first.has(v)) first.set(v, k / FPS);
        last = v;
    }
    return first;
}

// ---- Segments (video only; the voice track is built once for the whole video) ----
export function stillSegment(stills, outMp4, W, H) {
    const list = outMp4 + '.txt';
    const esc = p => p.replace(/\\/g, '/').replace(/'/g, "'\\''");
    const lines = stills.flatMap(s => [`file '${esc(s.png)}'`, `duration ${s.dur.toFixed(3)}`]);
    lines.push(`file '${esc(stills[stills.length - 1].png)}'`);
    fs.writeFileSync(list, lines.join('\n'));
    ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-vf',
        `fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x0b2a4a,setsar=1`,
        ...X264, outMp4]);
    fs.rmSync(list, { force: true });
}

export function browserSegment(webm, outMp4, { trim, strip, W, H }) {
    ffmpeg(['-ss', trim.toFixed(3), '-i', webm, '-vf',
        `fps=${FPS},crop=iw:ih-${strip}:0:0,scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x0b2a4a,setsar=1`,
        ...X264, outMp4]);
}

// ---- Final assembly ----
export function assemble({ segments, voiceDir, outBase, silent }) {
    const list = outBase + '-segments.txt';
    fs.writeFileSync(list, segments.map(s => `file '${s.mp4.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const video = outBase + '-video.mp4';
    ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', video]);
    fs.rmSync(list, { force: true });

    const timeline = [];
    let offset = 0;
    for (const s of segments) {
        for (const l of s.lines) timeline.push({ ...l, start: +(offset + l.start).toFixed(3), scene: s.scene });
        offset += s.frames / FPS;
    }
    const duration = offset;
    const mp4 = outBase + (silent ? '-preview.mp4' : '.mp4');
    if (silent) {
        fs.renameSync(video, mp4);
        return { mp4, duration, timeline };
    }

    let sr = 0, track = null;
    for (const t of timeline) {
        const clip = readWav(path.join(voiceDir, `${t.id}.wav`));
        if (!track) { sr = clip.sr; track = new Float32Array(Math.ceil((duration + 1) * sr)); }
        if (clip.sr !== sr) throw new Error(`${t.id}.wav is ${clip.sr} Hz, expected ${sr} Hz`);
        const a = Math.max(0, Math.round(t.start * sr));
        for (let i = 0; i < clip.samples.length && a + i < track.length; i++) track[a + i] += clip.samples[i];
        t.end = +(t.start + clip.samples.length / sr).toFixed(3);
    }
    const wav = outBase + '-voice.wav';
    writeWav(wav, track ? track.subarray(0, Math.ceil(duration * sr)) : new Float32Array(Math.ceil(duration * 24000)), sr || 24000);
    ffmpeg(['-i', video, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
        '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
        '-movflags', '+faststart', mp4]);
    fs.rmSync(video, { force: true });
    return { mp4, wav, duration, timeline };
}

const stamp = x => {
    const ms = Math.max(0, Math.round(x * 1000));
    return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function writeSrt(file, timeline, duration) {
    const out = timeline.map((t, i) => {
        const next = i + 1 < timeline.length ? timeline[i + 1].start : duration;
        const end = Math.min((t.end ?? t.start + t.dur) + 0.3, next - 0.05);
        return `${i + 1}\n${stamp(t.start)} --> ${stamp(end)}\n${t.tag ? t.tag + ': ' : ''}${t.text}\n`;
    });
    fs.writeFileSync(file, out.join('\n'));
}

export function writeTalkTrack(file, story, timeline, duration, videoName) {
    let md = `# ${story.title || 'Demo'}: talk track\n\nVideo: \`${videoName}\` (${mmss(duration)}), voice-over and subtitles.\n`;
    if (story.meta) md += `${story.meta}\n`;
    md += '\n| Time | Tag | Said |\n|---|---|---|\n';
    for (const t of timeline) md += `| ${mmss(t.start)} | ${t.tag || ''} | ${t.text.replace(/\|/g, '\\|')} |\n`;
    fs.writeFileSync(file, md);
}

export function grabFrame(mp4, t, outJpg) {
    ffmpeg(['-ss', t.toFixed(2), '-i', mp4, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', outJpg]);
}
