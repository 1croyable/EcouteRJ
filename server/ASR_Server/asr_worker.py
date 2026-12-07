import json
import math
import os
import queue
import re
import threading
import time
import unicodedata
import warnings
from uuid import uuid4
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

os.environ["TRANSFORMERS_VERBOSITY"] = "error"
os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"

import numpy as np
import soundfile as sf
import torch
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline
from transformers.utils import logging as transformers_logging

transformers_logging.set_verbosity_error()
transformers_logging.disable_progress_bar()
warnings.filterwarnings("ignore", module=r"transformers\..*")

SAMPLE_RATE = 16000
MAX_WINDOW_SEC = 5.2
MIN_INFER_SEC = 0.8
WINDOW_GROW_SEC = 0.25
MAX_PENDING_SEC = 300
LEFT_CONTEXT_SEC = 0.6
RIGHT_GUARD_SEC = 0.2
PAUSE_SEC = 0.5
SILENCE_RMS = 0.0035

FRENCH_ABBREVS = {"m.", "mme.", "mmes.", "mlle.", "dr.", "prof.", "st.", "ste.", "etc.", "av.", "bd.", "cf.", "ex.", "p.", "pp.", "vol.", "no.", "n°"}
HALLUCINATION_RE = re.compile(r"(sous-titrage|amara\.org|merci d['’]avoir regard|abonnez-vous|©|radio-canada|st['’]501)", re.I)

r3 = lambda v: round(float(v), 3)


def norm_word(w):
    s = unicodedata.normalize("NFC", str(w or "")).strip().lower().replace("’", "'")
    return re.sub(r"^[^\w'àâäéèêëîïôöùûüçœæ-]+|[^\w'àâäéèêëîïôöùûüçœæ-]+$", "", s)


def is_sentence_end(word):
    raw = str(word or "").strip()
    if not raw or not re.search(r"[.!?…][\"»”)\]]*$", raw):
        return False
    low = raw.lower().rstrip("\"»”)]")
    return low not in FRENCH_ABBREVS and not re.match(r"^([a-zàâäéèêëîïôöùûüç]\.|\d+\.\d+)$", low)


def is_hallucination(text):
    t = str(text or "").strip()
    if not t or HALLUCINATION_RE.search(t) or re.match(r"^[♪♫\s.,!?…-]+$", t):
        return True
    toks = [norm_word(x) for x in t.split() if norm_word(x)]
    return len(toks) >= 6 and len(set(toks)) <= 2


class SentenceAssembler:
    def __init__(self):
        self.next_id = 1
        self.active_id = None
        self.words = []
        self.last_count = 0

    def _close(self, is_final):
        joined = re.sub(r"\s+(['’])", r"\1", " ".join(w["word"] for w in self.words))
        snap = {
            "sentenceId": self.active_id,
            "isFinal": is_final,
            "streamStart": self.words[0]["streamStart"],
            "streamEnd": self.words[-1]["streamEnd"],
            "text": joined,
            "words": list(self.words),
        }
        if is_final:
            self.active_id, self.words, self.last_count = None, [], 0
        return snap

    def push_words(self, words):
        emitted = []
        for w in words:
            txt = str(w.get("word", "")).strip()
            if not txt:
                continue
            attach = (bool(re.match(r"^[.,!?;:…»”)\]]+$", txt)) or txt.startswith(("'", "’")))
            if attach:
                if not self.words:
                    continue
                self.words[-1]["word"] += txt
                self.words[-1]["streamEnd"] = r3(max(self.words[-1]["streamEnd"], w["streamEnd"]))
            else:
                if self.active_id is None:
                    self.active_id, self.next_id, self.words, self.last_count = self.next_id, self.next_id + 1, [], 0
                self.words.append({
                    "word": txt,
                    "streamStart": r3(w["streamStart"]),
                    "streamEnd": r3(max(w["streamStart"], w["streamEnd"])),
                    "confidence": r3(w.get("confidence", 0.96)),
                })
            if is_sentence_end(self.words[-1]["word"]) or len(self.words) >= 24:
                emitted.append(self._close(True))

        if self.words and len(self.words) > self.last_count:
            emitted.append(self._close(False))
            self.last_count = len(self.words)
        return emitted

    def flush(self):
        return [self._close(True)] if self.words else []


class StreamSession:
    def __init__(self, stream_id, station="FRANCEINFO"):
        self.stream_id = stream_id
        self.station = station
        self.buf = np.zeros(0, dtype=np.float32)
        self.origin = None
        self.committed = 0.0
        self.last_norm = ""
        self.last_step_end = None
        self.received_end = None
        self.dropped_audio_sec = 0.0
        self.pending_segments = []
        self.generation = uuid4().hex
        self.revision = 0
        self.segment_cache = {}
        self.window_sec = MAX_WINDOW_SEC
        self.assembler = SentenceAssembler()
        self.lock = threading.Lock()

    def append_pcm(self, pcm, end_sec):
        if not len(pcm):
            return
        dur = len(pcm) / float(SAMPLE_RATE)
        if self.received_end is not None:
            unseen = int(round((end_sec - self.received_end) * SAMPLE_RATE))
            if unseen <= 0:
                return
            if unseen < len(pcm):
                pcm = pcm[-unseen:]
                dur = len(pcm) / float(SAMPLE_RATE)
            gap = end_sec - dur - self.received_end
            if gap > 0.002:
                self.dropped_audio_sec += gap
                self.pending_segments.extend(self.assembler.flush())
                self.buf = np.zeros(0, dtype=np.float32)
                self.origin = self.committed = end_sec - dur
                self.last_step_end = None
                self.last_norm = ""
        if self.origin is None:
            self.origin = self.committed = max(0.0, end_sec - dur)
        self.buf = np.concatenate([self.buf, pcm])
        self.received_end = end_sec
        max_len = int(MAX_PENDING_SEC * SAMPLE_RATE)
        if len(self.buf) > max_len:
            drop = len(self.buf) - max_len
            self.pending_segments.extend(self.assembler.flush())
            self.buf = self.buf[drop:]
            self.origin += drop / float(SAMPLE_RATE)
            self.committed = max(self.committed, self.origin)
            self.dropped_audio_sec += drop / float(SAMPLE_RATE)

    def _result(self, win_end, segments=None, infer_ms=0, queue_wait_ms=0, retain_from=None, **extra):
        segments = self.pending_segments + (segments or [])
        self.pending_segments = []
        for segment in segments:
            self.revision += 1
            self.segment_cache[segment["sentenceId"]] = {**segment, "revision": self.revision}
        self.segment_cache = {
            key: value for key, value in self.segment_cache.items()
            if value["streamEnd"] >= win_end - 360
        }
        trim_before = max(self.committed - LEFT_CONTEXT_SEC, retain_from if retain_from is not None else self.origin)
        trim = int(max(0.0, trim_before - self.origin) * SAMPLE_RATE)
        if trim:
            trim = min(trim, len(self.buf))
            self.buf = self.buf[trim:]
            self.origin += trim / float(SAMPLE_RATE)
            self.window_sec = MAX_WINDOW_SEC
        buffered_end = self.origin + len(self.buf) / float(SAMPLE_RATE)
        return {
            "ok": True, "segments": segments, "inferMs": infer_ms,
            "queueWaitMs": queue_wait_ms, "latencyMs": infer_ms + queue_wait_ms,
            "audioEndSec": r3(win_end), "committedSec": r3(self.committed),
            "bufferedSec": r3(max(0, buffered_end - win_end)),
            "hasPending": buffered_end - win_end > 1e-6,
            "droppedAudioSec": r3(self.dropped_audio_sec), **extra
        }

    def process_step(self, engine):
        window = self.buf[:int(self.window_sec * SAMPLE_RATE)]
        win_dur = len(window) / float(SAMPLE_RATE)
        win_end = (self.origin or 0.0) + win_dur

        if (self.last_step_end is None and win_dur < MIN_INFER_SEC) or (
            self.last_step_end is not None and win_end <= self.last_step_end + 1e-6
            and len(self.buf) <= len(window)
        ):
            return self._result(self.last_step_end if self.last_step_end is not None else (self.origin or 0), hasPending=False)

        tail = window[-min(len(window), int(PAUSE_SEC * SAMPLE_RATE)):]
        paused = float(np.dot(tail, tail)) < SILENCE_RMS ** 2 * len(tail)
        pending_start = int(max(0.0, self.committed - self.origin) * SAMPLE_RATE)
        pending = window[pending_start:]

        frame_size = int(0.02 * SAMPLE_RATE)
        first_frame = pending[:frame_size]
        has_pending_speech = bool(first_frame.size) and float(np.dot(first_frame, first_frame)) >= SILENCE_RMS ** 2 * first_frame.size
        if not has_pending_speech and pending.size > frame_size:
            remaining = pending[frame_size:]
            full_size = remaining.size // frame_size * frame_size
            frames = remaining[:full_size].reshape(-1, frame_size)
            has_pending_speech = bool(np.any(np.einsum("ij,ij->i", frames, frames) >= SILENCE_RMS ** 2 * frame_size))
            remainder = remaining[full_size:]
            if not has_pending_speech and remainder.size:
                has_pending_speech = float(np.dot(remainder, remainder)) >= SILENCE_RMS ** 2 * remainder.size
        if not has_pending_speech:
            self.last_step_end = win_end
            self.committed = max(self.committed, win_end)
            return self._result(win_end, self.assembler.flush(), skipped="silence")

        raw = engine.transcribe_array(window, max_new_tokens=96, station=self.station, stream_id=self.stream_id)
        self.last_step_end = win_end
        infer_ms = raw["inferMs"]
        queue_wait_ms = raw.get("queueWaitMs", 0)
        if is_hallucination(raw.get("text", "")):
            self.committed = max(self.committed, win_end - RIGHT_GUARD_SEC)
            return self._result(win_end, infer_ms=infer_ms, queue_wait_ms=queue_wait_ms)

        cutoff = win_end - RIGHT_GUARD_SEC
        confirmed = []
        deferred_start = None
        for w in raw.get("words", []):
            st, ed = self.origin + float(w["start"]), self.origin + float(w["end"])
            if ed <= self.committed + 0.04:
                continue
            if st < self.committed - 0.12 and norm_word(w["word"]) == self.last_norm:
                continue
            if ed > cutoff:
                deferred_start = st
                break
            st = max(st, self.committed)
            confirmed.append({"word": w["word"], "streamStart": st, "streamEnd": max(st + 0.04, ed), "confidence": 0.96})
            self.last_norm = norm_word(w["word"])

        segments = []
        retain_from = None
        if confirmed:
            self.window_sec = MAX_WINDOW_SEC
            self.committed = confirmed[-1]["streamEnd"]
            segments = self.assembler.push_words(confirmed)
            if paused:
                segments.extend(self.assembler.flush())
        elif win_dur >= self.window_sec - 1e-6:
            if deferred_start is not None and deferred_start > self.origin + LEFT_CONTEXT_SEC:
                retain_from = deferred_start - LEFT_CONTEXT_SEC
            elif deferred_start is not None and self.window_sec < 30:
                self.window_sec = min(30, self.window_sec + WINDOW_GROW_SEC)
            else:
                self.committed = max(self.committed, cutoff)

        return self._result(win_end, segments, infer_ms, queue_wait_ms, retain_from=retain_from, windowSec=r3(win_dur))


class WhisperCudaEngine:
    def __init__(self, model_id, model_dir=""):
        self.model_id = model_id
        self.model_dir = model_dir
        self.adapter_dir = None
        self.device = "cuda:0"
        self.device_name = ""
        self.pipe = None
        self.ready = False
        self.load_error = None
        self.gpu_lock = threading.Lock()
        self.fifo_queue = queue.Queue()
        self.sessions = {}
        self.infer_times = []
        self.queue_wait_times = []
        threading.Thread(target=self._gpu_worker_loop, daemon=True).start()

    def _gpu_worker_loop(self):
        while True:
            job = self.fifo_queue.get()
            try:
                queue_wait_ms = int((time.perf_counter() - job["enqueuedAt"]) * 1000)
                if job["stream_id"] and job["stream_id"] not in self.sessions:
                    job["result"] = {"text": "", "words": [], "inferMs": 0}
                else:
                    job["result"] = self._infer_on_gpu(job["audio"], job["max_new_tokens"])
                job["result"]["queueWaitMs"] = queue_wait_ms
                self.queue_wait_times = (self.queue_wait_times + [queue_wait_ms])[-50:]
            except Exception as exc:
                job["error"] = exc
            finally:
                job["done"].set()
                self.fifo_queue.task_done()

    def load(self):
        if not torch.cuda.is_available():
            raise RuntimeError("CUDA GPU not available")
        t0 = time.perf_counter()
        self.device_name = torch.cuda.get_device_name(0)
        is_lora = bool(self.model_dir and os.path.isfile(os.path.join(self.model_dir, "adapter_config.json")))
        source = self.model_id if is_lora else (self.model_dir if (self.model_dir and os.path.isdir(self.model_dir)) else self.model_id)
        print(f"[ASR_Worker] Loading {source} on {self.device_name} (FP16)...", flush=True)

        dtype = torch.float16
        load_kwargs = dict(low_cpu_mem_usage=True, attn_implementation="eager")
        try:
            model = AutoModelForSpeechSeq2Seq.from_pretrained(source, dtype=dtype, **load_kwargs)
        except TypeError:
            model = AutoModelForSpeechSeq2Seq.from_pretrained(source, torch_dtype=dtype, **load_kwargs)
        if is_lora:
            from peft import PeftModel
            print(f"[ASR_Worker] Merging LoRA adapter from {self.model_dir}...", flush=True)
            model = PeftModel.from_pretrained(model, self.model_dir).merge_and_unload()
            self.adapter_dir = self.model_dir
        model.to(self.device).eval()
        proc = AutoProcessor.from_pretrained(source)

        pipe_kwargs = dict(model=model, tokenizer=proc.tokenizer, feature_extractor=proc.feature_extractor, device=self.device)
        try:
            self.pipe = pipeline("automatic-speech-recognition", dtype=dtype, **pipe_kwargs)
        except TypeError:
            self.pipe = pipeline("automatic-speech-recognition", torch_dtype=dtype, **pipe_kwargs)

        self._infer_on_gpu(np.zeros(SAMPLE_RATE, dtype=np.float32), max_new_tokens=16)
        self.ready = True
        print(f"[ASR_Worker] Ready in {time.perf_counter() - t0:.2f}s on {self.device_name} (FIFO shared model)", flush=True)

    def _infer_on_gpu(self, audio_f32, max_new_tokens=220):
        arr = np.ascontiguousarray(audio_f32, dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=1)
        dur = len(arr) / float(SAMPLE_RATE)

        with self.gpu_lock:
            t0 = time.perf_counter()
            gen_kwargs = {"language": "french", "task": "transcribe", "num_beams": 1, "max_new_tokens": int(max_new_tokens), "no_repeat_ngram_size": 4}
            with torch.inference_mode():
                try:
                    out = self.pipe({"array": arr, "sampling_rate": SAMPLE_RATE}, return_timestamps="word", generate_kwargs=gen_kwargs)
                except Exception:
                    out = self.pipe({"array": arr, "sampling_rate": SAMPLE_RATE}, return_timestamps=True, generate_kwargs=gen_kwargs)
            if torch.cuda.is_available():
                torch.cuda.synchronize()
            infer_ms = int((time.perf_counter() - t0) * 1000)

        self.infer_times = (self.infer_times + [infer_ms])[-50:]
        words, prev_end = [], 0.0
        for ch in out.get("chunks") or []:
            txt = str(ch.get("text") or "").strip()
            if not txt:
                continue
            ts = ch.get("timestamp") or (prev_end, min(dur, prev_end + 0.2))
            st = max(0.0, min(dur, float(ts[0]) if ts[0] is not None else prev_end))
            ed = max(st + 0.04, min(dur, float(ts[1]) if (len(ts) > 1 and ts[1] is not None) else st + 0.2))
            prev_end = ed
            parts = txt.split()
            step = (ed - st) / len(parts)
            for i, p in enumerate(parts):
                words.append({"word": p, "start": r3(st + i * step), "end": r3(max(st + i * step + 0.04, st + (i + 1) * step)), "confidence": 0.96})

        text = str(out.get("text") or "").strip() or " ".join(w["word"] for w in words)
        if text and not words:
            parts = text.split()
            span = max(0.04, dur - RIGHT_GUARD_SEC) / len(parts)
            words = [
                {"word": part, "start": r3(i * span), "end": r3((i + 1) * span), "confidence": 0.6}
                for i, part in enumerate(parts)
            ]
        return {"text": text, "words": words, "inferMs": infer_ms, "audioSec": r3(dur), "backend": "cuda", "device": self.device, "deviceName": self.device_name, "model": self.model_id}

    def transcribe_array(self, audio_f32, max_new_tokens=220, station="", stream_id=""):
        job = {"audio": audio_f32, "max_new_tokens": max_new_tokens, "station": station, "stream_id": stream_id, "done": threading.Event(), "result": None, "error": None, "enqueuedAt": time.perf_counter()}
        self.fifo_queue.put(job)
        job["done"].wait()
        if job["error"] is not None:
            raise job["error"]
        return job["result"]

    def transcribe_file(self, path):
        data, sr = sf.read(path, dtype="float32")
        if data.ndim > 1:
            data = data.mean(axis=1)
        if sr != SAMPLE_RATE:
            from scipy.signal import resample_poly
            g = math.gcd(sr, SAMPLE_RATE)
            data = resample_poly(data, SAMPLE_RATE // g, sr // g).astype(np.float32)
        return self.transcribe_array(data)


def make_handler(engine):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        disable_nagle_algorithm = True
        def log_message(self, *_args):
            pass

        def _json(self, code, data):
            raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            try:
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            if urlparse(self.path).path != "/health":
                return self._json(404, {"error": "not found"})
            avg = int(sum(engine.infer_times) / len(engine.infer_times)) if engine.infer_times else 0
            self._json(200, {
                "ready": engine.ready,
                "status": "ready" if engine.ready else ("error" if engine.load_error else "loading"),
                "error": engine.load_error,
                "model": engine.model_id,
                "adapter": engine.adapter_dir,
                "backend": "cuda",
                "device": engine.device,
                "deviceName": engine.device_name,
                "activeStreams": len(engine.sessions),
                "activeStations": sorted({s.station for s in engine.sessions.values()}),
                "queueMode": "fifo",
                "queueDepth": engine.fifo_queue.qsize(),
                "avgInferMs": avg,
                "avgQueueWaitMs": int(sum(engine.queue_wait_times) / len(engine.queue_wait_times)) if engine.queue_wait_times else 0,
            })

        def do_POST(self):
            try:
                self._post()
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                self._json(500, {"ok": False, "error": str(exc)})

        def _post(self):
            u = urlparse(self.path)
            qs = parse_qs(u.query)
            body = self.rfile.read(int(self.headers.get("Content-Length", "0") or 0))
            if not engine.ready:
                return self._json(503, {"error": "model loading", "status": "loading"})

            if u.path == "/stream/start":
                info = json.loads(body.decode("utf-8") or "{}")
                sid = str(info.get("streamId") or "")
                if not sid:
                    return self._json(400, {"error": "missing streamId"})
                engine.sessions[sid] = StreamSession(sid, str(info.get("station") or "FRANCEINFO"))
                return self._json(200, {"ok": True, "streamId": sid})

            if u.path == "/stream/push":
                sid = (qs.get("streamId") or [""])[0]
                if not sid:
                    return self._json(400, {"error": "missing streamId"})
                sess = engine.sessions.get(sid)
                if not sess:
                    sess = engine.sessions[sid] = StreamSession(sid, (qs.get("station") or ["FRANCEINFO"])[0])
                pcm = np.frombuffer(body, dtype=np.float32)
                with sess.lock:
                    sess.append_pcm(pcm, float((qs.get("endSec") or ["0"])[0]))
                    res = sess.process_step(engine)
                    generation = (qs.get("generation") or [""])[0]
                    after = int((qs.get("afterRevision") or ["0"])[0]) if generation == sess.generation else 0
                    res["segments"] = [] if after == sess.revision else [seg for seg in sess.segment_cache.values() if seg["revision"] > after]
                    res["revision"] = sess.revision
                    res["generation"] = sess.generation
                return self._json(200, res)

            if u.path == "/stream/stop":
                sid = str(json.loads(body.decode("utf-8") or "{}").get("streamId") or "")
                sess = engine.sessions.pop(sid, None)
                return self._json(200, {"ok": True, "removed": bool(sess), "flushed": sess.assembler.flush() if sess else []})

            if u.path == "/transcribe":
                if "application/json" in (self.headers.get("Content-Type") or "").lower():
                    apath = json.loads(body.decode("utf-8") or "{}").get("audioPath")
                    if not apath or not os.path.exists(apath):
                        return self._json(400, {"error": "audioPath not found"})
                    return self._json(200, engine.transcribe_file(apath))
                return self._json(200, engine.transcribe_array(np.frombuffer(body, dtype=np.float32)))

            self._json(404, {"error": "not found"})

    return Handler


def main():
    host = os.environ.get("ASR_HOST", "127.0.0.1")
    port = int(os.environ.get("ASR_PORT", "3099"))
    engine = WhisperCudaEngine(
        model_id=os.environ.get("ASR_MODEL_ID", "bofenghuang/whisper-large-v3-french"),
        model_dir=os.environ.get("ASR_MODEL_DIR", ""),
    )

    def bg_load():
        try:
            engine.load()
        except Exception as e:
            engine.load_error = str(e)
            print(f"[ASR_Worker] FATAL load error: {e}", flush=True)

    threading.Thread(target=bg_load, daemon=True).start()
    print(f"[ASR_Worker] Listening on http://{host}:{port} (cuda)", flush=True)
    ThreadingHTTPServer((host, port), make_handler(engine)).serve_forever()


if __name__ == "__main__":
    main()
