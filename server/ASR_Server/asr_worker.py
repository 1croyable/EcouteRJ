import json
import math
import os
import re
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import numpy as np
import soundfile as sf

SAMPLE_RATE = 16000
MIN_INFER_SEC = 1.4
SILENCE_RMS_THRESHOLD = 0.0035

FRENCH_ABBREVS = {
    "m.", "mme.", "mmes.", "mlle.", "dr.", "prof.", "st.", "ste.",
    "etc.", "av.", "bd.", "cf.", "ex.", "p.", "pp.", "vol.", "no.", "n°"
}

HALLUCINATION_RE = re.compile(
    r"(sous-titrage|amara\.org|merci d['’]avoir regard|abonnez-vous|©|radio-canada|st['’]501)",
    re.IGNORECASE,
)


def round3(val):
    return round(float(val), 3)


def norm_word(w):
    s = unicodedata.normalize("NFC", str(w or "")).strip().lower()
    s = s.replace("’", "'")
    s = re.sub(r"^[^\w'àâäéèêëîïôöùûüçœæ-]+|[^\w'àâäéèêëîïôöùûüçœæ-]+$", "", s)
    return s


def is_sentence_end(word):
    raw = str(word or "").strip()
    if not raw or not re.search(r"[.!?…][\"»”)\]]*$", raw):
        return False
    lower = raw.lower().rstrip("\"»”)]")
    if lower in FRENCH_ABBREVS:
        return False
    if re.match(r"^[a-zàâäéèêëîïôöùûüç]\.$", lower):
        return False
    if re.match(r"^\d+\.\d+$", lower):
        return False
    return True


def is_hallucination(text):
    t = str(text or "").strip()
    if not t:
        return True
    if HALLUCINATION_RE.search(t):
        return True
    toks = [norm_word(x) for x in t.split() if norm_word(x)]
    if len(toks) >= 6 and len(set(toks)) <= 2:
        return True
    return False


def read_audio_16k(file_path):
    data, sr = sf.read(file_path, dtype="float32")
    if data.ndim > 1:
        data = data.mean(axis=1)
    if sr != SAMPLE_RATE:
        from scipy.signal import resample_poly
        g = math.gcd(sr, SAMPLE_RATE)
        data = resample_poly(data, SAMPLE_RATE // g, sr // g).astype(np.float32)
    return np.ascontiguousarray(data, dtype=np.float32)


class SentenceAssembler:
    def __init__(self):
        self.next_sentence_id = 1
        self.active_id = None
        self.active_words = []
        self.last_emitted_count = 0

    def push_words(self, words):
        emitted = []
        for w in words:
            text_w = str(w.get("word", "")).strip()
            if not text_w:
                continue

            is_pure_punct = bool(re.match(r"^[.,!?;:…»”)\]]+$", text_w))
            if is_pure_punct:
                if not self.active_words:
                    continue
                prev = self.active_words[-1]
                prev["word"] = prev["word"] + text_w
                prev["streamEnd"] = round3(max(prev["streamEnd"], w["streamEnd"]))
                if is_sentence_end(prev["word"]):
                    emitted.append(self._snapshot(is_final=True))
                    self.active_id = None
                    self.active_words = []
                    self.last_emitted_count = 0
                continue

            if text_w.startswith(("'", "’")) and self.active_words:
                prev = self.active_words[-1]
                prev["word"] = prev["word"] + text_w
                prev["streamEnd"] = round3(max(prev["streamEnd"], w["streamEnd"]))
                if is_sentence_end(prev["word"]) or len(self.active_words) >= 24:
                    emitted.append(self._snapshot(is_final=True))
                    self.active_id = None
                    self.active_words = []
                    self.last_emitted_count = 0
                continue

            if self.active_id is None:
                self.active_id = self.next_sentence_id
                self.next_sentence_id += 1
                self.active_words = []
                self.last_emitted_count = 0

            self.active_words.append({
                "word": text_w,
                "streamStart": round3(w["streamStart"]),
                "streamEnd": round3(max(w["streamStart"], w["streamEnd"])),
                "confidence": round3(w.get("confidence", 0.95)),
            })

            if is_sentence_end(text_w) or len(self.active_words) >= 24:
                emitted.append(self._snapshot(is_final=True))
                self.active_id = None
                self.active_words = []
                self.last_emitted_count = 0

        if self.active_words and len(self.active_words) > self.last_emitted_count:
            span = self.active_words[-1]["streamEnd"] - self.active_words[0]["streamStart"]
            if len(self.active_words) >= 4 or span >= 1.2:
                emitted.append(self._snapshot(is_final=False))
                self.last_emitted_count = len(self.active_words)

        return emitted

    def flush(self):
        if not self.active_words:
            return []
        snap = self._snapshot(is_final=True)
        self.active_id = None
        self.active_words = []
        self.last_emitted_count = 0
        return [snap]

    def _snapshot(self, is_final):
        joined = " ".join(w["word"] for w in self.active_words)
        joined = re.sub(r"\s+(['’])", r"\1", joined)
        return {
            "sentenceId": self.active_id,
            "isFinal": is_final,
            "streamStart": self.active_words[0]["streamStart"],
            "streamEnd": self.active_words[-1]["streamEnd"],
            "text": joined,
            "words": list(self.active_words),
        }


class StreamSession:
    def __init__(self, stream_id, station="FRANCEINFO", max_window_sec=4.5, left_context_sec=0.6, right_guard_sec=0.35):
        self.stream_id = stream_id
        self.station = station
        self.max_window_sec = max_window_sec
        self.left_context_sec = left_context_sec
        self.right_guard_sec = right_guard_sec
        self.audio_buf = np.zeros(0, dtype=np.float32)
        self.buf_origin_sec = None
        self.committed_until_sec = 0.0
        self.prompt_tail = ""
        self.assembler = SentenceAssembler()
        self.created_at = time.time()

    def append_pcm(self, pcm_f32, chunk_end_sec):
        dur = len(pcm_f32) / float(SAMPLE_RATE)
        if self.buf_origin_sec is None:
            self.buf_origin_sec = max(0.0, chunk_end_sec - dur)
            self.committed_until_sec = self.buf_origin_sec
        self.audio_buf = np.concatenate([self.audio_buf, pcm_f32])

        max_samples = int(self.max_window_sec * SAMPLE_RATE)
        if len(self.audio_buf) > max_samples:
            drop = len(self.audio_buf) - max_samples
            self.audio_buf = self.audio_buf[drop:]
            self.buf_origin_sec += drop / float(SAMPLE_RATE)
            if self.committed_until_sec < self.buf_origin_sec:
                self.committed_until_sec = self.buf_origin_sec

    def process_step(self, engine):
        win_dur = len(self.audio_buf) / float(SAMPLE_RATE)
        if win_dur < MIN_INFER_SEC:
            return {"ok": True, "segments": [], "inferMs": 0, "latencyMs": 0}

        uncommitted_dur = (self.buf_origin_sec + win_dur) - self.committed_until_sec
        if uncommitted_dur < 1.1:
            return {"ok": True, "segments": [], "inferMs": 0, "latencyMs": 0}

        tail_samples = min(len(self.audio_buf), int(1.5 * SAMPLE_RATE))
        rms = float(np.sqrt(np.mean(np.square(self.audio_buf[-tail_samples:]))))
        if rms < SILENCE_RMS_THRESHOLD:
            self.committed_until_sec = max(self.committed_until_sec, self.buf_origin_sec + win_dur - self.right_guard_sec)
            return {"ok": True, "segments": [], "inferMs": 0, "latencyMs": 0, "skipped": "silence"}

        win_origin = self.buf_origin_sec
        win_end = win_origin + win_dur

        t0 = time.perf_counter()
        raw = engine.transcribe_array(self.audio_buf, max_new_tokens=96)
        infer_ms = int((time.perf_counter() - t0) * 1000)

        if is_hallucination(raw.get("text", "")):
            self.committed_until_sec = max(self.committed_until_sec, win_end - self.right_guard_sec)
            return {"ok": True, "segments": [], "inferMs": infer_ms, "latencyMs": infer_ms}

        commit_cutoff = win_end - self.right_guard_sec
        confirmed = []
        last_norm = norm_word(self.prompt_tail.split()[-1]) if self.prompt_tail else ""

        for w in raw.get("words", []):
            abs_start = win_origin + float(w["start"])
            abs_end = win_origin + float(w["end"])
            if abs_end <= self.committed_until_sec + 0.04:
                continue
            if abs_start < self.committed_until_sec - 0.12 and norm_word(w["word"]) == last_norm:
                continue
            if abs_end > commit_cutoff and abs_start > self.committed_until_sec + 0.2:
                break
            if abs_start < self.committed_until_sec:
                abs_start = self.committed_until_sec
            confirmed.append({
                "word": w["word"],
                "streamStart": abs_start,
                "streamEnd": max(abs_start + 0.04, abs_end),
                "confidence": w.get("confidence", 0.95),
            })
            last_norm = norm_word(w["word"])

        segments = []
        if confirmed:
            self.committed_until_sec = confirmed[-1]["streamEnd"]
            added_text = " ".join(w["word"] for w in confirmed)
            self.prompt_tail = (self.prompt_tail + " " + added_text).strip()[-180:]
            segments = self.assembler.push_words(confirmed)

            trim_to = max(self.buf_origin_sec, self.committed_until_sec - self.left_context_sec)
            trim_samples = int((trim_to - self.buf_origin_sec) * SAMPLE_RATE)
            if 0 < trim_samples < len(self.audio_buf):
                self.audio_buf = self.audio_buf[trim_samples:]
                self.buf_origin_sec += trim_samples / float(SAMPLE_RATE)

        return {
            "ok": True,
            "segments": segments,
            "inferMs": infer_ms,
            "latencyMs": infer_ms,
            "windowSec": round3(win_dur),
        }


class BaseWhisperEngine:
    def __init__(self, model_dir, model_id, device="auto"):
        self.model_dir = model_dir
        self.model_id = model_id
        self.requested_device = device
        self.backend = "unknown"
        self.device = device
        self.device_name = ""
        self.ready = False
        self.load_error = None
        self.lock = threading.Lock()
        self.sessions = {}
        self.infer_times = []
        self.window_cfg = {"max_window_sec": 4.5, "left_context_sec": 0.6, "right_guard_sec": 0.35}

    def create_session(self, stream_id, station="FRANCEINFO"):
        sess = StreamSession(stream_id, station, **self.window_cfg)
        self.sessions[stream_id] = sess
        return sess

    def record_infer_ms(self, infer_ms):
        self.infer_times.append(infer_ms)
        if len(self.infer_times) > 50:
            self.infer_times.pop(0)

    def transcribe_file(self, file_path):
        data = read_audio_16k(file_path)
        return self.transcribe_array(data, max_new_tokens=220)


class WhisperCudaEngine(BaseWhisperEngine):
    def __init__(self, model_dir, model_id, device="cuda:0"):
        super().__init__(model_dir, model_id, device=device)
        self.backend = "pytorch-cuda"
        self.pipe = None
        self.window_cfg = {"max_window_sec": 4.5, "left_context_sec": 0.6, "right_guard_sec": 0.35}

    def _resolve_model_source(self):
        if self.model_dir and os.path.isdir(self.model_dir):
            has_hf_weights = (
                os.path.exists(os.path.join(self.model_dir, "model.safetensors"))
                or os.path.exists(os.path.join(self.model_dir, "model.safetensors.index.json"))
                or os.path.exists(os.path.join(self.model_dir, "pytorch_model.bin"))
            )
            if has_hf_weights:
                return self.model_dir
        return self.model_id

    def load(self):
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline

        t0 = time.perf_counter()
        use_cuda = torch.cuda.is_available() and not str(self.requested_device).lower().startswith("cpu")
        self.device = "cuda:0" if use_cuda else "cpu"
        self.backend = "pytorch-cuda" if use_cuda else "pytorch-cpu"
        self.device_name = torch.cuda.get_device_name(0) if use_cuda else "CPU"
        torch_dtype = torch.float16 if use_cuda else torch.float32
        source = self._resolve_model_source()

        print(f"[ASR_Worker] Loading {source} via {self.backend} ({self.device_name}, dtype={torch_dtype})...", flush=True)
        try:
            model = AutoModelForSpeechSeq2Seq.from_pretrained(
                source,
                dtype=torch_dtype,
                low_cpu_mem_usage=True,
            )
        except TypeError:
            model = AutoModelForSpeechSeq2Seq.from_pretrained(
                source,
                torch_dtype=torch_dtype,
                low_cpu_mem_usage=True,
            )
        model.to(self.device)
        model.eval()
        processor = AutoProcessor.from_pretrained(source)

        try:
            self.pipe = pipeline(
                "automatic-speech-recognition",
                model=model,
                tokenizer=processor.tokenizer,
                feature_extractor=processor.feature_extractor,
                dtype=torch_dtype,
                device=self.device,
            )
        except TypeError:
            self.pipe = pipeline(
                "automatic-speech-recognition",
                model=model,
                tokenizer=processor.tokenizer,
                feature_extractor=processor.feature_extractor,
                torch_dtype=torch_dtype,
                device=self.device,
            )

        dummy = np.zeros(SAMPLE_RATE, dtype=np.float32)
        self.transcribe_array(dummy, max_new_tokens=16)
        self.ready = True
        elapsed = round(time.perf_counter() - t0, 2)
        print(f"[ASR_Worker] Ready in {elapsed}s on {self.backend} ({self.device_name})", flush=True)

    def transcribe_array(self, audio_f32, max_new_tokens=220):
        import torch

        arr = np.ascontiguousarray(audio_f32, dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=1)
        dur = len(arr) / float(SAMPLE_RATE)

        with self.lock:
            t0 = time.perf_counter()
            with torch.inference_mode():
                out = self.pipe(
                    {"array": arr, "sampling_rate": SAMPLE_RATE},
                    return_timestamps="word",
                    generate_kwargs={
                        "language": "french",
                        "task": "transcribe",
                        "num_beams": 1,
                        "max_new_tokens": int(max_new_tokens),
                        "no_repeat_ngram_size": 4,
                    },
                )
            if self.device.startswith("cuda"):
                torch.cuda.synchronize()
            infer_ms = int((time.perf_counter() - t0) * 1000)

        self.record_infer_ms(infer_ms)

        full_text = str(out.get("text") or "").strip()
        words = []
        chunks = out.get("chunks") or []
        prev_end = 0.0
        for ch in chunks:
            txt = str(ch.get("text") or "").strip()
            if not txt:
                continue
            ts = ch.get("timestamp") or (prev_end, min(dur, prev_end + 0.2))
            st = float(ts[0]) if ts[0] is not None else prev_end
            ed = float(ts[1]) if (len(ts) > 1 and ts[1] is not None) else min(dur, st + 0.2)
            st = max(0.0, min(dur, st))
            ed = max(st + 0.04, min(dur, ed))
            prev_end = ed
            words.append({"word": txt, "start": round3(st), "end": round3(ed), "confidence": 0.96})

        if not full_text and words:
            full_text = " ".join(w["word"] for w in words)

        return {
            "text": full_text,
            "words": words,
            "inferMs": infer_ms,
            "audioSec": round3(dur),
            "backend": self.backend,
            "device": self.device,
            "deviceName": self.device_name,
            "model": self.model_id,
        }


class WhisperOpenVinoEngine(BaseWhisperEngine):
    def __init__(self, model_dir, model_id, device="GPU"):
        super().__init__(model_dir, model_id, device=device)
        self.backend = "openvino"
        self.pipe = None
        self.window_cfg = {"max_window_sec": 3.0, "left_context_sec": 0.35, "right_guard_sec": 0.25}

    def load(self):
        import openvino as ov
        import openvino_genai as og

        t0 = time.perf_counter()
        core = ov.Core()
        avail = core.available_devices
        if self.requested_device not in avail:
            self.device = "GPU" if "GPU" in avail else "CPU"
        else:
            self.device = self.requested_device
        try:
            self.device_name = core.get_property(self.device, "FULL_DEVICE_NAME")
        except Exception:
            self.device_name = self.device

        cache_dir = os.path.join(os.path.dirname(self.model_dir), "ov_cache")
        os.makedirs(cache_dir, exist_ok=True)
        print(f"[ASR_Worker] Loading {self.model_id} via OpenVINO from {self.model_dir} on {self.device} ({self.device_name})...", flush=True)

        self.pipe = og.WhisperPipeline(
            self.model_dir,
            self.device,
            word_timestamps=True,
            CACHE_DIR=cache_dir,
            PERFORMANCE_HINT="LATENCY",
        )

        dummy = np.zeros(SAMPLE_RATE, dtype=np.float32)
        self.transcribe_array(dummy, max_new_tokens=16)
        self.ready = True
        elapsed = round(time.perf_counter() - t0, 2)
        print(f"[ASR_Worker] Ready in {elapsed}s on openvino ({self.device_name})", flush=True)

    def _build_gen_config(self, max_new_tokens=220):
        cfg = self.pipe.get_generation_config()
        cfg.language = "<|fr|>"
        cfg.task = "transcribe"
        cfg.return_timestamps = True
        cfg.word_timestamps = True
        cfg.num_beams = 1
        cfg.max_new_tokens = int(max_new_tokens)
        cfg.no_repeat_ngram_size = 4
        return cfg

    def transcribe_array(self, audio_f32, max_new_tokens=220):
        arr = np.ascontiguousarray(audio_f32, dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=1)
        dur = len(arr) / float(SAMPLE_RATE)

        with self.lock:
            t0 = time.perf_counter()
            cfg = self._build_gen_config(max_new_tokens=max_new_tokens)
            res = self.pipe.generate(arr, cfg)
            infer_ms = int((time.perf_counter() - t0) * 1000)

        self.record_infer_ms(infer_ms)

        full_text = " ".join(res.texts).strip() if getattr(res, "texts", None) else ""
        words = []

        raw_words = getattr(res, "words", None) or []
        if raw_words:
            for w in raw_words:
                txt = str(getattr(w, "word", "")).strip()
                if not txt:
                    continue
                st = max(0.0, min(dur, float(getattr(w, "start_ts", 0.0))))
                ed = max(st + 0.04, min(dur, float(getattr(w, "end_ts", st + 0.1))))
                words.append({"word": txt, "start": round3(st), "end": round3(ed), "confidence": 0.95})
        else:
            raw_chunks = getattr(res, "chunks", None) or []
            for ch in raw_chunks:
                txt = str(getattr(ch, "text", "")).strip()
                if not txt:
                    continue
                c_start = max(0.0, float(getattr(ch, "start_ts", 0.0)))
                c_end = max(c_start + 0.1, min(dur, float(getattr(ch, "end_ts", dur))))
                parts = [p for p in txt.split() if p]
                if not parts:
                    continue
                step = (c_end - c_start) / len(parts)
                for idx, p in enumerate(parts):
                    ws = c_start + idx * step
                    we = c_start + (idx + 1) * step
                    words.append({"word": p, "start": round3(ws), "end": round3(we), "confidence": 0.92})

        if not full_text and words:
            full_text = " ".join(w["word"] for w in words)

        return {
            "text": full_text,
            "words": words,
            "inferMs": infer_ms,
            "audioSec": round3(dur),
            "backend": self.backend,
            "device": self.device,
            "deviceName": self.device_name,
            "model": self.model_id,
        }


def create_engine(backend, model_dir, model_id, device):
    mode = (backend or "auto").strip().lower()
    if mode in ("cuda", "pytorch", "torch"):
        return WhisperCudaEngine(model_dir, model_id, device=device)
    if mode == "openvino":
        return WhisperOpenVinoEngine(model_dir, model_id, device=device)

    try:
        import torch
        if torch.cuda.is_available():
            return WhisperCudaEngine(model_dir, model_id, device="cuda:0")
    except Exception:
        pass

    has_ov_model = bool(model_dir and os.path.exists(os.path.join(model_dir, "openvino_encoder_model.xml")))
    if has_ov_model:
        try:
            import openvino_genai  # noqa: F401
            return WhisperOpenVinoEngine(model_dir, model_id, device=device)
        except Exception:
            pass

    return WhisperCudaEngine(model_dir, model_id, device="cpu")


def make_handler(engine):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _send_json(self, code, payload):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/health":
                avg_ms = int(sum(engine.infer_times) / len(engine.infer_times)) if engine.infer_times else 0
                return self._send_json(200, {
                    "ready": engine.ready,
                    "status": "ready" if engine.ready else ("error" if engine.load_error else "loading"),
                    "error": engine.load_error,
                    "model": engine.model_id,
                    "backend": engine.backend,
                    "device": engine.device,
                    "deviceName": engine.device_name,
                    "activeStreams": len(engine.sessions),
                    "avgInferMs": avg_ms,
                })
            return self._send_json(404, {"error": "not found"})

        def do_POST(self):
            u = urlparse(self.path)
            qs = parse_qs(u.query)
            length = int(self.headers.get("Content-Length", "0") or 0)
            body = self.rfile.read(length) if length > 0 else b""

            if not engine.ready:
                return self._send_json(503, {"error": "model loading", "status": "loading"})

            if u.path == "/stream/start":
                info = json.loads(body.decode("utf-8") or "{}")
                sid = str(info.get("streamId") or "")
                station = str(info.get("station") or "FRANCEINFO")
                if not sid:
                    return self._send_json(400, {"error": "missing streamId"})
                engine.create_session(sid, station)
                return self._send_json(200, {"ok": True, "streamId": sid})

            if u.path == "/stream/push":
                sid = (qs.get("streamId") or [""])[0]
                end_sec = float((qs.get("endSec") or ["0"])[0])
                sess = engine.sessions.get(sid)
                if not sess:
                    return self._send_json(404, {"error": "unknown streamId"})
                pcm = np.frombuffer(body, dtype=np.float32)
                if pcm.size == 0:
                    return self._send_json(200, {"ok": True, "segments": [], "inferMs": 0, "latencyMs": 0})
                sess.append_pcm(pcm, end_sec)
                out = sess.process_step(engine)
                return self._send_json(200, out)

            if u.path == "/stream/stop":
                info = json.loads(body.decode("utf-8") or "{}")
                sid = str(info.get("streamId") or "")
                sess = engine.sessions.pop(sid, None)
                flushed = sess.assembler.flush() if sess else []
                return self._send_json(200, {"ok": True, "removed": bool(sess), "flushed": flushed})

            if u.path == "/transcribe":
                ctype = (self.headers.get("Content-Type") or "").lower()
                if "application/json" in ctype:
                    info = json.loads(body.decode("utf-8") or "{}")
                    apath = info.get("audioPath")
                    if not apath or not os.path.exists(apath):
                        return self._send_json(400, {"error": "audioPath not found"})
                    return self._send_json(200, engine.transcribe_file(apath))
                pcm = np.frombuffer(body, dtype=np.float32)
                return self._send_json(200, engine.transcribe_array(pcm, max_new_tokens=220))

            return self._send_json(404, {"error": "not found"})

    return Handler


def main():
    host = os.environ.get("ASR_HOST", "127.0.0.1")
    port = int(os.environ.get("ASR_PORT", "3099"))
    backend = os.environ.get("ASR_BACKEND", "auto")
    model_id = os.environ.get("ASR_MODEL_ID", "bofenghuang/whisper-large-v3-french")
    model_dir = os.environ.get(
        "ASR_MODEL_DIR",
        os.path.join(os.path.dirname(__file__), "models", "whisper-large-v3-french-ov-int8"),
    )
    device = os.environ.get("ASR_DEVICE", "auto")

    engine = create_engine(backend, model_dir, model_id, device)

    def bg_load():
        try:
            engine.load()
        except Exception as e:
            engine.load_error = str(e)
            print(f"[ASR_Worker] FATAL load error: {e}", flush=True)

    threading.Thread(target=bg_load, daemon=True).start()

    server = ThreadingHTTPServer((host, port), make_handler(engine))
    print(f"[ASR_Worker] Listening on http://{host}:{port} (backend={engine.backend})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
