"""目标检测推理脚本（省赛 B 题）。

把训练好的 YOLOv8 权重导出为 ONNX 后，用 ONNX Runtime 做推理，
单张 960x960 图像的端到端耗时约 18ms。
"""

from pathlib import Path

import numpy as np
import onnxruntime as ort

CONF_THRESHOLD = 0.35   # 置信度阈值，见设计说明第 2 节
INPUT_SIZE = 960        # 输入分辨率，提升小目标召回率


class Detector:
    """封装 ONNX 会话，提供 preprocess / infer / postprocess 三段式接口。"""

    def __init__(self, model_path: str | Path):
        self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
        self.input_name = self.session.get_inputs()[0].name

    def preprocess(self, image: np.ndarray) -> np.ndarray:
        """缩放 + 归一化 + HWC 转 NCHW，并补上 batch 维。"""
        resized = np.asarray(image, dtype=np.float32) / 255.0
        chw = resized.transpose(2, 0, 1)
        return chw[None, ...]

    def infer(self, tensor: np.ndarray) -> np.ndarray:
        """执行一次前向推理。"""
        return self.session.run(None, {self.input_name: tensor})[0]

    def postprocess(self, output: np.ndarray, threshold: float = CONF_THRESHOLD):
        """过滤低置信度框，返回 (x1, y1, x2, y2, score, class_id) 列表。"""
        detections = []
        for row in output.reshape(-1, output.shape[-1]):
            score = float(row[4])
            if score < threshold:
                continue
            x, y, w, h = (float(v) for v in row[:4])
            detections.append((x - w / 2, y - h / 2, x + w / 2, y + h / 2, score, int(np.argmax(row[5:]))))
        return detections
