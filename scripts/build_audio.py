#!/usr/bin/env python3
"""Build seamlessly extended 164-bar instrumental beat and calibrated timing.json."""

from __future__ import annotations

import array
import json
import math
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SOURCE_MP3 = ROOT_DIR / "audio" / "source" / "12.mp3"
OUTPUT_MP3 = ROOT_DIR / "audio" / "novogodnyaya-beat.mp3"
TIMING_JSON = ROOT_DIR / "data" / "timing.json"

# Audio grid constants from source PCM analysis (44100 Hz stereo)
SR = 44100
CHANNELS = 2
PRE_ROLL = 441          # 10ms cosine fade-in before Bar 1 Beat 1
S0 = 1100               # Bar 1 Beat 1 onset in source PCM
BLOCK4 = 477444         # Exact 4-bar period in samples
BAR = 119361            # Exact 1-bar period (4/4) in samples
BEAT = 29840.25         # Exact 1-beat period in samples
B_RAW_LEN = 477235      # Raw length of Block B (Bars 13-16) in source PCM (209 samples shorter)
XFADE = 882             # 20ms pre-beat linear crossfade window [-XFADE .. 0) before Beat 1
SILENCE_TAIL = 22050    # 0.5s silence tail after fade-out
TOTAL_BLOCKS = 41
TOTAL_BARS = TOTAL_BLOCKS * 4  # 164 bars

# 41 x 4-bar block schedule (Bars 1..164)
BLOCK_SCHEDULE = (
    ["A0"]                      # Block 0:     Bars 1-4     Intro
    + ["A", "A", "A", "B", "A", "A", "A", "A", "A"]  # Blocks 1-9:  Bars 5-40   Куплет 1
    + ["B"]                     # Block 10:    Bars 41-44   Interlude 1
    + ["A", "B"]                # Blocks 11-12: Bars 45-52  Припев 1
    + ["A"]                     # Block 13:    Bars 53-56   Interlude 2
    + ["A", "A", "A", "B", "A", "A", "A", "B", "A", "A", "A"]  # Blocks 14-24: Bars 57-100 Куплет 2
    + ["B"]                     # Block 25:    Bars 101-104 Interlude 3
    + ["A", "B"]                # Blocks 26-27: Bars 105-112 Припев 2
    + ["A"]                     # Block 28:    Bars 113-116 Interlude 4
    + ["A", "A", "A", "B", "A", "A", "A"]  # Blocks 29-35: Bars 117-144 Куплет 3
    + ["B"]                     # Block 36:    Bars 145-148 Interlude 5
    + ["A", "A", "B"]           # Blocks 37-39: Bars 149-160 Аутро
    + ["A"]                     # Block 40:    Bars 161-164 Outro Fade
)

assert len(BLOCK_SCHEDULE) == TOTAL_BLOCKS, f"Expected {TOTAL_BLOCKS} blocks, got {len(BLOCK_SCHEDULE)}"

META = {
    "kicker": "РЕМИКС В СТИЛЕ GUF · «НОВОГОДНЯЯ»",
    "title": "Новогодняя 2026",
    "subtitle": "Читать неспешно, в такт · короткие паузы в конце каждой строки",
    "closingText": "С наступающим, пацаны. Всем добра.",
    "audioSrc": "./audio/novogodnyaya-beat.mp3",
}

# Verbatim lyrics grouped by section & stanza with bar durations
LYRIC_SECTIONS = [
    {
        "section": "КУПЛЕТ 1",
        "stanzas": [
            (2, [
                "Зима, холодно, люди замерзают —",
                "Кто-то в Москве в пробке, кто-то в Гималаях.",
                "Столицу заносит двойная вьюга:",
                "Одну несёт с севера, вторую — из сторис с юга.",
            ]),
            (2, [
                "Один снег нам дарит небо,",
                "Второй летит из ленты — новости и шум, мы скроллим слепо.",
                "Кто-то пакует тридцать литров в ручную кладь,",
                "Чтоб свалить на зимовку и в шлёпках зумы катать.",
            ]),
            (2, [
                "Кто-то в пуховике до пят бредёт по району —",
                "Вместо старых ларьков: кофейни, барберы, пункты Озона.",
                "Я помню мир ещё до ИИ-агентов,",
                "Когда «сеньор» звучал как статус, а не повод для комментов.",
            ]),
            (2, [
                "Теперь в командных чатах тихо — боты пишут код и отчёты,",
                "А живой программист на пятом собесе опять без работы.",
                "Говорят, нейросеть всех заменит и срежет бюджет —",
                "И вчерашний тимлид уже приценил на доставку мопед.",
            ]),
            (2, [
                "Сидит на кухне, льёт в пиалу крепкий шу пуэр:",
                "«Блин, в двадцать первом я же был почти миллионер».",
            ]),
        ],
    },
    {
        "section": "ПРИПЕВ",
        "stanzas": [
            (1, [
                "Подарков ждут все:",
                "Девочки, мальчики,",
                "Номады в сандаликах,",
                "Бывшие начальники,",
                "Уволенный айтишник,",
                "Удалёнщик в тапочках,",
                "Солдаты и просветлённые —",
                "Ой, мамочки!",
            ]),
        ],
    },
    {
        "section": "КУПЛЕТ 2",
        "stanzas": [
            (2, [
                "А летом и осенью вроде всё как-то тянулось:",
                "Кто уехал, кто остался, половина переобулась.",
                "Вот Димон на Пхукете — он вообще всех переиграл:",
                "Его никто не увольнял — он сам забил на весь аврал.",
            ]),
            (2, [
                "Пару лет не работает — закрыл гештальт,",
                "Год переделывает дом, пока в Москве кладут асфальт.",
                "Херачит жёстко ИИшку: агенты, вайб-кодинг в потоке,",
                "Пока у всех в офисах митинги, спринты и сроки.",
            ]),
            (2, [
                "Дует мощно тайские бошки — через бонг и X-Max,",
                "Свой ремонт, свой ИИ, свой тропический релакс.",
                "Забавно смотреть, как наши к сорока меняют прошивку:",
                "Больше не гонят за статусом — будто нашли в ней ошибку.",
            ]),
            (2, [
                "У каждого свой движ и свой персональный трип:",
                "Кто на Бали ловил поток, а поймал только местный грипп.",
                "Другой на ретрите три дня молчит и смотрит в стену —",
                "Думает, почему к тридцати шести ноет спина и колено.",
            ]),
            (2, [
                "И есть те, кому сейчас не до зимы в тепле:",
                "Пацаны в брониках, в снегу — на мёрзлой спят земле.",
                "Там подарки простые: чтоб связь была, чтоб пронесло,",
                "Чтоб дома дождались и поскорее стало тепло.",
            ]),
            (2, [
                "А в городах под Новый год все снова обещают с января:",
                "Найти баланс, сменить расклад — и верить, что всё было не зря.",
            ]),
        ],
    },
    {
        "section": "ПРИПЕВ",
        "stanzas": [
            (1, [
                "Подарков ждут все:",
                "Девочки, мальчики,",
                "Криптаны, стартаперы,",
                "Бывшие начальники,",
                "Психологи, тарологи,",
                "Коучи в пижамочках,",
                "Вайб-кодер с X-Max —",
                "Ой, мамочки!",
            ]),
        ],
    },
    {
        "section": "КУПЛЕТ 3",
        "stanzas": [
            (2, [
                "Я не говорю, что я красавец и всё понял наперёд —",
                "Я так же втыкаю в экран, пока этот мир куда-то прёт.",
                "Просто к тридцати шести накрывает тихий сдвиг:",
                "Ты уже не споришь с миром — просто смотришь напрямик.",
            ]),
            (2, [
                "Многое, за чем бежали, вдруг теряет прежний вес —",
                "Меньше дёргаешься в гонке — и к другому интерес.",
                "И мало ли в зимний вечер — или в тёплый азиатский закат —",
                "Захочу пройтись налегке, без дедлайнов и умных цитат.",
            ]),
            (2, [
                "Зайти к своим в чайную, где на полке пуэр из Юньнани,",
                "Встретить старых друзей — без зумов, понтов и метаний.",
                "Заварить нормальный улун, перетереть за жизнь и сети,",
                "Залипнуть часа на полтора — будто нам снова по двадцать на свете.",
            ]),
            (2, [
                "Без понтов, без этого «успешного успеха» и прочей ваты —",
                "Ведь по сути все мы просто выросшие во дворах ребята.",
            ]),
        ],
    },
    {
        "section": "АУТРО",
        "stanzas": [
            (2, [
                "Подарков ждут все: девочки, мальчики...",
                "Номады в сандаликах, бывшие начальники...",
                "Удалёнщики, солдаты, просветлённые...",
                "Ой, мамочки... Ой, мам...",
            ]),
            (4, [
                "О том, что вижу — читаю. О том, что вижу... С наступающим, пацаны. Всем добра.",
            ]),
        ],
    },
]


def decode_mp3_to_stereo_float(mp3_path: Path, wav_path: Path) -> tuple[list[float], list[float]]:
    """Decode an MP3 file to normalized [-1, 1] stereo float channels via ffmpeg."""
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-i",
        str(mp3_path),
        "-ac",
        str(CHANNELS),
        "-ar",
        str(SR),
        "-c:a",
        "pcm_s16le",
        str(wav_path),
    ]
    subprocess.run(cmd, check=True)

    with wave.open(str(wav_path), "rb") as wf:
        assert wf.getnchannels() == CHANNELS, f"Expected {CHANNELS} channels"
        assert wf.getsampwidth() == 2, "Expected 16-bit PCM"
        assert wf.getframerate() == SR, f"Expected {SR} Hz"
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    pcm = array.array("h")
    pcm.frombytes(raw)
    if sys.byteorder != "little":
        pcm.byteswap()

    scale = 1.0 / 32768.0
    left = [s * scale for s in pcm[0::2]]
    right = [s * scale for s in pcm[1::2]]
    return left, right


def write_stereo_wav(wav_path: Path, left: list[float], right: list[float]) -> None:
    """Write normalized [-1, 1] stereo float channels to a 16-bit PCM WAV file."""
    n = len(left)
    assert len(right) == n

    pcm = array.array("h", [0]) * (n * 2)
    for i in range(n):
        l_val = int(round(left[i] * 32767.0))
        r_val = int(round(right[i] * 32767.0))
        if l_val > 32767:
            l_val = 32767
        elif l_val < -32768:
            l_val = -32768
        if r_val > 32767:
            r_val = 32767
        elif r_val < -32768:
            r_val = -32768
        pcm[2 * i] = l_val
        pcm[2 * i + 1] = r_val

    if sys.byteorder != "little":
        pcm.byteswap()

    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def stretch_channel_linear(channel: list[float], target_len: int) -> list[float]:
    """Stretch a 1D channel smoothly from len(channel) to target_len via linear interpolation."""
    src_len = len(channel)
    out = [0.0] * target_len
    scale = (src_len - 1) / (target_len - 1)
    max_idx = src_len - 1

    for i in range(target_len):
        pos = i * scale
        idx = int(pos)
        if idx >= max_idx:
            out[i] = channel[max_idx]
        else:
            t = pos - idx
            out[i] = (1.0 - t) * channel[idx] + t * channel[idx + 1]
    return out


def cross_correlate_lag(
    ref_mono: list[float],
    target_mono: list[float],
    min_lag: int,
    max_lag: int,
    window_len: int,
) -> tuple[int, float]:
    """Find sample lag in [min_lag, max_lag] maximizing normalized cross-correlation."""
    ref_slice = ref_mono[:window_len]
    ref_energy = math.sqrt(sum(x * x for x in ref_slice))
    if ref_energy == 0.0:
        raise ValueError("Reference slice has zero energy")

    # Coarse search (step 8 over first 4410 samples)
    coarse_len = min(4410, window_len)
    coarse_ref = ref_mono[:coarse_len]
    best_coarse_lag = min_lag
    best_coarse_score = -1e18

    for lag in range(min_lag, max_lag + 1, 8):
        if lag + window_len > len(target_mono):
            break
        dot = 0.0
        for j in range(coarse_len):
            dot += coarse_ref[j] * target_mono[lag + j]
        if dot > best_coarse_score:
            best_coarse_score = dot
            best_coarse_lag = lag

    # Fine search around coarse winner
    fine_start = max(min_lag, best_coarse_lag - 24)
    fine_end = min(max_lag, best_coarse_lag + 24)
    best_lag = fine_start
    best_corr = -1e18

    for lag in range(fine_start, fine_end + 1):
        if lag + window_len > len(target_mono):
            break
        dot = 0.0
        tgt_energy_sq = 0.0
        for j in range(window_len):
            tv = target_mono[lag + j]
            dot += ref_slice[j] * tv
            tgt_energy_sq += tv * tv
        denom = ref_energy * math.sqrt(tgt_energy_sq)
        corr = dot / denom if denom > 0.0 else 0.0
        if corr > best_corr:
            best_corr = corr
            best_lag = lag

    return best_lag, best_corr


def build_segments(first_beat_offset_sec: float, bar_sec: float) -> list[dict]:
    """Build contiguous gapless 164-bar segment schedule with 100% verbatim lyrics."""
    def bar_time(bar_1_indexed: int) -> float:
        return round(first_beat_offset_sec + (bar_1_indexed - 1) * bar_sec, 6)

    segments: list[dict] = []

    # Intro (Bars 1-4)
    first_verse_line = LYRIC_SECTIONS[0]["stanzas"][0][1][0]
    segments.append({
        "id": "intro",
        "type": "instrumental",
        "uiState": "intro",
        "label": "Вступление",
        "nextSection": "КУПЛЕТ 1",
        "startBar": 1,
        "endBar": 4,
        "startSec": bar_time(1),
        "endSec": bar_time(5),
        "nextLinePreview": first_verse_line,
    })

    cursor_bar = 5
    line_idx = 0

    for sec_idx, sec in enumerate(LYRIC_SECTIONS):
        section_name = sec["section"]
        for stanza_idx, (bars_per_line, lines) in enumerate(sec["stanzas"], start=1):
            for text in lines:
                line_num = line_idx + 1
                start_bar = cursor_bar
                end_bar = cursor_bar + bars_per_line - 1
                segments.append({
                    "id": f"line-{line_num:02d}",
                    "type": "lyric",
                    "uiState": "lyrics",
                    "section": section_name,
                    "stanza": stanza_idx,
                    "lineIndex": line_idx,
                    "bars": bars_per_line,
                    "startBar": start_bar,
                    "endBar": end_bar,
                    "startSec": bar_time(start_bar),
                    "endSec": bar_time(end_bar + 1),
                    "readRatio": 0.78,
                    "text": text,
                })
                cursor_bar = end_bar + 1
                line_idx += 1

        # Insert 4-bar interlude between lyric sections (5 interludes total)
        if sec_idx < len(LYRIC_SECTIONS) - 1:
            next_sec = LYRIC_SECTIONS[sec_idx + 1]
            interlude_num = sec_idx + 1
            start_bar = cursor_bar
            end_bar = cursor_bar + 3
            segments.append({
                "id": f"interlude-{interlude_num}",
                "type": "instrumental",
                "uiState": "interlude",
                "label": "Проигрыш",
                "nextSection": next_sec["section"],
                "startBar": start_bar,
                "endBar": end_bar,
                "startSec": bar_time(start_bar),
                "endSec": bar_time(end_bar + 1),
                "nextLinePreview": next_sec["stanzas"][0][1][0],
            })
            cursor_bar = end_bar + 1

    # Outro Instrumental Fade (Bars 161-164)
    assert cursor_bar == 161, f"Expected Outro fade at bar 161, got {cursor_bar}"
    segments.append({
        "id": "outro-fade",
        "type": "instrumental",
        "uiState": "outro_fade",
        "label": "Финальный бит",
        "nextSection": None,
        "startBar": 161,
        "endBar": 164,
        "startSec": bar_time(161),
        "endSec": bar_time(165),
        "nextLinePreview": None,
    })

    # Verify strict gapless invariants
    assert line_idx == 75, f"Expected 75 lyric lines, got {line_idx}"
    assert len(segments) == 82, f"Expected 82 total segments, got {len(segments)}"
    assert segments[0]["startBar"] == 1
    assert segments[-1]["endBar"] == TOTAL_BARS
    for i in range(len(segments) - 1):
        assert segments[i]["endBar"] + 1 == segments[i + 1]["startBar"]
        assert segments[i]["endSec"] == segments[i + 1]["startSec"]

    return segments


def main() -> None:
    if not SOURCE_MP3.exists():
        raise FileNotFoundError(f"Source MP3 missing: {SOURCE_MP3}")

    OUTPUT_MP3.parent.mkdir(parents=True, exist_ok=True)
    TIMING_JSON.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp = Path(tmp_dir)
        src_wav = tmp / "source.wav"
        assembled_wav = tmp / "assembled.wav"
        decoded_wav = tmp / "decoded.wav"

        print(f"Decoding {SOURCE_MP3}...")
        src_l, src_r = decode_mp3_to_stereo_float(SOURCE_MP3, src_wav)
        src_len = len(src_l)
        print(f"Decoded {src_len} stereo frames ({src_len / SR:.6f}s)")

        # Extract A0: [S0 - PRE_ROLL : S0 + BLOCK4] with 10ms cosine fade-in on [0..PRE_ROLL)
        a0_l = src_l[S0 - PRE_ROLL : S0 + BLOCK4]
        a0_r = src_r[S0 - PRE_ROLL : S0 + BLOCK4]
        for k in range(PRE_ROLL):
            gain = 0.5 * (1.0 - math.cos(math.pi * k / PRE_ROLL))
            a0_l[k] *= gain
            a0_r[k] *= gain

        # Extract A: core Bars 5-8 + 20ms pre-roll immediately preceding Bar 5 Beat 1
        a_start = S0 + BLOCK4
        a_pre_l = src_l[a_start - XFADE : a_start]
        a_pre_r = src_r[a_start - XFADE : a_start]
        a_core_l = src_l[a_start : a_start + BLOCK4]
        a_core_r = src_r[a_start : a_start + BLOCK4]

        # Extract B: raw Bars 13-16 (477235 samples) stretched smoothly to BLOCK4 (477444)
        # BEFORE any pre-roll/crossfade window, paired with 20ms pre-roll from end of Bar 12
        b_start = S0 + 3 * BLOCK4
        b_pre_l = src_l[b_start - XFADE : b_start]
        b_pre_r = src_r[b_start - XFADE : b_start]
        b_raw_l = src_l[b_start : b_start + B_RAW_LEN]
        b_raw_r = src_r[b_start : b_start + B_RAW_LEN]
        assert len(b_raw_l) == B_RAW_LEN

        print(f"Stretching Block B ({B_RAW_LEN} -> {BLOCK4} samples)...")
        b_core_l = stretch_channel_linear(b_raw_l, BLOCK4)
        b_core_r = stretch_channel_linear(b_raw_r, BLOCK4)

        blocks = {
            "A": (a_pre_l, a_pre_r, a_core_l, a_core_r),
            "B": (b_pre_l, b_pre_r, b_core_l, b_core_r),
        }

        # Pre-allocate assembled stereo output buffer
        total_audio_frames = PRE_ROLL + TOTAL_BLOCKS * BLOCK4
        total_frames = total_audio_frames + SILENCE_TAIL
        out_l = [0.0] * total_frames
        out_r = [0.0] * total_frames

        # Block 0: A0 at [0 .. PRE_ROLL + BLOCK4)
        out_l[0 : PRE_ROLL + BLOCK4] = a0_l
        out_r[0 : PRE_ROLL + BLOCK4] = a0_r

        # Blocks 1..40: phase-locked pre-beat linear crossfade on [cursor - XFADE .. cursor)
        for i in range(1, TOTAL_BLOCKS):
            kind = BLOCK_SCHEDULE[i]
            pre_l, pre_r, core_l, core_r = blocks[kind]
            cursor = PRE_ROLL + i * BLOCK4

            for k in range(XFADE):
                t = k / XFADE
                inv_t = 1.0 - t
                idx = cursor - XFADE + k
                out_l[idx] = inv_t * out_l[idx] + t * pre_l[k]
                out_r[idx] = inv_t * out_r[idx] + t * pre_r[k]

            out_l[cursor : cursor + BLOCK4] = core_l
            out_r[cursor : cursor + BLOCK4] = core_r

        # Block 40 (Bars 161-164): smooth cosine fade-out over Bars 162-164 (last 3 bars)
        block40_cursor = PRE_ROLL + (TOTAL_BLOCKS - 1) * BLOCK4
        fade_start = block40_cursor + BAR
        fade_len = 3 * BAR
        assert fade_start + fade_len == total_audio_frames
        for k in range(fade_len):
            gain = 0.5 * (1.0 + math.cos(math.pi * k / (fade_len - 1)))
            idx = fade_start + k
            out_l[idx] *= gain
            out_r[idx] *= gain

        # Clipping invariant check before writing WAV
        max_peak = max(max(abs(x) for x in out_l), max(abs(x) for x in out_r))
        print(f"Max assembled peak amplitude: {max_peak:.6f}")
        assert max_peak <= 1.0, f"Clipping detected: max_peak={max_peak}"

        print("Writing temporary WAV and encoding MP3 (192k CBR, 44100 Hz, stereo)...")
        write_stereo_wav(assembled_wav, out_l, out_r)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(assembled_wav),
                "-c:a",
                "libmp3lame",
                "-b:a",
                "192k",
                "-ac",
                str(CHANNELS),
                "-ar",
                str(SR),
                str(OUTPUT_MP3),
            ],
            check=True,
        )

        # Post-encode waveform cross-correlation calibration
        print("Decoding output MP3 for post-encode Beat 1 cross-correlation...")
        dec_l, dec_r = decode_mp3_to_stereo_float(OUTPUT_MP3, decoded_wav)
        dec_frames = len(dec_l)
        duration_sec = dec_frames / SR
        dec_mono = [0.5 * (dec_l[i] + dec_r[i]) for i in range(dec_frames)]

        ref_a0_mono = [0.5 * (a0_l[PRE_ROLL + i] + a0_r[PRE_ROLL + i]) for i in range(BLOCK4)]
        ref_a_mono = [0.5 * (a_core_l[i] + a_core_r[i]) for i in range(BLOCK4)]
        ref_b_mono = [0.5 * (b_core_l[i] + b_core_r[i]) for i in range(BLOCK4)]

        lag_samples, corr0 = cross_correlate_lag(
            ref_a0_mono, dec_mono, min_lag=0, max_lag=5000, window_len=22050
        )
        first_beat_offset_sec = lag_samples / SR
        print(
            f"Calibrated Block 0 Beat 1 lag: {lag_samples} samples "
            f"({first_beat_offset_sec:.6f}s), corr={corr0:.6f}"
        )

        # Verify all 41 blocks stay phase-locked to firstBeatOffsetSec + i * BLOCK4
        max_drift_samples = 0
        min_block_corr = 1.0
        for i in range(TOTAL_BLOCKS):
            kind = BLOCK_SCHEDULE[i]
            ref = ref_a0_mono if kind == "A0" else (ref_a_mono if kind == "A" else ref_b_mono)
            expected = lag_samples + i * BLOCK4
            actual_lag, corr = cross_correlate_lag(
                ref, dec_mono, expected - 600, expected + 600, window_len=22050
            )
            drift = abs(actual_lag - expected)
            if drift > max_drift_samples:
                max_drift_samples = drift
            if corr < min_block_corr:
                min_block_corr = corr

        print(
            f"Verified all {TOTAL_BLOCKS} blocks: max drift = {max_drift_samples} samples "
            f"({max_drift_samples / SR * 1000:.3f}ms), min block corr = {min_block_corr:.6f}"
        )

    # Generate calibrated data/timing.json
    beat_sec = BEAT / SR
    bar_sec = BAR / SR
    bpm = 60.0 / beat_sec
    segments = build_segments(first_beat_offset_sec, bar_sec)

    timing_data = {
        "version": 1,
        "meta": META,
        "audio": {
            "sampleRate": SR,
            "bpm": round(bpm, 4),
            "beatSec": round(beat_sec, 7),
            "barSec": round(bar_sec, 7),
            "totalBars": TOTAL_BARS,
            "firstBeatOffsetSec": round(first_beat_offset_sec, 6),
            "durationSec": round(duration_sec, 6),
        },
        "segments": segments,
    }

    TIMING_JSON.write_text(
        json.dumps(timing_data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {OUTPUT_MP3} ({OUTPUT_MP3.stat().st_size} bytes)")
    print(f"Wrote {TIMING_JSON} ({len(segments)} segments)")


if __name__ == "__main__":
    main()
