此目录存放 Google MediaPipe 官方模型，网页会先检查本地模型文件。

Face Landmarker
  python3 scripts/download_model.py face
  保存为 models/face_landmarker.task

Gesture Recognizer
  python3 scripts/download_model.py gesture
  保存为 models/gesture_recognizer.task

缺少本地模型时网页会尝试从 storage.googleapis.com 在线加载。
