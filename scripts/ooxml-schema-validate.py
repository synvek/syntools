#!/usr/bin/env python3
"""按 ISO/IEC 29500（ECMA-376 Transitional）XSD 校验 OOXML 包内的 XML 部件。

为什么需要它：PowerPoint / Word 遇到不合 schema 的部件时不会报错，而是静默"修复"——
打开后标题带 ` - Repaired`，出问题的那段内容被丢掉。逐部件跟修复后的包做 diff 不可行
（Office 会大量规范化，噪声淹没真问题），所以这里直接拿官方 XSD 校验，一次列出全部违规点。

用法：
    python3 scripts/ooxml-schema-validate.py out/*.pptx
    OOXML_SCHEMA_DIR=/path/to/OfficeOpenXML-XMLSchema-Transitional python3 scripts/ooxml-schema-validate.py f.pptx

schema 目录按顺序取：`--schemas` > `$OOXML_SCHEMA_DIR` > `.cache/ooxml-schemas/...` > `/tmp/ooxml-schemas/...`。
没有就用下面这条命令拉一份（仓库 ~40MB，XSD 本身 1MB）：

    git clone --depth 1 https://github.com/sc34wg4/OOXMLSchemas.git .cache/ooxml-schemas

退出码：0 = 全部合规；1 = 有违规；2 = 环境/schema 目录缺失。
"""

from __future__ import annotations

import argparse
import os
import sys
import zipfile
from typing import Dict, Iterable, List, Tuple

try:
    from lxml import etree
except ImportError:  # pragma: no cover - 环境问题，直接给出可执行的提示
    sys.exit("需要 lxml：python3 -m pip install lxml")


# 根元素命名空间 → schema 文件。按命名空间而不是部件路径匹配，图表 / 主题 / 图示都能自动归位。
NAMESPACE_TO_SCHEMA: Dict[str, str] = {
    "http://schemas.openxmlformats.org/presentationml/2006/main": "pml.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/main": "dml-main.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/chart": "dml-chart.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/chartDrawing": "dml-chartDrawing.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/diagram": "dml-diagram.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/picture": "dml-picture.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas": "dml-lockedCanvas.xsd",
    "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing": "dml-spreadsheetDrawing.xsd",
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "wml.xsd",
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "sml.xsd",
    "urn:schemas-microsoft-com:vml": "vml-main.xsd",
    "urn:schemas-microsoft-com:office:office": "vml-officeDrawing.xsd",
    "urn:schemas-microsoft-com:office:powerpoint": "vml-presentationDrawing.xsd",
    "urn:schemas-microsoft-com:office:excel": "vml-spreadsheetDrawing.xsd",
    "urn:schemas-microsoft-com:office:word": "vml-wordprocessingDrawing.xsd",
}

# 这份 XSD 里 `a:t` 没声明 `xml:space`，但 PowerPoint 自己写出去的文本也带它（保存时顺手删掉），
# 实测不会触发修复——按已知噪声过滤，别让它淹掉真问题。
IGNORED_FRAGMENTS = (
    "attribute '{http://www.w3.org/XML/1998/namespace}space' is not allowed",
    # `mc:Ignorable` 属于 Markup Compatibility 规范，ISO 29500 的 XSD 里没有它；真实 PowerPoint 文件
    # 一旦带 p14 扩展（分节、媒体）就会这么写，属已知误报
    "attribute '{http://schemas.openxmlformats.org/markup-compatibility/2006}Ignorable' is not allowed",
)

CANDIDATE_SCHEMA_DIRS = (
    ".cache/ooxml-schemas/Part4/OfficeOpenXML-XMLSchema-Transitional",
    ".cache/ooxml-schemas/Parts1And4/XMLSchema/transitional",
    "/tmp/ooxml-schemas/Part4/OfficeOpenXML-XMLSchema-Transitional",
    "/tmp/ooxml-schemas/Parts1And4/XMLSchema/transitional",
)


def resolve_schema_dir(explicit: str | None) -> str:
    candidates: Iterable[str] = [explicit] if explicit else CANDIDATE_SCHEMA_DIRS
    if not explicit and os.environ.get("OOXML_SCHEMA_DIR"):
        candidates = [os.environ["OOXML_SCHEMA_DIR"], *CANDIDATE_SCHEMA_DIRS]
    for candidate in candidates:
        if candidate and os.path.isfile(os.path.join(candidate, "pml.xsd")):
            return candidate
    sys.exit(
        "找不到 OOXML schema 目录（需要 pml.xsd）。先拉一份：\n"
        "  git clone --depth 1 https://github.com/sc34wg4/OOXMLSchemas.git .cache/ooxml-schemas\n"
        "或用 --schemas / $OOXML_SCHEMA_DIR 指向 OfficeOpenXML-XMLSchema-Transitional 目录。"
    )


def load_schema(schema_dir: str, name: str) -> etree.XMLSchema | None:
    path = os.path.join(schema_dir, name)
    if not os.path.isfile(path):
        return None
    parser = etree.XMLParser(remove_blank_text=False)
    return etree.XMLSchema(etree.parse(path, parser))


def iter_xml_parts(package: str) -> Iterable[Tuple[str, bytes]]:
    with zipfile.ZipFile(package) as archive:
        for name in archive.namelist():
            if name.endswith("/") or not name.lower().endswith((".xml", ".rels", ".vml")):
                continue
            yield name, archive.read(name)


def validate_package(package: str, schema_dir: str, cache: Dict[str, etree.XMLSchema]) -> List[str]:
    problems: List[str] = []
    skipped: List[str] = []
    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True)

    for part, data in iter_xml_parts(package):
        try:
            root = etree.fromstring(data, parser)
        except etree.XMLSyntaxError as error:
            problems.append(f"{part}: XML 无法解析 —— {error}")
            continue

        namespace = etree.QName(root).namespace
        schema_name = NAMESPACE_TO_SCHEMA.get(namespace or "")
        if schema_name is None:
            skipped.append(part)
            continue

        if schema_name not in cache:
            schema = load_schema(schema_dir, schema_name)
            if schema is None:
                skipped.append(f"{part}(缺 {schema_name})")
                continue
            cache[schema_name] = schema

        schema = cache[schema_name]
        if schema.validate(root):
            continue
        for entry in schema.error_log:
            if any(fragment in entry.message for fragment in IGNORED_FRAGMENTS):
                continue
            problems.append(f"{part}:{entry.line}: {entry.message} [{schema_name}]")

    if skipped and os.environ.get("OOXML_SCHEMA_VERBOSE"):
        print(f"  (跳过 {len(skipped)} 个不属于 PresentationML/DrawingML 的部件：{', '.join(skipped[:5])} …)")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description="用官方 OOXML XSD 校验 pptx/docx/xlsx 包")
    parser.add_argument("packages", nargs="+", help="要校验的 OOXML 文件")
    parser.add_argument("--schemas", default=None, help="OfficeOpenXML-XMLSchema-Transitional 目录")
    args = parser.parse_args()

    schema_dir = resolve_schema_dir(args.schemas)
    cache: Dict[str, etree.XMLSchema] = {}
    failures = 0

    for package in args.packages:
        problems = validate_package(package, schema_dir, cache)
        if problems:
            failures += 1
            print(f"✗ {os.path.basename(package)}: {len(problems)} 处不合 schema")
            for problem in problems[:40]:
                print(f"    {problem}")
            if len(problems) > 40:
                print(f"    …… 其余 {len(problems) - 40} 条省略")
        else:
            print(f"✓ {os.path.basename(package)}")

    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
