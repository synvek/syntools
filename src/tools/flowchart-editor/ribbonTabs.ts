import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import type { RichTextFlag } from '@/core/richText/runs';
import type {
  RibbonGroup,
  RibbonItem,
  RibbonItemSize,
  RibbonSelectItem,
  RibbonSelectOption,
  RibbonTab,
} from '@/core/components/ribbon/types';
import { LAYOUT_DIRECTIONS, type LayoutDensity, type LayoutDirection } from './layout';
import type { AlignMode, LayerOp } from './ops';
import {
  alignToleranceVisual,
  canvasBackgroundVisual,
  edgeArrowVisual,
  edgeDashVisual,
  edgeJumpVisual,
  edgeTypeVisual,
  fontSizeVisual,
  gridSizeVisual,
  gridStyleVisual,
  layoutDensityVisual,
  layoutDirectionVisual,
  paperVisual,
  relationPresetVisual,
  strokeWidthVisual,
  wheelModeVisual,
} from './ribbonVisuals';
import {
  CANVAS_BACKGROUND_OPTIONS,
  EDGE_ARROW_LABEL_KEY,
  EDGE_ARROW_OPTIONS,
  EDGE_DASH_OPTIONS,
  EDGE_JUMP_OPTIONS,
  EDGE_RELATION_PRESETS,
  EDGE_TYPE_OPTIONS,
  GRID_SIZE_OPTIONS,
  GRID_STYLE_OPTIONS,
  PAPER_PRESETS,
  type EdgeDash,
  type EdgeJumpStyle,
  type EdgeType,
  type FlowEdgeStyle,
  type GridStyle,
  type WheelMode,
} from './model/types';

/** Selectable edge widths (consistent with normalizeEdgeStyle's 1–8 limit) */
const EDGE_WIDTH_OPTIONS = ['1', '2', '3', '4', '5', '6', '8'];
/** Preset font sizes offered by the node text format group */
const FONT_SIZE_OPTIONS = [
  '8',
  '10',
  '11',
  '12',
  '13',
  '14',
  '16',
  '18',
  '20',
  '24',
  '28',
  '32',
  '36',
  '48',
];

/** Current text formatting reflected by the ribbon (live inline selection while editing) */
export interface FlowchartTextFormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  size: number;
  color: string | null;
  /** True while a node label is being edited in place */
  editing: boolean;
}

/** Values the flowchart ribbon derives from the store */
export interface FlowchartRibbonState {
  layoutDirection: LayoutDirection;
  layoutDensity: LayoutDensity;
  gridEnabled: boolean;
  gridSize: number;
  alignTolerance: number;
  gridStyle: GridStyle;
  /** Current paper: a preset's id when it matches one, otherwise `custom` / `none` */
  pageSizeKey: string;
  wheelMode: WheelMode;
  canvasBackground: string;
  rulersVisible: boolean;
  /** Style of the selected edge, otherwise the default edge style */
  edge: FlowEdgeStyle;
  selectedNodeCount: number;
  allLocked: boolean;
  allHidden: boolean;
  themeOpen: boolean;
  /** Node label text formatting state */
  text: FlowchartTextFormatState;
}

/** Commands and settings writers owned by the ribbon component's host/store */
export interface FlowchartRibbonActions {
  onTemplates: () => void;
  onAutoLayout: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  toggleTheme: () => void;
  setGridEnabled: (enabled: boolean) => void;
  setGridSize: (size: number) => void;
  setAlignTolerance: (value: number) => void;
  setGridStyle: (style: GridStyle) => void;
  setLayoutDirection: (direction: LayoutDirection) => void;
  setLayoutDensity: (density: LayoutDensity) => void;
  setPaperPreset: (id: string) => void;
  setCanvasBackground: (value: string) => void;
  setWheelMode: (mode: WheelMode) => void;
  setRulersVisible: (visible: boolean) => void;
  align: (mode: AlignMode) => void;
  distribute: (axis: 'h' | 'v') => void;
  uniformSize: () => void;
  snapSelectionToGrid: () => void;
  layerOp: (op: LayerOp) => void;
  group: () => void;
  ungroup: () => void;
  rotate: (delta: number) => void;
  flip: (axis: 'h' | 'v') => void;
  toggleLock: () => void;
  toggleVisible: () => void;
  applyEdge: (patch: Partial<FlowEdgeStyle>) => void;
  applyRelationPreset: (id: string) => void;
  toggleTextFlag: (flag: RichTextFlag) => void;
  setTextSize: (size: number) => void;
  setTextColor: (color: string) => void;
}

export interface FlowchartRibbonInput {
  t: TFunction;
  state: FlowchartRibbonState;
  actions: FlowchartRibbonActions;
  /** Theme gallery popover, only mounted while the theme button is active */
  themeOverlay?: ReactNode;
}

interface ItemOptions {
  size?: RibbonItemSize;
  active?: boolean;
  disabled?: boolean;
  hint?: string;
  testId?: string;
}

/** `active` set → toggle (aria-pressed + accent fill), otherwise a plain command */
function item(
  id: string,
  label: string,
  icon: string,
  run: () => void,
  opts: ItemOptions = {},
): RibbonItem {
  const base = {
    id,
    label,
    icon,
    size: opts.size,
    disabled: opts.disabled,
    hint: opts.hint,
    testId: opts.testId,
    onSelect: run,
  };
  return opts.active === undefined
    ? { kind: 'button', ...base }
    : { kind: 'toggle', ...base, active: opts.active };
}

function select(
  id: string,
  label: string,
  value: string,
  options: RibbonSelectOption[],
  onChange: (value: string) => void,
  width: RibbonSelectItem['width'] = 'sm',
  extra: Partial<RibbonSelectItem> = {},
): RibbonItem {
  return { kind: 'select', id, label, value, options, onChange, width, ...extra };
}

/**
 * Commands of the flowchart editor ribbon, described as data.
 *
 * The three tabs follow the same information architecture as the word processor / spreadsheet:
 * 开始 (editing, templates & themes, layout, connector line / arrows / relations), 排列 (align,
 * distribute, layers, group, transform, lock/show) and 视图 (grid, canvas). Every command lives
 * here so the mapping stays testable without mounting React Flow or the full editor.
 */
export function buildFlowchartRibbonTabs(input: FlowchartRibbonInput): RibbonTab[] {
  const { t, state, actions } = input;

  const dirOptions = LAYOUT_DIRECTIONS.map((value) => ({
    value,
    label: t(`tools.flowchart.dir${value}`),
    visual: layoutDirectionVisual(value),
  }));
  const densityOptions = (['compact', 'normal', 'loose'] as const).map((value) => ({
    value,
    label: t(`tools.flowchart.density${value[0].toUpperCase()}${value.slice(1)}`),
    visual: layoutDensityVisual(value),
  }));
  const gridSizeOptions = GRID_SIZE_OPTIONS.map((value) => ({
    value: String(value),
    label: String(value),
    visual: gridSizeVisual(String(value)),
  }));
  const toleranceOptions = ['4', '6', '8', '10'].map((value) => ({
    value,
    label: `${value}px`,
    visual: alignToleranceVisual(value),
  }));
  const gridStyleOptions = GRID_STYLE_OPTIONS.map((value) => ({
    value,
    label: t(`tools.flowchart.grid_${value}`),
    visual: gridStyleVisual(value),
  }));
  const paperOptions: RibbonSelectOption[] = [
    { value: 'none', label: t('tools.flowchart.paper_none'), visual: paperVisual('none') },
    ...PAPER_PRESETS.map((preset) => ({
      value: preset.id,
      label: t(`tools.flowchart.paper_${preset.id}`),
      visual: paperVisual(preset.id),
    })),
    { value: 'custom', label: t('tools.flowchart.paper_custom'), visual: paperVisual('custom') },
  ];
  const backgroundOptions = CANVAS_BACKGROUND_OPTIONS.map((value) => ({
    value,
    label: value === 'transparent' ? t('tools.flowchart.bgTransparent') : value,
    visual: canvasBackgroundVisual(value),
  }));
  const wheelOptions = (['pan', 'zoom'] as const).map((value) => ({
    value,
    label: t(`tools.flowchart.wheel_${value}`),
    visual: wheelModeVisual(value),
  }));
  const edgeTypeOptions = EDGE_TYPE_OPTIONS.map((value) => ({
    value,
    label: t(`tools.flowchart.${value}`),
    visual: edgeTypeVisual(value),
  }));
  const edgeDashOptions = EDGE_DASH_OPTIONS.map((value) => ({
    value,
    label: t(`tools.flowchart.${value}`),
    visual: edgeDashVisual(value),
  }));
  const arrowOptions = (side: 'start' | 'end'): RibbonSelectOption[] =>
    EDGE_ARROW_OPTIONS.map((value) => ({
      value,
      label: t(`tools.flowchart.${EDGE_ARROW_LABEL_KEY[value]}`),
      visual: edgeArrowVisual(value, side),
    }));
  const jumpOptions = EDGE_JUMP_OPTIONS.map((value) => ({
    value,
    label: t(`tools.flowchart.jump_${value}`),
    visual: edgeJumpVisual(value),
  }));
  const relationOptions = EDGE_RELATION_PRESETS.map((preset) => ({
    value: preset.id,
    label: t(`tools.flowchart.${preset.labelKey}`),
    visual: relationPresetVisual(preset.id),
  }));

  const selected = state.selectedNodeCount > 0;
  const hasTextTarget = selected || state.text.editing;

  const textGroup: RibbonGroup = {
    id: 'font',
    label: t('tools.flowchart.ribbon.grp.font'),
    priority: 7,
    items: [],
    rows: [
      [
        select(
          'font-size',
          t('tools.flowchart.fontSize'),
          String(state.text.size),
          FONT_SIZE_OPTIONS.map((value) => ({
            value,
            label: value,
            visual: fontSizeVisual(value),
          })),
          (value) => {
            const size = Number(value);
            if (Number.isFinite(size) && size > 0) actions.setTextSize(size);
          },
          'xs',
          {
            editable: true,
            display: String(state.text.size),
            disabled: !hasTextTarget,
            testId: 'flowchart-font-size',
          },
        ),
        {
          kind: 'color',
          id: 'text-color',
          label: t('tools.flowchart.textColor'),
          icon: 'fontColor',
          size: 'small',
          value: state.text.color,
          disabled: !hasTextTarget,
          onPick: actions.setTextColor,
          testId: 'flowchart-text-color',
        },
      ],
      [
        item('bold', t('tools.flowchart.bold'), 'bold', () => actions.toggleTextFlag('bold'), {
          size: 'small',
          active: state.text.bold,
          disabled: !hasTextTarget,
          testId: 'flowchart-text-bold',
        }),
        item(
          'italic',
          t('tools.flowchart.italic'),
          'italic',
          () => actions.toggleTextFlag('italic'),
          {
            size: 'small',
            active: state.text.italic,
            disabled: !hasTextTarget,
            testId: 'flowchart-text-italic',
          },
        ),
        item(
          'underline',
          t('tools.flowchart.underline'),
          'underline',
          () => actions.toggleTextFlag('underline'),
          {
            size: 'small',
            active: state.text.underline,
            disabled: !hasTextTarget,
            testId: 'flowchart-text-underline',
          },
        ),
        item(
          'strike',
          t('tools.flowchart.strike'),
          'strike',
          () => actions.toggleTextFlag('strike'),
          {
            size: 'small',
            active: state.text.strike,
            disabled: !hasTextTarget,
            testId: 'flowchart-text-strike',
          },
        ),
      ],
    ],
  };

  const homeGroups: RibbonGroup[] = [
    {
      id: 'edit',
      label: t('tools.flowchart.ribbon.grp.edit'),
      priority: 10,
      items: [
        item('cut', t('tools.flowchart.cut'), 'scissors', actions.onCut, { size: 'small' }),
        item('paste', t('tools.flowchart.paste'), 'paste', actions.onPaste, { size: 'small' }),
        item('duplicate', t('tools.flowchart.duplicate'), 'copy', actions.onDuplicate, {
          size: 'small',
        }),
        item('delete', t('tools.flowchart.delete'), 'trash', actions.onDelete, { size: 'small' }),
      ],
    },
    textGroup,
    {
      id: 'templates',
      label: t('tools.flowchart.ribbon.grp.templates'),
      priority: 9,
      items: [
        item('templates', t('tools.flowchart.templates'), 'grid', actions.onTemplates),
        item('theme', t('tools.flowchart.theme'), 'palette', actions.toggleTheme, {
          active: state.themeOpen,
          testId: 'flowchart-theme-toggle',
        }),
      ],
      overlay: input.themeOverlay,
    },
    {
      id: 'layout',
      label: t('tools.flowchart.ribbon.grp.layout'),
      priority: 8,
      items: [
        item('auto-layout', t('tools.flowchart.autoLayout'), 'diagram', actions.onAutoLayout),
        select(
          'layout-direction',
          t('tools.flowchart.layoutDirection'),
          state.layoutDirection,
          dirOptions,
          (value) => actions.setLayoutDirection(value as LayoutDirection),
          'xs',
          { listWidth: 'wide', trigger: 'visual', testId: 'flowchart-layout-direction' },
        ),
        select(
          'layout-density',
          t('tools.flowchart.layoutDensity'),
          state.layoutDensity,
          densityOptions,
          (value) => actions.setLayoutDensity(value as LayoutDensity),
          'xs',
          { listWidth: 'wide', trigger: 'visual', testId: 'flowchart-layout-density' },
        ),
      ],
    },
  ];

  const arrangeGroups: RibbonGroup[] = [
    {
      id: 'align',
      label: t('tools.flowchart.ribbon.grp.align'),
      priority: 9,
      items: [
        // Column-major packing: [left, top] [center, middle] [right, bottom] reads as two rows
        item(
          'align-left',
          t('tools.flowchart.alignLeft'),
          'alignLeft',
          () => actions.align('left'),
          {
            size: 'small',
          },
        ),
        item(
          'align-top',
          t('tools.flowchart.alignTop'),
          'alignTopCell',
          () => actions.align('top'),
          {
            size: 'small',
          },
        ),
        item(
          'align-center',
          t('tools.flowchart.alignCenter'),
          'alignCenter',
          () => actions.align('hcenter'),
          { size: 'small' },
        ),
        item(
          'align-middle',
          t('tools.flowchart.alignMiddle'),
          'alignMiddleCell',
          () => actions.align('vcenter'),
          { size: 'small' },
        ),
        item(
          'align-right',
          t('tools.flowchart.alignRight'),
          'alignRight',
          () => actions.align('right'),
          { size: 'small' },
        ),
        item(
          'align-bottom',
          t('tools.flowchart.alignBottom'),
          'alignBottomCell',
          () => actions.align('bottom'),
          { size: 'small' },
        ),
      ],
    },
    {
      id: 'distribute',
      label: t('tools.flowchart.ribbon.grp.distribute'),
      priority: 5,
      items: [],
      rows: [
        [
          item(
            'distribute-h',
            t('tools.flowchart.distributeH'),
            'distributeH',
            () => actions.distribute('h'),
            { size: 'small' },
          ),
          item(
            'distribute-v',
            t('tools.flowchart.distributeV'),
            'distributeV',
            () => actions.distribute('v'),
            { size: 'small' },
          ),
        ],
        [
          item(
            'uniform-size',
            t('tools.flowchart.uniformSize'),
            'uniformSize',
            actions.uniformSize,
            {
              size: 'small',
              disabled: state.selectedNodeCount < 2,
              testId: 'flowchart-uniform-size',
            },
          ),
          item(
            'snap-selection-grid',
            t('tools.flowchart.snapSelectionToGrid'),
            'grid',
            actions.snapSelectionToGrid,
            {
              size: 'small',
              disabled: !selected || !state.gridEnabled,
              testId: 'flowchart-snap-selection-grid',
            },
          ),
        ],
      ],
    },
    {
      id: 'layer',
      label: t('tools.flowchart.ribbon.grp.layer'),
      priority: 4,
      items: [
        // Column-major: [front, backward] [forward, back] → rows read front/forward, backward/back
        item(
          'layer-front',
          t('tools.flowchart.layerFront'),
          'layerFront',
          () => actions.layerOp('front'),
          { size: 'small' },
        ),
        item(
          'layer-backward',
          t('tools.flowchart.layerBackward'),
          'layerBackward',
          () => actions.layerOp('backward'),
          { size: 'small' },
        ),
        item(
          'layer-forward',
          t('tools.flowchart.layerForward'),
          'layerForward',
          () => actions.layerOp('forward'),
          { size: 'small' },
        ),
        item(
          'layer-back',
          t('tools.flowchart.layerBack'),
          'layerBack',
          () => actions.layerOp('back'),
          { size: 'small' },
        ),
      ],
    },
    {
      id: 'group',
      label: t('tools.flowchart.ribbon.grp.group'),
      priority: 7,
      items: [
        item('group', t('tools.flowchart.group'), 'group', actions.group),
        item('ungroup', t('tools.flowchart.ungroup'), 'ungroup', actions.ungroup),
      ],
    },
    {
      id: 'transform',
      label: t('tools.flowchart.ribbon.grp.transform'),
      priority: 6,
      items: [
        item('rotate-ccw', t('tools.flowchart.rotateCcw'), 'rotateCcw', () => actions.rotate(-90), {
          size: 'small',
          disabled: !selected,
          testId: 'flowchart-tb-rotate-ccw',
        }),
        item('flip-h', t('tools.flowchart.flipH'), 'flipH', () => actions.flip('h'), {
          size: 'small',
          disabled: !selected,
          testId: 'flowchart-tb-flip-h',
        }),
        item('rotate-cw', t('tools.flowchart.rotateCw'), 'rotateCw', () => actions.rotate(90), {
          size: 'small',
          disabled: !selected,
          testId: 'flowchart-tb-rotate-cw',
        }),
        item('flip-v', t('tools.flowchart.flipV'), 'flipV', () => actions.flip('v'), {
          size: 'small',
          disabled: !selected,
          testId: 'flowchart-tb-flip-v',
        }),
      ],
    },
    {
      id: 'lock',
      label: t('tools.flowchart.ribbon.grp.lock'),
      priority: 3,
      items: [
        item(
          'toggle-lock',
          t('tools.flowchart.toggleLock'),
          state.allLocked ? 'unlock' : 'lock',
          actions.toggleLock,
          { size: 'small', disabled: !selected },
        ),
        item(
          'toggle-visible',
          t('tools.flowchart.toggleVisible'),
          state.allHidden ? 'eyeOff' : 'eye',
          actions.toggleVisible,
          { size: 'small', disabled: !selected },
        ),
      ],
    },
  ];

  const connectorGroups: RibbonGroup[] = [
    {
      id: 'edge-line',
      label: t('tools.flowchart.ribbon.grp.edgeLine'),
      priority: 7,
      items: [],
      rows: [
        [
          select(
            'edge-type',
            t('tools.flowchart.edgeType'),
            state.edge.type,
            edgeTypeOptions,
            (value) => actions.applyEdge({ type: value as EdgeType }),
            'xs',
            { listWidth: 'wide', trigger: 'visual' },
          ),
          select(
            'stroke-width',
            t('tools.flowchart.strokeWidth'),
            String(state.edge.strokeWidth),
            EDGE_WIDTH_OPTIONS.map((value) => ({
              value,
              label: value,
              visual: strokeWidthVisual(value),
            })),
            (value) => actions.applyEdge({ strokeWidth: Number(value) }),
            'xs',
            { trigger: 'label' },
          ),
        ],
        [
          select(
            'edge-dash',
            t('tools.flowchart.edgeStyleLabel'),
            state.edge.dash,
            edgeDashOptions,
            (value) => actions.applyEdge({ dash: value as EdgeDash }),
            'xs',
            { listWidth: 'wide', trigger: 'visual' },
          ),
          select(
            'edge-jump',
            t('tools.flowchart.edgeJump'),
            state.edge.jumpStyle ?? 'none',
            jumpOptions,
            (value) => actions.applyEdge({ jumpStyle: value as EdgeJumpStyle }),
            'xs',
            { trigger: 'visual', testId: 'flowchart-edge-jump' },
          ),
        ],
      ],
    },
    {
      id: 'edge-arrow',
      label: t('tools.flowchart.ribbon.grp.edgeArrow'),
      priority: 6,
      items: [
        select(
          'start-arrow',
          t('tools.flowchart.startArrowLabel'),
          state.edge.startArrow,
          arrowOptions('start'),
          (value) => actions.applyEdge({ startArrow: value as FlowEdgeStyle['startArrow'] }),
          'xs',
          { listWidth: 'wide', trigger: 'visual' },
        ),
        select(
          'end-arrow',
          t('tools.flowchart.endArrowLabel'),
          state.edge.endArrow,
          arrowOptions('end'),
          (value) => actions.applyEdge({ endArrow: value as FlowEdgeStyle['endArrow'] }),
          'xs',
          { listWidth: 'wide', trigger: 'visual' },
        ),
      ],
    },
    {
      id: 'edge-relation',
      label: t('tools.flowchart.ribbon.grp.edgeRelation'),
      priority: 5,
      items: [
        select(
          'relation-preset',
          t('tools.flowchart.relationPreset'),
          '',
          relationOptions,
          actions.applyRelationPreset,
          'md',
          {
            display: t('tools.flowchart.relationPreset'),
            trigger: 'label',
            listWidth: 'wide',
            testId: 'flowchart-relation-preset',
          },
        ),
      ],
    },
  ];

  const viewGroups: RibbonGroup[] = [
    {
      id: 'grid',
      label: t('tools.flowchart.ribbon.grp.grid'),
      priority: 8,
      items: [],
      rows: [
        [
          item(
            'grid-snap',
            t('tools.flowchart.snapToGrid'),
            'grid',
            () => actions.setGridEnabled(!state.gridEnabled),
            { size: 'small', active: state.gridEnabled, testId: 'flowchart-grid-toggle' },
          ),
          select(
            'grid-size',
            t('tools.flowchart.gridSize'),
            String(state.gridSize),
            gridSizeOptions,
            (value) => actions.setGridSize(Number(value)),
            'xs',
            { trigger: 'label', testId: 'flowchart-grid-size' },
          ),
          select(
            'align-tolerance',
            t('tools.flowchart.alignTolerance'),
            String(state.alignTolerance),
            toleranceOptions,
            (value) => actions.setAlignTolerance(Number(value)),
            'xs',
            { trigger: 'label', testId: 'flowchart-align-tolerance' },
          ),
        ],
        [
          select(
            'grid-style',
            t('tools.flowchart.gridStyle'),
            state.gridStyle,
            gridStyleOptions,
            (value) => actions.setGridStyle(value as GridStyle),
            'xs',
            { listWidth: 'wide', trigger: 'visual', testId: 'flowchart-grid-style' },
          ),
        ],
      ],
    },
    {
      id: 'canvas',
      label: t('tools.flowchart.ribbon.grp.canvas'),
      priority: 9,
      items: [],
      rows: [
        [
          select(
            'paper-size',
            t('tools.flowchart.paperSize'),
            state.pageSizeKey,
            paperOptions,
            actions.setPaperPreset,
            'md',
            { listWidth: 'wide', trigger: 'label', testId: 'flowchart-paper-size' },
          ),
          select(
            'canvas-background',
            t('tools.flowchart.canvasBackground'),
            state.canvasBackground,
            backgroundOptions,
            actions.setCanvasBackground,
            'xs',
            { trigger: 'visual', testId: 'flowchart-canvas-bg' },
          ),
        ],
        [
          select(
            'wheel-mode',
            t('tools.flowchart.wheelMode'),
            state.wheelMode,
            wheelOptions,
            (value) => actions.setWheelMode(value as WheelMode),
            'xs',
            { trigger: 'visual', testId: 'flowchart-wheel-mode' },
          ),
          item(
            'rulers',
            t('tools.flowchart.rulers'),
            'ruler',
            () => actions.setRulersVisible(!state.rulersVisible),
            { size: 'small', active: state.rulersVisible, testId: 'flowchart-rulers-toggle' },
          ),
        ],
      ],
    },
  ];

  return [
    {
      id: 'home',
      label: t('tools.flowchart.ribbon.tab.home'),
      groups: [...homeGroups, ...connectorGroups],
    },
    {
      id: 'arrange',
      label: t('tools.flowchart.ribbon.tab.arrange'),
      groups: arrangeGroups,
    },
    {
      id: 'view',
      label: t('tools.flowchart.ribbon.tab.view'),
      groups: viewGroups,
    },
  ];
}
