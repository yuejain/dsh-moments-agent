from __future__ import annotations

import re
from .ocr_types import OcrBBox, OcrResult


# 常见“发送失败”toast 文案（OCR 规范化后匹配）。
ERROR_TOAST_PHRASES: tuple[str, ...] = (
    "文字未发送",
    "发送失败",
    "发表失败",
    "发送不成功",
    "请稍后重试",
    "网络异常",
    "内容发送失败",
)
_CJK_RANGES = (
    "\u3400-\u4dbf"  # CJK 扩展 A
    "\u4e00-\u9fff"  # CJK 基本区
    "\uf900-\ufaff"  # 兼容表意文字
    "\u3000-\u303f"  # CJK 标点
    "\uff01-\uff65"  # 全角标点/字母数字
)
_CJK_GAP_RE = re.compile(rf"(?<=[{_CJK_RANGES}])[ \t\u3000]+(?=[{_CJK_RANGES}])")
_CJK_GAP_REPEAT = 6  # 处理“字 字 字”多轮空格


def normalize_ocr_text(text: str) -> str:
    """规范化 OCR 中文文本：

    - 统一换行、去掉控制字符；
    - 删除 CJK 字符之间的 OCR 空格（“微 信 朋 友 圈” -> “微信朋友圈”）；
    - 每行去首尾空白，去掉空行，行间用 ``\\n`` 连接。
    """
    if not isinstance(text, str) or not text:
        return ""
    value = text.replace("\r\n", "\n").replace("\r", "\n")
    value = "".join(ch for ch in value if ch == "\n" or ch.isprintable())
    previous = None
    for _ in range(_CJK_GAP_REPEAT):
        if value == previous:
            break
        previous = value
        value = _CJK_GAP_RE.sub("", value)
    lines = [line.strip() for line in value.split("\n")]
    return "\n".join(line for line in lines if line)


def contains_expected_text(visible_text: str, expected_text: str, *, mode: str = "all") -> bool:
    """判断 OCR 可见文本是否包含预期正文。

    先尝试完整正文（规范化后）子串匹配；否则按行匹配：
    - ``mode="all"``：预期正文中所有长度 >= 8 的行都必须出现（编辑器场景）；
    - ``mode="any"``：任意一个长度 >= 8 的行出现即可（朋友圈信息流场景）。
    短正文（< 8 字符）只接受完整子串匹配，避免误判。
    """
    visible = normalize_ocr_text(visible_text)
    expected = normalize_ocr_text(expected_text)
    if not expected:
        return False
    if expected in visible:
        return True
    expected_lines = [line for line in expected.split("\n") if len(line) >= 8]
    if not expected_lines:
        return False
    if mode == "any":
        return any(line in visible for line in expected_lines)
    return all(line in visible for line in expected_lines)


def _line_similarity(left: str, right: str) -> float:
    """行级相似度（0–1），用于容忍 Windows OCR 的中文字符误识别。"""
    if not left or not right:
        return 0.0
    if left in right or right in left:
        return 1.0
    # 长度差过大时快速判不相似，避免把短 UI 文案误配到长正文
    shorter, longer = (left, right) if len(left) <= len(right) else (right, left)
    if len(longer) > max(8, int(len(shorter) * 1.6)):
        return 0.0
    import difflib

    return difflib.SequenceMatcher(None, left, right).ratio()


def line_similarity(left: str, right: str) -> float:
    """公开的行级相似度入口（供几何驱动做删除候选匹配）。"""
    return _line_similarity(left, right)


def contains_expected_text_fuzzy(
    visible_text: str,
    expected_text: str,
    *,
    mode: str = "all",
    threshold: float = 0.72,
) -> bool:
    """OCR 容错匹配：允许少量中文字符误识别，但要求整行/整段相似。

    - 优先精确子串；
    - 否则按行做 ``difflib`` 相似度，任意/全部行达到阈值；
    - 短行（<6 字符）仍只允许精确匹配，避免“公开/发表”等 UI 词误判；
    - 不用于安全关键内容校验？——用于发布后核验仍必须配合人工截图复核。
    """
    visible = normalize_ocr_text(visible_text)
    expected = normalize_ocr_text(expected_text)
    if not expected:
        return False
    if expected in visible:
        return True
    expected_lines = [line for line in expected.split("\n") if line]
    visible_lines = [line for line in visible.split("\n") if line]
    if not expected_lines or not visible_lines:
        return False
    def _line_ok(expected_line: str) -> bool:
        if len(expected_line) < 6:
            return any(expected_line == line for line in visible_lines)
        return any(_line_similarity(expected_line, line) >= threshold for line in visible_lines)
    if mode == "any":
        return any(_line_ok(line) for line in expected_lines if len(line) >= 6)
    # 编辑器/正文场景：所有有意义的行都要能对上；忽略过短标点行
    meaningful = [line for line in expected_lines if len(line) >= 6]
    return bool(meaningful) and all(_line_ok(line) for line in meaningful)


def locate_token(result: OcrResult, token: str) -> list[OcrBBox]:
    """定位 OCR 结果中的标记文本（如「粘贴」「删除」），返回 bbox 列表。

    优先使用单词级 bbox（点击更精确），找不到时退回行级 bbox。
    """
    target = normalize_ocr_text(token)
    if not target or not result.available:
        return []
    boxes: list[OcrBBox] = []
    for word in result.words:
        if normalize_ocr_text(word.text) == target:
            boxes.append(word.bbox)
    if boxes:
        return boxes
    for line in result.lines:
        if target in normalize_ocr_text(line.text):
            boxes.append(line.bbox)
    return boxes


def find_error_toast(result: OcrResult) -> str | None:
    """检测 OCR 文本中的发送失败提示，返回命中的文案（未命中返回 None）。"""
    if not result.available:
        return None
    visible = normalize_ocr_text(result.text)
    for phrase in ERROR_TOAST_PHRASES:
        if normalize_ocr_text(phrase) in visible:
            return phrase
    return None
