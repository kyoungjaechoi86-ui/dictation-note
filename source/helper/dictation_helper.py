# -*- coding: utf-8 -*-
"""받아쓰기 노트 - 윈도우용 Whisper 도우미
웹앱이 보낸 영상·음성 파일을 이 PC에서 무료로 분석해 문장(시작·끝 시간 포함)을 만들고,
아이패드 동기화용으로 파일을 작게 줄여 돌려줍니다. 파일은 이 PC 밖으로 나가지 않습니다.
"""
import json, os, re, subprocess, sys, tempfile, threading, time, traceback, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("DICT_PORT", "8765"))
MODEL = os.environ.get("DICT_MODEL", "small.en")   # 더 정확: medium.en (느림), 더 빠름: base.en
QUALITY = os.environ.get("DICT_QUALITY", "23")         # 영상 화질: 낮을수록 선명하고 큼 (23~32)
VERSION = "1.6"

jobs = {}
jobs_lock = threading.Lock()
work_lock = threading.Lock()
_model = None

ABBR = {"mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "vs.", "etc.", "e.g.", "i.e.", "u.s.", "a.m.", "p.m.", "no."}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def get_model(job):
    global _model
    if _model is None:
        from faster_whisper import WhisperModel
        set_job(job, stage="model", msg="음성인식 모델 준비 중 (처음 한 번은 내려받느라 몇 분 걸립니다)")
        try:
            import ctranslate2
            cuda = ctranslate2.get_cuda_device_count() > 0
        except Exception:
            cuda = False
        if cuda:
            try:
                _model = WhisperModel(MODEL, device="cuda", compute_type="float16")
                log("모델:", MODEL, "(그래픽카드 사용)")
                return _model
            except Exception:
                log("그래픽카드 사용 실패, CPU로 진행합니다")
        _model = WhisperModel(MODEL, device="cpu", compute_type="int8")
        log("모델:", MODEL, "(CPU)")
    return _model


def ffmpeg_exe():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def probe(path):
    """길이(초)와 영상 트랙 여부 (ffmpeg 정보 출력으로 확인)"""
    r = subprocess.run([ffmpeg_exe(), "-hide_banner", "-i", path], capture_output=True)
    info = r.stderr.decode("utf-8", "ignore")
    dur = 0.0
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", info)
    if m:
        dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    has_video = any("attached pic" not in ln for ln in re.findall(r"Stream #.*Video:.*", info))
    if not re.search(r"Stream #.*Audio:", info):
        raise RuntimeError("파일에서 소리 트랙을 찾지 못했습니다.")
    return dur, has_video


def load_audio(path):
    """ffmpeg로 16kHz 모노 음성을 바로 읽어 numpy 배열로 (PyAV 버전 문제 회피)"""
    import numpy as np
    cmd = [ffmpeg_exe(), "-nostdin", "-hide_banner", "-loglevel", "error", "-i", path,
           "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0 or not r.stdout:
        raise RuntimeError("음성 추출 실패: " + r.stderr.decode("utf-8", "ignore")[-300:])
    return np.frombuffer(r.stdout, np.int16).astype(np.float32) / 32768.0


def word_starts(ws):
    """띄어쓰기 기준 단어마다 시작 시간 (앱에서 단어를 눌러 재생할 때 사용)"""
    starts, gap = [], True
    for w in ws:
        for ch in w["word"]:
            if ch.isspace():
                gap = True
            elif gap:
                starts.append(round(float(w["start"]), 2)); gap = False
    return starts


def build_sentences(words):
    """단어 목록(문장부호 포함) -> 문장 [{s,e,text,w}]  w: 단어별 시작 시간"""
    out, cur = [], []
    for i, w in enumerate(words):
        if cur and w["start"] - cur[-1]["end"] > 1.5:
            out.append(cur); cur = []
        cur.append(w)
        t = w["word"].strip()
        low = t.lower()
        end = bool(re.search(r"[.?!…][\"'”’)\]]*$", t)) and low not in ABBR
        if end or len(cur) >= 40:
            out.append(cur); cur = []
    if cur:
        out.append(cur)
    res = []
    for ws in out:
        text = re.sub(r"\s+", " ", "".join(w["word"] for w in ws)).strip()
        if re.search(r"[A-Za-z0-9]", text):
            res.append({"s": round(ws[0]["start"], 2), "e": round(ws[-1]["end"], 2), "text": text, "w": word_starts(ws)})
    return res   # 짧은 조각 자동 합치기는 사용하지 않음 (사용자 요청)


def _wc(t):
    return len(re.findall(r"[A-Za-z0-9']+", t))


def merge_short(res, max_words=2, gap=1.2):
    """'Oh.' 'God.' 같은 2단어 이하 조각을 1.2초 이내의 뒤(없으면 앞) 문장과 합침"""
    groups = []
    for c in res:
        if groups:
            g = groups[-1]
            if sum(_wc(x["text"]) for x in g) <= max_words and c["s"] - g[-1]["e"] <= gap:
                g.append(c); continue
        groups.append([c])
    k = len(groups) - 1
    while k > 0:
        a, b = groups[k - 1], groups[k]
        if sum(_wc(x["text"]) for x in b) <= max_words and b[0]["s"] - a[-1]["e"] <= gap:
            groups[k - 1] = a + b; del groups[k]
        k -= 1
    return [{"s": g[0]["s"], "e": g[-1]["e"], "text": " ".join(x["text"] for x in g)} for g in groups]


def compress(src, dur, has_video, job):
    """아이패드·크롬에서 재생되는 MP4로 변환·압축 (영상 최대 480p·1200kbps, 원본이 더 작으면 원본 크기 유지)"""
    ff = ffmpeg_exe()
    out_dir = tempfile.mkdtemp(prefix="dict_")
    if has_video:
        out = os.path.join(out_dir, "media.mp4")
        set_job(job, stage="compress", msg="MP4로 변환·압축 중")
        cmd = [ff, "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=-2:'min(480,ih)'",
               "-c:v", "libx264", "-preset", "slow", "-crf", QUALITY, "-maxrate", "1200k", "-bufsize", "2400k",
               "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-ac", "2", "-movflags", "+faststart", out]
        r = subprocess.run(cmd, capture_output=True)
        if r.returncode == 0:
            return out, "video/mp4", True
        log("영상 변환 실패, 음성만 저장합니다:", r.stderr.decode("utf-8", "ignore")[-200:])
    out = os.path.join(out_dir, "media.m4a")
    set_job(job, stage="compress", msg="음성 변환 중")
    cmd = [ff, "-y", "-i", src, "-vn", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError("파일 변환 실패: " + r.stderr.decode("utf-8", "ignore")[-300:])
    return out, "audio/mp4", False


def set_job(job, **kw):
    with jobs_lock:
        job.update(kw)


def run_job(job, src):
    with work_lock:
        try:
            set_job(job, stage="probe", msg="파일 확인 중")
            dur, has_video = probe(src)
            job["duration"] = dur
            model = get_model(job)
            set_job(job, stage="transcribe", msg="음성인식 중", pct=0)
            set_job(job, stage="transcribe", msg="음성 추출 중", pct=0)
            audio = load_audio(src)
            if not dur:
                dur = len(audio) / 16000
                job["duration"] = dur
            set_job(job, stage="transcribe", msg="음성인식 중", pct=0)
            segs, info = model.transcribe(audio, language="en", word_timestamps=True, vad_filter=True,
                                          condition_on_previous_text=False)
            words = []
            for seg in segs:
                for w in (seg.words or []):
                    words.append({"word": w.word, "start": w.start, "end": w.end})
                if dur:
                    set_job(job, pct=min(99, int(seg.end / dur * 100)))
            sentences = build_sentences(words)
            if not sentences:
                raise RuntimeError("영어 음성을 찾지 못했습니다.")
            media, mtype, is_video = compress(src, dur, has_video, job)
            set_job(job, stage="done", msg="완료", pct=100, media=media,
                    result={"duration": round(dur, 2), "isVideo": is_video, "mediaType": mtype,
                            "mediaSize": os.path.getsize(media), "sentences": sentences, "model": MODEL})
            log("완료:", job.get("name"), len(sentences), "문장")
        except Exception as e:
            traceback.print_exc()
            set_job(job, stage="error", msg=str(e))
        finally:
            try: os.remove(src)
            except Exception: pass


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Filename")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def send_json(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code); self.cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()

    def do_GET(self):
        p = self.path.split("?")[0].strip("/").split("/")
        if p == ["health"]:
            return self.send_json({"ok": True, "version": VERSION, "model": MODEL})
        if len(p) >= 2 and p[0] == "jobs":
            job = jobs.get(p[1])
            if not job:
                return self.send_json({"error": "없는 작업"}, 404)
            if len(p) == 3 and p[2] == "media" and job.get("media"):
                size = os.path.getsize(job["media"])
                self.send_response(200); self.cors()
                self.send_header("Content-Type", job["result"]["mediaType"])
                self.send_header("Content-Length", str(size)); self.end_headers()
                with open(job["media"], "rb") as f:
                    while True:
                        b = f.read(1 << 20)
                        if not b: break
                        self.wfile.write(b)
                return
            return self.send_json({k: v for k, v in job.items() if k != "media"})
        self.send_json({"error": "not found"}, 404)

    def do_POST(self):
        if self.path.split("?")[0].strip("/") != "jobs":
            return self.send_json({"error": "not found"}, 404)
        n = int(self.headers.get("Content-Length", "0"))
        name = self.headers.get("X-Filename", "media")
        try:
            from urllib.parse import unquote
            name = unquote(name)
        except Exception:
            pass
        ext = os.path.splitext(name)[1][:8] or ".bin"
        fd, src = tempfile.mkstemp(suffix=ext, prefix="dict_in_")
        left = n
        with os.fdopen(fd, "wb") as f:
            while left > 0:
                b = self.rfile.read(min(left, 1 << 20))
                if not b: break
                f.write(b); left -= len(b)
        jid = uuid.uuid4().hex[:12]
        job = {"id": jid, "name": name, "stage": "queued", "msg": "대기 중", "pct": 0}
        jobs[jid] = job
        log("받음:", name, f"{n/1e6:.1f}MB")
        threading.Thread(target=run_job, args=(job, src), daemon=True).start()
        self.send_json({"id": jid})

    def do_DELETE(self):
        p = self.path.strip("/").split("/")
        if len(p) == 2 and p[0] == "jobs" and p[1] in jobs:
            job = jobs.pop(p[1])
            if job.get("media"):
                try: os.remove(job["media"])
                except Exception: pass
        self.send_json({"ok": True})


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print("=" * 56)
    print(" 받아쓰기 노트 Whisper 도우미", VERSION)
    print(f" 주소: http://localhost:{PORT}   모델: {MODEL}")
    print(" 이 창을 켜 둔 동안 웹앱에서 새 프로젝트를 만들 수 있습니다.")
    print(" 끝내려면 이 창을 닫으세요.")
    print("=" * 56)
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
