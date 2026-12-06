#!/usr/bin/env python3
"""Download official MediaPipe task models into models/."""

import argparse
import shutil
import subprocess
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import URLError
from urllib.request import urlopen
from zipfile import BadZipFile, ZipFile

MODEL_NAMES = {
    "face": "face_landmarker",
    "gesture": "gesture_recognizer",
}
MODEL_ENTRIES = {
    "face": {"face_detector.tflite", "face_landmarks_detector.tflite"},
    "gesture": {"hand_landmarker.task", "hand_gesture_recognizer.task"},
}
MODEL_DIRECTORY = Path(__file__).resolve().parent.parent / "models"


def fetch_model(url: str, temporary: Path) -> None:
    try:
        with urlopen(url, timeout=90) as response, temporary.open("wb") as handle:
            shutil.copyfileobj(response, handle, length=512 * 1024)
    except URLError:
        curl = shutil.which("curl")
        if not curl:
            raise
        subprocess.run(
            [
                curl,
                "--fail",
                "--silent",
                "--show-error",
                "--location",
                "--max-time", "90",
                "--output", str(temporary),
                url,
            ],
            check=True,
        )


def validate_model(name: str, path: Path) -> int:
    size = path.stat().st_size
    if size < 100_000:
        raise ValueError("下载内容过小，不是完整的 MediaPipe 模型")
    with ZipFile(path) as bundle:
        if not MODEL_ENTRIES[name].issubset(bundle.namelist()):
            raise ValueError("文件内容与请求的 MediaPipe 模型不符")
        damaged_entry = bundle.testzip()
        if damaged_entry is not None:
            raise ValueError(f"模型文件校验失败：{damaged_entry}")
    return size


def download_model(name: str) -> None:
    task_name = MODEL_NAMES[name]
    url = (
        f"https://storage.googleapis.com/mediapipe-models/"
        f"{task_name}/{task_name}/float16/1/{task_name}.task"
    )
    MODEL_DIRECTORY.mkdir(parents=True, exist_ok=True)
    destination = MODEL_DIRECTORY / f"{task_name}.task"
    temporary = None
    print(f"正在下载 {task_name} 官方模型 ...", flush=True)
    try:
        with NamedTemporaryFile(dir=MODEL_DIRECTORY, suffix=".part", delete=False) as handle:
            temporary = Path(handle.name)
        fetch_model(url, temporary)
        size = validate_model(name, temporary)
        temporary.replace(destination)
        print(f"下载成功：{destination}（{size} bytes）")
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", choices=MODEL_NAMES, default="face", nargs="?")
    args = parser.parse_args()
    try:
        download_model(args.model)
    except (OSError, ValueError, BadZipFile, subprocess.CalledProcessError) as error:
        parser.exit(1, f"下载失败：{error}\n请检查网络，或先用空格、C、G 模拟动作。\n")


if __name__ == "__main__":
    main()
