## 0.18.0

- feat(image-ocr): add local batch OCR tool with PaddleOCR
- feat(photo-restore): add local old-photo restoration tool (scratch repair, deblurring, color correction, upscaling)
- refactor(photo-restore): remove GFPGAN/YuNet face enhancement and DDColor colorization because of their training-dataset licence terms
- feat(ml): share ONNX Runtime Web 1.31.1 runtime with chunked WASM and cached model assets
- feat(seo): add crawlable guides, HowTo/FAQPage structured data, dedicated share cards and llms.txt AI facts for photo-restore and image-ocr

## 0.17.3

- feat(flowchart-editor): support independent connectors with free endpoints
- feat(flowchart-editor): drag and nudge standalone connectors
- feat(flowchart-editor): add general shapes for text, lines, and arrows
- feat(flowchart-editor): show default Text label for text shapes
- feat(flowchart-editor): refine selection outline and anchor markers

## 0.17.2

- fix(flowchart-editor): anchor connectors to real shape outlines
- feat(flowchart-editor): use icon buttons for insert actions
- fix(flowchart-editor): improve shape thumbnail legibility and dark theme
- feat(flowchart-editor): render drag preview at final node size
- feat(flowchart-editor): add rich text formatting for table cells
- fix(flowchart-editor): render text color picker as icon button with single color bar
- fix(flowchart-editor): fill UML fork/join palette glyph solid
- fix(flowchart-editor): normalize cloud shape path to fill node box
- fix(flowchart-editor): rename rect shape label to Rectangle
- fix(flowchart-editor): use note palette in shape thumbnails

## 0.17.1

- feat(rich-text-editor): add crop marks and align ruler geometry
- feat(flowchart-editor): support per-shape label box for text layout
- feat(flowchart-editor): add rich text label formatting
