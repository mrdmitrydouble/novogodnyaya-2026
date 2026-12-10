#!/usr/bin/env python3
"""
Black-box verification of audio/novogodnyaya-beat.mp3 and data/timing.json
against audio/source/12.mp3 and the canonical Reference Material from ORIGINAL_REQUEST.md.
"""

from __future__ import annotations

import array
import json
import math
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_MP3 = ROOT / "audio" / "source" / "12.mp3"
BUILT_MP3 = ROOT / "audio" / "novogodnyaya-beat.mp3"
TIMING_JSON = ROOT / "data" / "timing.json"

SR = 44100
S0 = 1100
BLOCK4 = 477444
BAR = 119361
BEAT = 29840.25
XFADE = 882
B_RAW_LEN = 477235
EXPECTED_BPM = 88.6722
EXPECTED_TOTAL_BARS = 164

# 41 x 4-bar blocks = 164 bars
BLOCK_SCHEDULE = [
    "A0",  # Block 0: Intro (Bars 1-4)
    "A", "A", "A", "B", "A", "A", "A", "A", "A",  # Blocks 1-9: Куплет 1 (Bars 5-40)
    "B",  # Block 10: Interlude 1 (Bars 41-44)
    "A", "B",  # Blocks 11-12: Припев 1 (Bars 45-52)
    "A",  # Block 13: Interlude 2 (Bars 53-56)
    "A", "A", "A", "B", "A", "A", "A", "B", "A", "A", "A",  # Blocks 14-24: Куплет 2 (Bars 57-100)
    "B",  # Block 25: Interlude 3 (Bars 101-104)
    "A", "B",  # Blocks 26-27: Припев 2 (Bars 105-112)
    "A",  # Block 28: Interlude 4 (Bars 113-116)
    "A", "A", "A", "B", "A", "A", "A",  # Blocks 29-35: Куплет 3 (Bars 117-144)
    "B",  # Block 36: Interlude 5 (Bars 145-148)
    "A", "A", "B",  # Blocks 37-39: Аутро (Bars 149-160)
    "A",  # Block 40: Outro Fade (Bars 161-164)
]

CANONICAL_META = {
    "kicker": "РЕМИКС В СТИЛЕ GUF · «НОВОГОДНЯЯ»",
    "title": "Новогодняя 2026",
    "subtitle": "Читать неспешно, в такт · короткие паузы в конце каждой строки",
}

# (section_name, bars_per_line, text) for all 75 verbatim lines
CANONICAL_LINES: list[tuple[str, int, str]] = [
    # КУПЛЕТ 1 (18 lines x 2 bars = 36 bars, Bars 5-40)
    ("КУПЛЕТ 1", 2, "Зима, холодно, люди замерзают —"),
    ("КУПЛЕТ 1", 2, "Кто-то в Москве в пробке, кто-то в Гималаях."),
    ("КУПЛЕТ 1", 2, "Столицу заносит двойная вьюга:"),
    ("КУПЛЕТ 1", 2, "Одну несёт с севера, вторую — из сторис с юга."),
    ("КУПЛЕТ 1", 2, "Один снег нам дарит небо,"),
    ("КУПЛЕТ 1", 2, "Второй летит из ленты — новости и шум, мы скроллим слепо."),
    ("КУПЛЕТ 1", 2, "Кто-то пакует тридцать литров в ручную кладь,"),
    ("КУПЛЕТ 1", 2, "Чтоб свалить на зимовку и в шлёпках зумы катать."),
    ("КУПЛЕТ 1", 2, "Кто-то в пуховике до пят бредёт по району —"),
    ("КУПЛЕТ 1", 2, "Вместо старых ларьков: кофейни, барберы, пункты Озона."),
    ("КУПЛЕТ 1", 2, "Я помню мир ещё до ИИ-агентов,"),
    ("КУПЛЕТ 1", 2, "Когда «сеньор» звучал как статус, а не повод для комментов."),
    ("КУПЛЕТ 1", 2, "Теперь в рабочих чатах тихо — боты пишут код и отчёты,"),
    ("КУПЛЕТ 1", 2, "А живой разработчик на пятом собесе опять без работы."),
    ("КУПЛЕТ 1", 2, "Говорят, нейросеть всех заменит и срежет бюджет —"),
    ("КУПЛЕТ 1", 2, "И вчерашний тимлид уже приценил на доставку мопед."),
    ("КУПЛЕТ 1", 2, "Сидит на кухне, льёт в пиалу крепкий шу пуэр:"),
    ("КУПЛЕТ 1", 2, "«Блин, в двадцать первом я же был почти миллионер»."),
    # ПРИПЕВ 1 (8 lines x 1 bar = 8 bars, Bars 45-52)
    ("ПРИПЕВ", 1, "Подарков ждут все:"),
    ("ПРИПЕВ", 1, "Девочки, мальчики,"),
    ("ПРИПЕВ", 1, "Номады в сандаликах,"),
    ("ПРИПЕВ", 1, "Бывшие начальники,"),
    ("ПРИПЕВ", 1, "Уволенный айтишник,"),
    ("ПРИПЕВ", 1, "Удалёнщик в тапочках,"),
    ("ПРИПЕВ", 1, "Солдаты и просветлённые —"),
    ("ПРИПЕВ", 1, "Ой, мамочки!"),
    # КУПЛЕТ 2 (22 lines x 2 bars = 44 bars, Bars 57-100)
    ("КУПЛЕТ 2", 2, "А летом и осенью вроде всё как-то тянулось:"),
    ("КУПЛЕТ 2", 2, "Кто уехал, кто остался, половина переобулась."),
    ("КУПЛЕТ 2", 2, "Вот Димон на Пхукете — он вообще всех переиграл:"),
    ("КУПЛЕТ 2", 2, "Его никто не увольнял — он сам забил на весь аврал."),
    ("КУПЛЕТ 2", 2, "Пару лет не работает — закрыл гештальт,"),
    ("КУПЛЕТ 2", 2, "Год переделывает дом, пока в Москве кладут асфальт."),
    ("КУПЛЕТ 2", 2, "Херачит жёстко ИИшку: агенты, вайб-кодинг в потоке,"),
    ("КУПЛЕТ 2", 2, "Пока у всех в офисах митинги, спринты и сроки."),
    ("КУПЛЕТ 2", 2, "Дует мощно тайские бошки — через бонг и X-Max,"),
    ("КУПЛЕТ 2", 2, "Свой ремонт, свой ИИ, свой тропический релакс."),
    ("КУПЛЕТ 2", 2, "Забавно смотреть, как наши к сорока меняют прошивку:"),
    ("КУПЛЕТ 2", 2, "Больше не гонят за статусом — будто нашли в ней ошибку."),
    ("КУПЛЕТ 2", 2, "У каждого свой движ и свой персональный трип:"),
    ("КУПЛЕТ 2", 2, "Кто на Бали ловил поток, а поймал только местный грипп."),
    ("КУПЛЕТ 2", 2, "Другой на ретрите три дня молчит и смотрит в стену —"),
    ("КУПЛЕТ 2", 2, "Думает, почему к тридцати шести ноет спина и колено."),
    ("КУПЛЕТ 2", 2, "И есть те, кому сейчас не до зимы в тепле:"),
    ("КУПЛЕТ 2", 2, "Мужики в брониках, в снегу — на мёрзлой спят земле."),
    ("КУПЛЕТ 2", 2, "Там подарки простые: чтоб связь была, чтоб пронесло,"),
    ("КУПЛЕТ 2", 2, "Чтоб дома дождались и поскорее стало тепло."),
    ("КУПЛЕТ 2", 2, "А в городах под Новый год все снова обещают с января:"),
    ("КУПЛЕТ 2", 2, "Найти баланс, сменить расклад — и верить, что всё было не зря."),
    # ПРИПЕВ 2 (8 lines x 1 bar = 8 bars, Bars 105-112)
    ("ПРИПЕВ", 1, "Подарков ждут все:"),
    ("ПРИПЕВ", 1, "Девочки, мальчики,"),
    ("ПРИПЕВ", 1, "Криптаны, стартаперы,"),
    ("ПРИПЕВ", 1, "Бывшие начальники,"),
    ("ПРИПЕВ", 1, "Психологи, тарологи,"),
    ("ПРИПЕВ", 1, "Коучи в пижамочках,"),
    ("ПРИПЕВ", 1, "Вайб-кодер с X-Max —"),
    ("ПРИПЕВ", 1, "Ой, мамочки!"),
    # КУПЛЕТ 3 (14 lines x 2 bars = 28 bars, Bars 117-144)
    ("КУПЛЕТ 3", 2, "Я не говорю, что я красавец и всё понял наперёд —"),
    ("КУПЛЕТ 3", 2, "Я так же втыкаю в экран, пока этот мир куда-то прёт."),
    ("КУПЛЕТ 3", 2, "Просто к тридцати шести накрывает странный сдвиг:"),
    ("КУПЛЕТ 3", 2, "Вроде всё уже видал, а жить по-старому — тупик."),
    ("КУПЛЕТ 3", 2, "Всё, за чем бежали раньше, вдруг теряет прежний вес —"),
    ("КУПЛЕТ 3", 2, "И в обычной тихой жизни появляется интерес."),
    ("КУПЛЕТ 3", 2, "И мало ли в зимний вечер — или в тёплый азиатский закат —"),
    ("КУПЛЕТ 3", 2, "Захочу пройтись налегке, без дедлайнов и умных цитат."),
    ("КУПЛЕТ 3", 2, "Зайти к своим в чайную, где на полке пуэр из Юньнани,"),
    ("КУПЛЕТ 3", 2, "Встретить старых друзей — без зумов, понтов и метаний."),
    ("КУПЛЕТ 3", 2, "Заварить нормальный улун, перетереть за жизнь и сети,"),
    ("КУПЛЕТ 3", 2, "Залипнуть часа на полтора — будто нам снова по двадцать на свете."),
    ("КУПЛЕТ 3", 2, "Без понтов, без этого «успешного успеха» и прочей ваты —"),
    ("КУПЛЕТ 3", 2, "Ведь по сути все мы просто выросшие во дворах ребята."),
    # АУТРО (5 lines: 4x2 + 1x4 = 12 bars, Bars 149-160)
    ("АУТРО", 2, "Подарков ждут все: девочки, мальчики..."),
    ("АУТРО", 2, "Номады в сандаликах, бывшие начальники..."),
    ("АУТРО", 2, "Удалёнщики, солдаты, просветлённые..."),
    ("АУТРО", 2, "Ой, мамочки... Ой, мам..."),
    ("АУТРО", 4, "О том, что вижу — читаю. О том, что вижу... С наступающим, пацаны. Всем добра."),
]

assert len(CANONICAL_LINES) == 75


def decode_to_wav(mp3_path: Path, wav_path: Path) -> tuple[array.array, int]:
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-i", str(mp3_path),
        "-ac", "2", "-ar", str(SR),
        "-c:a", "pcm_s16le",
        str(wav_path),
    ]
    subprocess.run(cmd, check=True)
    with wave.open(str(wav_path), "rb") as wf:
        assert wf.getnchannels() == 2, f"Expected stereo WAV, got {wf.getnchannels()}"
        assert wf.getframerate() == SR, f"Expected {SR} Hz, got {wf.getframerate()}"
        assert wf.getsampwidth() == 2, f"Expected 16-bit PCM, got {wf.getsampwidth()}"
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    samples = array.array("h")
    samples.frombytes(raw)
    return samples, n_frames


def decode_to_f32(mp3_path: Path, raw_path: Path) -> array.array:
    cmd = [
        "ffmpeg", "-y", "-v", "error",
        "-i", str(mp3_path),
        "-ac", "2", "-ar", str(SR),
        "-f", "f32le", "-c:a", "pcm_f32le",
        str(raw_path),
    ]
    subprocess.run(cmd, check=True)
    data = array.array("f")
    with open(raw_path, "rb") as f:
        data.frombytes(f.read())
    return data


def stereo_to_mono_norm(samples: array.array, n_frames: int) -> list[float]:
    scale = 1.0 / 65536.0
    return [(samples[2 * i] + samples[2 * i + 1]) * scale for i in range(n_frames)]


def normalized_corr(sig: list[float], sig_start: int, ref: list[float], step: int = 1) -> float:
    n = len(ref)
    if sig_start < 0 or sig_start + n > len(sig):
        return -1.0
    dot = 0.0
    e_sig = 0.0
    e_ref = 0.0
    for k in range(0, n, step):
        a = sig[sig_start + k]
        b = ref[k]
        dot += a * b
        e_sig += a * a
        e_ref += b * b
    denom = math.sqrt(e_sig * e_ref)
    return dot / denom if denom > 1e-12 else 0.0


def find_best_lag(
    sig: list[float],
    expected_pos: int,
    ref: list[float],
    search_min: int,
    search_max: int,
    coarse_step: int = 8,
    coarse_sample_step: int = 8,
) -> tuple[int, float]:
    best_lag = 0
    best_corr = -2.0
    for lag in range(search_min, search_max + 1, coarse_step):
        c = normalized_corr(sig, expected_pos + lag, ref, step=coarse_sample_step)
        if c > best_corr:
            best_corr = c
            best_lag = lag

    fine_lo = max(search_min, best_lag - coarse_step - 4)
    fine_hi = min(search_max, best_lag + coarse_step + 4)
    best_fine_lag = best_lag
    best_fine_corr = -2.0
    for lag in range(fine_lo, fine_hi + 1):
        c = normalized_corr(sig, expected_pos + lag, ref, step=2)
        if c > best_fine_corr:
            best_fine_corr = c
            best_fine_lag = lag
    # Final 1-sample check right around winner
    final_corr = normalized_corr(sig, expected_pos + best_fine_lag, ref, step=1)
    return best_fine_lag, final_corr


def verify_timing_json() -> dict:
    assert TIMING_JSON.exists(), f"Missing {TIMING_JSON}"
    with open(TIMING_JSON, "r", encoding="utf-8") as f:
        data = json.load(f)

    meta = data.get("meta", {})
    for key, expected_val in CANONICAL_META.items():
        actual = meta.get(key)
        assert actual == expected_val, (
            f"meta.{key} mismatch:\n  expected: {expected_val!r}\n  actual:   {actual!r}"
        )
    assert meta.get("audioSrc") in ("./audio/novogodnyaya-beat.mp3", "audio/novogodnyaya-beat.mp3"), (
        f"Unexpected meta.audioSrc: {meta.get('audioSrc')!r}"
    )

    audio = data.get("audio", {})
    assert audio.get("sampleRate") == SR, f"Expected sampleRate {SR}, got {audio.get('sampleRate')}"
    assert audio.get("totalBars") == EXPECTED_TOTAL_BARS, f"Expected totalBars 164, got {audio.get('totalBars')}"
    assert abs(audio.get("bpm", 0) - EXPECTED_BPM) < 0.01, f"Unexpected BPM: {audio.get('bpm')}"
    bar_sec = audio.get("barSec", 0)
    beat_sec = audio.get("beatSec", 0)
    assert abs(bar_sec - BAR / SR) < 1e-4, f"Unexpected barSec: {bar_sec}"
    assert abs(beat_sec - BEAT / SR) < 1e-4, f"Unexpected beatSec: {beat_sec}"
    offset_sec = audio.get("firstBeatOffsetSec")
    assert isinstance(offset_sec, (int, float)) and 0.0 <= offset_sec <= 0.25, (
        f"Suspicious firstBeatOffsetSec: {offset_sec}"
    )

    segments = data.get("segments", [])
    assert len(segments) == 1 + 5 + 1 + 75, f"Expected 82 segments (intro + 5 interludes + outro_fade + 75 lyrics), got {len(segments)}"

    # Check gapless contiguous bar partition 1..164
    assert segments[0]["startBar"] == 1, f"First segment must start at bar 1, got {segments[0]['startBar']}"
    assert segments[-1]["endBar"] == EXPECTED_TOTAL_BARS, f"Last segment must end at bar 164, got {segments[-1]['endBar']}"

    valid_types = {"instrumental", "lyric"}
    valid_states = {"intro", "lyrics", "interlude", "outro_fade"}
    lyric_segments = []
    interlude_bars = []

    for idx, seg in enumerate(segments):
        assert seg.get("type") in valid_types, f"Invalid type in seg {idx}: {seg.get('type')}"
        assert seg.get("uiState") in valid_states, f"Invalid uiState in seg {idx}: {seg.get('uiState')}"
        if seg["type"] == "lyric":
            assert seg["uiState"] == "lyrics", f"Lyric segment {idx} must have uiState='lyrics'"
            lyric_segments.append(seg)
        else:
            assert seg["uiState"] in {"intro", "interlude", "outro_fade"}, (
                f"Instrumental segment {idx} has unexpected uiState: {seg['uiState']}"
            )
            if seg["uiState"] == "interlude":
                interlude_bars.append((seg["startBar"], seg["endBar"]))

        expected_start_sec = offset_sec + (seg["startBar"] - 1) * bar_sec
        expected_end_sec = offset_sec + seg["endBar"] * bar_sec
        assert abs(seg["startSec"] - expected_start_sec) < 0.002, (
            f"Segment {seg.get('id')} startSec {seg['startSec']} != {expected_start_sec:.6f}"
        )
        assert abs(seg["endSec"] - expected_end_sec) < 0.002, (
            f"Segment {seg.get('id')} endSec {seg['endSec']} != {expected_end_sec:.6f}"
        )
        if idx > 0:
            prev = segments[idx - 1]
            assert prev["endBar"] + 1 == seg["startBar"], (
                f"Bar gap/overlap between {prev.get('id')} ({prev['endBar']}) and {seg.get('id')} ({seg['startBar']})"
            )
            assert abs(prev["endSec"] - seg["startSec"]) < 0.002, (
                f"Time gap/overlap between {prev.get('id')} ({prev['endSec']}) and {seg.get('id')} ({seg['startSec']})"
            )

    assert segments[0]["uiState"] == "intro" and segments[0]["startBar"] == 1 and segments[0]["endBar"] == 4
    assert segments[-1]["uiState"] == "outro_fade" and segments[-1]["startBar"] == 161 and segments[-1]["endBar"] == 164
    expected_interludes = [(41, 44), (53, 56), (101, 104), (113, 116), (145, 148)]
    assert interlude_bars == expected_interludes, f"Interlude bars mismatch: {interlude_bars} != {expected_interludes}"

    assert len(lyric_segments) == 75, f"Expected 75 lyric segments, got {len(lyric_segments)}"
    for i, (seg, (exp_section, exp_bars, exp_text)) in enumerate(zip(lyric_segments, CANONICAL_LINES)):
        assert seg.get("section") == exp_section, (
            f"Line {i+1} section mismatch: expected {exp_section!r}, got {seg.get('section')!r}"
        )
        actual_bars = seg["endBar"] - seg["startBar"] + 1
        assert actual_bars == exp_bars, (
            f"Line {i+1} bar count mismatch: expected {exp_bars}, got {actual_bars}"
        )
        assert seg.get("text") == exp_text, (
            f"Line {i+1} verbatim mismatch:\n  expected: {exp_text!r}\n  actual:   {seg.get('text')!r}"
        )

    print("[PASS] data/timing.json: meta, 164-bar gapless grid, 6 section headers, 5 interludes, and all 75 verbatim lines verified.")
    return data


def verify_audio(timing: dict) -> None:
    assert SOURCE_MP3.exists(), f"Missing {SOURCE_MP3}"
    assert BUILT_MP3.exists(), f"Missing {BUILT_MP3}"

    with tempfile.TemporaryDirectory(prefix="verify_audio_") as tmpdir:
        tmp = Path(tmpdir)
        src_wav = tmp / "src.wav"
        beat_wav = tmp / "beat.wav"
        beat_f32 = tmp / "beat_f32.raw"

        src_s16, src_frames = decode_to_wav(SOURCE_MP3, src_wav)
        beat_s16, beat_frames = decode_to_wav(BUILT_MP3, beat_wav)
        beat_f32_data = decode_to_f32(BUILT_MP3, beat_f32)
        f32_peak = max((abs(x) for x in beat_f32_data), default=0.0)
        f32_over_1 = sum(1 for x in beat_f32_data if abs(x) > 1.0)
        f32_over_ratio = f32_over_1 / max(len(beat_f32_data), 1)

        duration_sec = beat_frames / SR
        assert 442.0 <= duration_sec <= 446.5, f"Expected duration ~444s, got {duration_sec:.3f}s"
        timing_dur = timing["audio"].get("durationSec")
        if timing_dur is not None:
            assert abs(duration_sec - timing_dur) <= 0.5, (
                f"Decoded duration {duration_sec:.3f}s differs from timing.json durationSec {timing_dur}"
            )

        # Clipping check:
        # 1) 16-bit WAV decoded samples must remain within [-1.0, 1.0]
        # 2) Float32 MDCT decode allows tiny perceptual inter-sample overshoot comparable to source 12.mp3 (<= 1.12, <0.01% samples)
        #    while strictly rejecting gain-boost/splice clipping (> 1.12).
        s16_peak = max(abs(x) for x in beat_s16) / 32768.0
        assert s16_peak <= 1.0, f"int16 clipping detected: peak={s16_peak:.6f}"
        assert f32_peak <= 1.12 and f32_over_ratio < 0.0001, (
            f"Audio clipping detected in decoded MP3: f32_peak={f32_peak:.6f}, over_1.0={f32_over_1} ({f32_over_ratio:.6%})"
        )

        src_mono = stereo_to_mono_norm(src_s16, src_frames)
        beat_mono = stereo_to_mono_norm(beat_s16, beat_frames)

        # Reference 1-second (44100 samples) Beat-1 templates for A0, A, B
        tpl_len = 44100
        a0_ref = src_mono[S0 : S0 + tpl_len]
        a_ref = src_mono[S0 + BLOCK4 : S0 + BLOCK4 + tpl_len]
        # Stretch B_raw (477,235 samples) to BLOCK4 (477,444 samples) over the first tpl_len samples
        b_start = S0 + 3 * BLOCK4
        b_raw = src_mono[b_start : b_start + B_RAW_LEN]
        b_ref = []
        scale_b = (B_RAW_LEN - 1) / (BLOCK4 - 1)
        for k in range(tpl_len):
            pos = k * scale_b
            idx = int(pos)
            frac = pos - idx
            b_ref.append(b_raw[idx] * (1.0 - frac) + b_raw[idx + 1] * frac)

        refs = {"A0": a0_ref, "A": a_ref, "B": b_ref}

        # Step 1: Calibrate encoded firstBeatOffset via waveform cross-correlation of Block 0
        lag0, corr0 = find_best_lag(beat_mono, 0, a0_ref, 0, 4410, coarse_step=8, coarse_sample_step=8)
        calibrated_offset_sec = lag0 / SR
        timing_offset_sec = timing["audio"]["firstBeatOffsetSec"]
        offset_diff_ms = (calibrated_offset_sec - timing_offset_sec) * 1000.0
        assert corr0 >= 0.90, f"Block 0 cross-correlation too low: {corr0:.4f}"
        assert abs(offset_diff_ms) <= 5.0, (
            f"timing.json firstBeatOffsetSec ({timing_offset_sec:.6f}s) differs from waveform lag "
            f"({calibrated_offset_sec:.6f}s) by {offset_diff_ms:+.2f}ms (> ±5ms)"
        )

        # Step 2: Verify long-term beat lock <= ±15ms across all 41 blocks (i = 0..40)
        timing_lag0 = round(timing_offset_sec * SR)
        max_abs_err_ms = 0.0
        min_corr = 1.0
        for i, blk_type in enumerate(BLOCK_SCHEDULE):
            expected_sample = timing_lag0 + i * BLOCK4
            lag_i, corr_i = find_best_lag(
                beat_mono,
                expected_sample,
                refs[blk_type],
                -1500,
                1500,
                coarse_step=8,
                coarse_sample_step=8,
            )
            err_ms = lag_i / SR * 1000.0
            max_abs_err_ms = max(max_abs_err_ms, abs(err_ms))
            min_corr = min(min_corr, corr_i)
            assert corr_i >= 0.90, (
                f"Block {i} ({blk_type}) correlation {corr_i:.4f} < 0.90 at lag {lag_i} ({err_ms:+.2f}ms)"
            )
            assert abs(err_ms) <= 15.0, (
                f"Block {i} ({blk_type}) beat drift {err_ms:+.2f}ms exceeds ±15ms tolerance"
            )

        # Step 3: Verify sample-to-sample splice continuity across every 4-bar boundary (i = 1..40)
        # Measure natural reference Beat-1 step jump & pre-beat step jump in source A block
        ref_beat1 = S0 + BLOCK4
        src_pre_jump = max(abs(src_mono[k] - src_mono[k - 1]) for k in range(ref_beat1 - XFADE - 32, ref_beat1 - XFADE + 32))
        src_b1_jump = max(abs(src_mono[k] - src_mono[k - 1]) for k in range(ref_beat1 - 32, ref_beat1 + 32))

        max_pre_jump = 0.0
        max_b1_jump = 0.0
        for i in range(1, len(BLOCK_SCHEDULE)):
            cursor = lag0 + i * BLOCK4
            pre_start = cursor - XFADE
            pre_jump = max(
                abs(beat_mono[k] - beat_mono[k - 1])
                for k in range(pre_start - 32, pre_start + 32)
            )
            b1_jump = max(
                abs(beat_mono[k] - beat_mono[k - 1])
                for k in range(cursor - 32, cursor + 32)
            )
            # Check for DC step jump across the crossfade start/end
            dc_pre = abs(
                sum(beat_mono[pre_start - 32 : pre_start]) / 32.0
                - sum(beat_mono[pre_start : pre_start + 32]) / 32.0
            )
            max_pre_jump = max(max_pre_jump, pre_jump)
            max_b1_jump = max(max_b1_jump, b1_jump)

            assert pre_jump <= max(src_pre_jump * 2.0, 0.12), (
                f"Splice discontinuity at Block {i} pre-xfade start (bar {1 + 4*i}): "
                f"jump={pre_jump:.4f} (src={src_pre_jump:.4f})"
            )
            assert b1_jump <= max(src_b1_jump * 1.5, 0.25), (
                f"Splice discontinuity at Block {i} Beat 1 (bar {1 + 4*i}): "
                f"jump={b1_jump:.4f} (src={src_b1_jump:.4f})"
            )
            assert dc_pre < 0.08, f"DC step jump {dc_pre:.4f} at Block {i} pre-xfade"

        # Step 4: Verify outro fades smoothly to < -50 dBFS before EOF
        cursor40 = lag0 + 40 * BLOCK4
        win_len = SR // 2  # 0.5s windows
        rms_db_list = []
        pos = cursor40 + BAR  # Start of Bar 162 (fade region)
        while pos + win_len <= beat_frames:
            sq = sum(beat_mono[k] * beat_mono[k] for k in range(pos, pos + win_len)) / win_len
            rms = math.sqrt(sq)
            db = 20.0 * math.log10(max(rms, 1e-9))
            rms_db_list.append(db)
            pos += win_len

        assert len(rms_db_list) >= 4, "Too few outro fade windows found"
        min_tail_db = min(rms_db_list[-2:])
        assert min_tail_db < -50.0, (
            f"Outro tail did not fade below -50 dBFS before EOF (final window: {rms_db_list[-1]:.2f} dBFS)"
        )
        assert rms_db_list[0] - min_tail_db > 35.0, (
            f"Outro fade range too small: start={rms_db_list[0]:.2f} dBFS, end={min_tail_db:.2f} dBFS"
        )

        print(
            f"[PASS] audio/novogodnyaya-beat.mp3: duration={duration_sec:.3f}s, "
            f"f32_peak={f32_peak:.4f}, offset={calibrated_offset_sec:.4f}s (diff={offset_diff_ms:+.2f}ms), "
            f"min_corr={min_corr:.4f}, max_beat_drift={max_abs_err_ms:.2f}ms, "
            f"max_pre_jump={max_pre_jump:.4f}, max_b1_jump={max_b1_jump:.4f}, "
            f"outro_tail={min_tail_db:.1f} dBFS"
        )


def main() -> int:
    timing = verify_timing_json()
    verify_audio(timing)
    print("ALL AUDIO AND LYRICS VERIFICATION CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
