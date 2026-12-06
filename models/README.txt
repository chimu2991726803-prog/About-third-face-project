此目录存放 Google MediaPipe 官方模型，网页会先用本地文件初始化模型。

Face Landmarker
  python3 scripts/download_model.py face
  保存为 models/face_landmarker.task

Gesture Recognizer
  python3 scripts/download_model.py gesture
  保存为 models/gesture_recognizer.task

本地模型缺失、无法读取或初始化失败时，网页会尝试从 storage.googleapis.com 在线加载。
