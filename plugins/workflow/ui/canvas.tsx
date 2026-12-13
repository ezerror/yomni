import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type OnNodesChange,
} from "@xyflow/react";
import type {
  ConversationExecutorCatalog,
  ConversationExecutorRef,
  ModelSelection,
} from "@yomni/contracts";
import {
  Button,
  Combobox,
  Input,
  Menu,
  ModelBrandIcon,
  Select,
  Switch,
  Textarea,
  Tooltip,
  useUi,
} from "@yomni/ui";
import { MarkdownView } from "@yomni/ui/markdown";
import {
  Bot,
  Clock3,
  EllipsisVertical,
  GitBranch,
  Maximize2,
  PanelRight,
  Play,
  Plus,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from "@yomni/ui/icons";
import {
  conditionCases,
  conditionElseId,
  topologicalOrder,
  type WorkflowGraph,
  type WorkflowNode,
} from "../src/graph";
import type { NodeState } from "../src/store";
import {
  resolveWorkflowNodeSelection,
  type WorkflowModelOption,
} from "../src/model-selection";
export type { WorkflowModelOption } from "../src/model-selection";
import { WorkflowModelDefaults } from "./model-defaults";
import { ConditionSettings } from "./condition-settings";
import {
  workflowEffort,
  workflowError,
  workflowStatus,
  workflowText,
} from "./i18n";
import flowCss from "@xyflow/react/dist/style.css";
import css from "./workflow.css";
import markdownCss from "@yomni/ui/markdown.css";
import {
  FOLLOW_CLI_VALUE,
  workflowNativeValue,
  workflowNativeLabel,
} from "./model-options";

type Props = {
  graph: WorkflowGraph;
  models?: readonly WorkflowModelOption[];
  executors?: ConversationExecutorCatalog;
  selection?: ModelSelection;
  onSelectionChange?(selection: ModelSelection): void;
  fill?: boolean;
  locale?: string;
  states?: Record<string, NodeState>;
  editable: boolean;
  generating?: boolean;
  viewportHeight?: number | string;
  onChange?(graph: WorkflowGraph): void;
  onOpenConversation?(sessionId: string): void;
  onOpenSidebar?(): void;
};
type NodeKind = "agent" | "script" | "condition" | "trigger";
type CardData = {
  item: WorkflowNode;
  state?: NodeState;
  editable: boolean;
  generating?: boolean;
  modelLabel: string;
  reasoningLabel: string;
  providerLabel: string;
  executorLabel?: string;
  locale: string;
  onConfigure(): void;
  onDelete(): void;
};
type CardNode = Node<CardData, "task">;
const noModels: readonly WorkflowModelOption[] = [];
const edgeId = (source: string, target: string, when?: string) =>
  `${source}::${when ?? ""}::${target}`;
const executorKey = (reference?: ConversationExecutorRef) =>
  reference ? JSON.stringify([reference.source, reference.id]) : "default";
const animationDuration = () =>
  typeof matchMedia !== "undefined" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : 160;
const kindLabel = (kind: NodeKind, locale: string) => {
  const t = workflowText(locale);
  return {
    agent: t("Agent task", "Agent 任务"),
    script: t("Script", "脚本"),
    condition: t("Condition", "条件分支"),
    trigger: t("Manual trigger", "手动触发"),
  }[kind];
};
const KindIcon = ({ kind, size = 15 }: { kind: NodeKind; size?: number }) =>
  kind === "agent" ? (
    <Bot size={size} aria-hidden="true" />
  ) : kind === "script" ? (
    <SquareTerminal size={size} aria-hidden="true" />
  ) : kind === "trigger" ? (
    <Play size={size} aria-hidden="true" />
  ) : (
    <GitBranch size={size} aria-hidden="true" />
  );

function CanvasButton({
  label,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip content={label}>
      <Button {...props} size="icon" variant="quiet" aria-label={label}>
        {children}
      </Button>
    </Tooltip>
  );
}

function TaskCard({ data, selected }: NodeProps<CardNode>) {
  const t = workflowText(data.locale);
  const kind = data.item.kind ?? "agent";
  const state = data.state;
  const status = state?.status ?? "pending";
  const duration =
    state?.startedAt && state.finishedAt
      ? Math.max(
          0,
          Math.round(
            (Date.parse(state.finishedAt) - Date.parse(state.startedAt)) / 1000,
          ),
        )
      : undefined;
  const tokens = state?.usage
    ? state.usage.inputTokens + state.usage.outputTokens
    : undefined;
  return (
    <div
      className={`yomni-wf-node yomni-wf-kind-${kind} yomni-wf-${status}${selected ? " selected" : ""}`}
    >
      {kind !== "trigger" && (
        <Handle
          type="target"
          position={Position.Left}
          isConnectable={data.editable}
        />
      )}
      <div className="yomni-wf-node-heading">
        <span className="yomni-wf-node-type">
          <KindIcon kind={kind} />
          <strong>
            {kind === "agent"
              ? (data.executorLabel ?? data.providerLabel)
              : kindLabel(kind, data.locale)}
          </strong>
        </span>
        <span className="yomni-wf-node-head-actions">
          {!data.editable && (
            <span className="yomni-wf-node-status">
              {data.generating
                ? t("Generating", "生成中")
                : workflowStatus(status, data.locale)}
            </span>
          )}
          {data.editable && (
            <div
              className="nodrag"
              onClick={(event) => event.stopPropagation()}
            >
              <Menu
                size="compact"
                label={t("Node actions", "节点操作")}
                items={[
                  {
                    label: t("Configure node", "配置节点"),
                    onSelect: data.onConfigure,
                  },
                  ...(kind === "trigger"
                    ? []
                    : [
                        {
                          label: t("Delete node", "删除节点"),
                          icon: Trash2,
                          onSelect: data.onDelete,
                          separatorBefore: true,
                        },
                      ]),
                ]}
                triggerContent={<EllipsisVertical size={14} />}
              />
            </div>
          )}
        </span>
      </div>
      {(kind !== "trigger" ||
        (data.item.label &&
          data.item.label !== kindLabel(kind, data.locale))) && (
        <div className="yomni-wf-node-main">
          <strong>{data.item.label || kindLabel(kind, data.locale)}</strong>
        </div>
      )}
      {data.item.description && (
        <p className="yomni-wf-node-description">{data.item.description}</p>
      )}
      {kind === "agent" && (
        <div className="yomni-wf-node-preview">
          <span>
            {data.item.prompt || t("Add a task prompt", "填写任务提示词")}
          </span>
        </div>
      )}
      {kind === "script" && (
        <div className="yomni-wf-node-preview yomni-wf-node-command">
          <code>
            {[
              data.item.script?.executable || t("Choose a program", "选择程序"),
              ...(data.item.script?.args ?? []),
            ].join(" ")}
          </code>
        </div>
      )}
      {kind === "condition" ? (
        <div className="yomni-wf-branches">
          {conditionCases(data.item.condition).map((entry, index) => (
            <div key={entry.id} className="yomni-wf-branch-row">
              <span>
                {index === 0 ? "IF" : `ELIF ${index}`}
                <small>{entry.value || t("Configure rule", "配置条件")}</small>
              </span>
              <Handle
                id={entry.id}
                type="source"
                position={Position.Right}
                isConnectable={data.editable}
              />
            </div>
          ))}
          <div className="yomni-wf-branch-row">
            <span>ELSE</span>
            <Handle
              id={conditionElseId(data.item.condition)}
              type="source"
              position={Position.Right}
              isConnectable={data.editable}
            />
          </div>
        </div>
      ) : (
        <Handle
          type="source"
          position={Position.Right}
          isConnectable={data.editable}
        />
      )}
      {(kind === "agent" ||
        kind === "trigger" ||
        duration !== undefined ||
        tokens !== undefined) && (
        <div className="yomni-wf-node-footer">
          {(kind === "agent" || kind === "trigger") && (
            <Tooltip
              content={`${data.item.executor ? `${t("Fallback model", "后备模型")}: ` : ""}${data.providerLabel} · ${data.modelLabel}${data.reasoningLabel ? ` · ${data.reasoningLabel}` : ""}`}
            >
              <span className="yomni-wf-node-model">
                <ModelBrandIcon model={data.modelLabel} size={12} />
                {data.item.executor
                  ? t("Agent model", "智能体模型")
                  : data.modelLabel}
              </span>
            </Tooltip>
          )}
          <span className="yomni-wf-node-stats">
            {!data.item.executor && data.reasoningLabel && (
              <span>{data.reasoningLabel}</span>
            )}
            {tokens !== undefined && (
              <span>
                {state?.usage?.source === "estimate" ? "≈" : ""}
                {tokens.toLocaleString()} {t("tokens", "Token")}
              </span>
            )}
            {duration !== undefined && (
              <span>
                <Clock3 size={11} />
                {duration} {t("s", "秒")}
              </span>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
const nodeTypes = { task: TaskCard };

function CanvasContent({
  graph,
  models = noModels,
  executors,
  selection,
  locale: localeProp,
  states,
  editable,
  generating,
  viewportHeight,
  onSelectionChange,
  fill,
  onChange,
  onOpenConversation,
  onOpenSidebar,
}: Props) {
  const ui = useUi();
  const locale = localeProp ?? ui.locale;
  const t = workflowText(locale);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const editorRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const { fitView, zoomIn, zoomOut, screenToFlowPosition } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const catalog: {
    kind: Exclude<NodeKind, "trigger">;
    title: string;
    description: string;
  }[] = [
    {
      kind: "agent",
      title: t("Agent task", "Agent 任务"),
      description: t("Run a task with an agent", "使用智能体执行任务"),
    },
    {
      kind: "script",
      title: t("Script", "脚本"),
      description: t("Run a program in the project", "在项目中运行程序"),
    },
    {
      kind: "condition",
      title: t("Condition", "条件分支"),
      description: t(
        "Choose a path from a previous result",
        "根据前置结果选择路径",
      ),
    },
  ];
  const removeNode = (id: string) => {
    if (graph.nodes.find((item) => item.id === id)?.kind === "trigger") return;
    onChange?.({
      ...graph,
      nodes: graph.nodes.filter((item) => item.id !== id),
      edges: graph.edges.filter(
        (edge) => edge.source !== id && edge.target !== id,
      ),
    });
    setSelectedNode(null);
  };
  const graphNodes = useMemo<CardNode[]>(
    () =>
      graph.nodes.map((item) => {
        let resolved = selection;
        if (selection && (!item.kind || item.kind === "agent")) {
          try {
            resolved = resolveWorkflowNodeSelection(selection, item, models);
          } catch {
            resolved = undefined;
          }
        }
        const profile = models.find(
          (option) => option.profileId === resolved?.profileId,
        );
        const reasoningLabel = !resolved
          ? t("Unavailable", "不可用")
          : profile?.cliReasoningOptions !== undefined
            ? workflowNativeLabel(
                resolved.cliReasoning,
                profile.cliReasoningOptions[resolved.model] ?? [],
                locale,
              )
            : workflowEffort(resolved.reasoningEffort, locale);
        return {
          id: item.id,
          type: "task",
          position: item.position,
          data: {
            item,
            state: states?.[item.id],
            editable,
            generating,
            locale,
            reasoningLabel,
            modelLabel:
              resolved?.model ||
              item.model ||
              selection?.model ||
              t("Workflow model", "工作流模型"),
            providerLabel:
              models.find(
                (profile) =>
                  profile.profileId ===
                  (item.profileId || selection?.profileId),
              )?.name || t("Agent", "智能体"),
            executorLabel: item.executor
              ? (executors?.items.find(
                  (entry) =>
                    executorKey(entry.reference) === executorKey(item.executor),
                )?.name ?? t("Agent unavailable", "智能体不可用"))
              : undefined,
            onConfigure: () => {
              setSelectedNode(item.id);
              setSelectedEdge(null);
            },
            onDelete: () => removeNode(item.id),
          },
          draggable: editable,
          selected: selectedNode === item.id,
        };
      }),
    [
      graph,
      models,
      executors,
      selection,
      states,
      editable,
      generating,
      locale,
      selectedNode,
      onChange,
    ],
  );
  const [nodes, setNodes] = useState<CardNode[]>(graphNodes);
  useEffect(() => setNodes(graphNodes), [graphNodes]);
  useEffect(() => {
    if (
      (selectedNode || selectedEdge) &&
      matchMedia("(max-width: 720px)").matches
    )
      editorRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedNode, selectedEdge]);
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => ({
        id: edgeId(edge.source, edge.target, edge.when),
        source: edge.source,
        target: edge.target,
        ...(edge.when ? { sourceHandle: edge.when } : {}),
        type: "default",
        label: edge.delayMs
          ? `${edge.delayMs / 1000} ${t("s", "秒")}`
          : undefined,
        selected: selectedEdge === edgeId(edge.source, edge.target, edge.when),
        markerEnd: { type: MarkerType.ArrowClosed },
      })),
    [graph.edges, selectedEdge, locale],
  );
  const node = graph.nodes.find((item) => item.id === selectedNode);
  const edge = graph.edges.find(
    (item) => edgeId(item.source, item.target, item.when) === selectedEdge,
  );
  const selectedProfile = models.find(
    (item) => item.profileId === (node?.profileId || selection?.profileId),
  );
  const selectedModel = node?.model || selection?.model;
  const selectedEfforts = selectedModel
    ? (selectedProfile?.efforts?.[selectedModel] ?? [])
    : [];
  const cliModel = selectedProfile?.cliReasoningOptions !== undefined;
  const cliOptions = selectedModel
    ? (selectedProfile?.cliReasoningOptions?.[selectedModel] ?? [])
    : [];
  let resolvedSelection: ModelSelection | undefined;
  let inheritedSelection: ModelSelection | undefined;
  if (node && selection && (!node.kind || node.kind === "agent")) {
    try {
      resolvedSelection = resolveWorkflowNodeSelection(selection, node, models);
      inheritedSelection = resolveWorkflowNodeSelection(
        selection,
        { ...node, reasoningEffort: undefined, cliReasoning: undefined },
        models,
      );
    } catch {
      /* Unavailable model choices remain visible for correction. */
    }
  }
  const sourceNode = graph.nodes.find((item) => item.id === edge?.source);
  const updateNode = (id: string, patch: Partial<WorkflowNode>) =>
    onChange?.({
      ...graph,
      nodes: graph.nodes.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      ),
    });
  const updateNodeModel = (patch: Partial<WorkflowNode>) => {
    if (!node) return;
    let next = { ...node, ...patch };
    const nextProfile = models.find(
      (item) => item.profileId === (next.profileId || selection?.profileId),
    );
    const switchingToCli =
      !cliModel && nextProfile?.cliReasoningOptions !== undefined;
    if (switchingToCli) {
      patch.reasoningEffort = undefined;
      patch.cliReasoning = undefined;
      next = { ...node, ...patch };
    }
    if (selection) {
      try {
        const resolved = resolveWorkflowNodeSelection(selection, next, models);
        const profile = models.find(
          (item) => item.profileId === resolved.profileId,
        );
        if (profile?.cliReasoningOptions !== undefined) {
          patch.reasoningEffort = undefined;
          if (!switchingToCli && node.cliReasoning !== undefined)
            patch.cliReasoning = resolved.cliReasoning ?? "";
        } else {
          patch.cliReasoning = undefined;
          if (node.reasoningEffort !== undefined)
            patch.reasoningEffort = resolved.reasoningEffort;
        }
      } catch (cause) {
        setMessage(workflowError(cause, locale));
      }
    }
    updateNode(node.id, patch);
  };
  const updateExecutor = (reference?: ConversationExecutorRef) => {
    if (!node) return;
    onChange?.({
      ...graph,
      nodes: graph.nodes.map((item) =>
        item.id === node.id ? { ...item, executor: reference } : item,
      ),
    });
  };
  useEffect(() => {
    if (!viewportRef.current || !nodesInitialized) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      // XYFlow commits its own ResizeObserver measurement on the next frame.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(
          () =>
            void fitView({
              padding: 0.12,
              maxZoom: 1,
              duration: animationDuration(),
            }),
        );
      });
    });
    observer.observe(viewportRef.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [fitView, viewportHeight, nodesInitialized]);
  const onNodesChange: OnNodesChange<CardNode> = useCallback(
    (changes) =>
      setNodes((current) =>
        applyNodeChanges(
          changes.filter((change) => change.type !== "remove"),
          current,
        ),
      ),
    [],
  );
  const connect = (connection: Connection) => {
    if (!editable || !connection.source || !connection.target) return;
    try {
      if (graph.edges.length >= 100) {
        setMessage(
          t(
            "A workflow can have up to 100 connections.",
            "工作流最多可有 100 条连线。",
          ),
        );
        return;
      }
      const target = graph.nodes.find((item) => item.id === connection.target);
      const source = graph.nodes.find((item) => item.id === connection.source);
      if (
        !source ||
        !target ||
        source.id === target.id ||
        target.kind === "trigger"
      )
        throw new Error("Invalid connection");
      if (
        target.kind === "condition" &&
        graph.edges.some((item) => item.target === target.id)
      ) {
        setMessage(
          t(
            "A condition accepts one previous task.",
            "条件节点只能连接一个前置任务。",
          ),
        );
        return;
      }
      const used = graph.edges
        .filter((item) => item.source === source.id)
        .map((item) => item.when);
      const branches =
        source.kind === "condition"
          ? [
              ...conditionCases(source.condition).map((item) => item.id),
              conditionElseId(source.condition),
            ]
          : [];
      const when =
        source.kind === "condition"
          ? connection.sourceHandle ||
            branches.find((item) => !used.includes(item))
          : undefined;
      if (
        source.kind === "condition" &&
        (!when || !branches.includes(when) || used.includes(when))
      ) {
        setMessage(
          t(
            "This branch is already connected. Choose another outlet.",
            "此分支已连接，请选择其他出口。",
          ),
        );
        return;
      }
      if (
        graph.edges.some(
          (item) =>
            item.source === source.id &&
            item.target === target.id &&
            item.when === when,
        )
      )
        return;
      const next = {
        ...graph,
        edges: [
          ...graph.edges,
          {
            source: source.id,
            target: target.id,
            delayMs: 0,
            ...(when ? { when } : {}),
          },
        ],
      };
      topologicalOrder(next);
      onChange?.(next);
      setMessage("");
    } catch {
      setMessage(
        t(
          "Choose different tasks and avoid circular connections.",
          "请选择不同的任务，并避免循环依赖。",
        ),
      );
    }
  };
  const addNode = (
    kind: Exclude<NodeKind, "trigger">,
    position?: { x: number; y: number },
  ) => {
    if (graph.nodes.filter((item) => item.kind !== "trigger").length >= 30) {
      setMessage(
        t("A workflow can have up to 30 tasks.", "工作流最多可有 30 个任务。"),
      );
      return;
    }
    const id = `node-${crypto.randomUUID()}`;
    onChange?.({
      ...graph,
      nodes: [
        ...graph.nodes,
        {
          id,
          label: kindLabel(kind, locale),
          kind,
          prompt: "",
          description: "",
          ...(kind === "script"
            ? { script: { executable: "", args: [], timeoutMs: 300_000 } }
            : {}),
          ...(kind === "condition"
            ? {
                condition: {
                  cases: [
                    {
                      id: "case-1",
                      field: "output" as const,
                      operator: "contains" as const,
                      value: "",
                    },
                  ],
                },
              }
            : {}),
          position: position ?? {
            x: Math.max(0, ...graph.nodes.map((item) => item.position.x)) + 320,
            y: 80,
          },
        },
      ],
    });
    setSelectedNode(id);
    setSelectedEdge(null);
    setCatalogOpen(false);
  };
  const nodeKind = node?.kind ?? "agent";
  const executorValue = executorKey(node?.executor);
  const executorOptions = [
    { value: "default", label: t("Default agent", "默认智能体") },
    ...(executors?.items ?? [])
      .filter((item) => item.kind !== "default")
      .map((item) => ({
        value: executorKey(item.reference),
        label: item.name,
      })),
    ...(node?.executor &&
    !executors?.items.some(
      (item) => executorKey(item.reference) === executorValue,
    )
      ? [
          {
            value: executorValue,
            label: t("Selected agent unavailable", "所选智能体不可用"),
            disabled: true,
          },
        ]
      : []),
  ];
  return (
    <div
      className={`yomni-wf${fill ? " yomni-wf-fill" : ""}`}
      role="group"
      aria-label={graph.title || t("Workflow canvas", "工作流画布")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          setCatalogOpen(false);
          setSelectedNode(null);
          setSelectedEdge(null);
        }
      }}
    >
      <style>{flowCss + "\n" + markdownCss + "\n" + css}</style>
      <div className={`yomni-wf-body${node || edge ? " has-inspector" : ""}`}>
        <div
          ref={viewportRef}
          className="yomni-wf-viewport"
          style={{
            height: viewportHeight ?? (graph.nodes.length <= 3 ? 340 : 440),
          }}
          onDragOver={(event) => {
            if (
              editable &&
              event.dataTransfer.types.includes(
                "application/yomni-workflow-node",
              )
            )
              event.preventDefault();
          }}
          onDrop={(event) => {
            const kind = event.dataTransfer.getData(
              "application/yomni-workflow-node",
            );
            if (!editable || !catalog.some((item) => item.kind === kind))
              return;
            event.preventDefault();
            addNode(
              kind as Exclude<NodeKind, "trigger">,
              screenToFlowPosition({ x: event.clientX, y: event.clientY }),
            );
          }}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStop={(_, moved) =>
              updateNode(moved.id, {
                position: {
                  x: Math.round(moved.position.x),
                  y: Math.round(moved.position.y),
                },
              })
            }
            onNodeClick={(_, clicked) => {
              setSelectedNode(clicked.id);
              setSelectedEdge(null);
            }}
            onEdgeClick={(_, clicked) => {
              setSelectedEdge(clicked.id);
              setSelectedNode(null);
            }}
            onPaneClick={() => {
              setSelectedNode(null);
              setSelectedEdge(null);
            }}
            onConnect={connect}
            nodesConnectable={editable}
            nodesDraggable={editable}
            deleteKeyCode={null}
            elementsSelectable
            fitView
            fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
            minZoom={0.25}
            maxZoom={1.8}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
          </ReactFlow>
          {(editable || onOpenSidebar) && (
            <div className="yomni-wf-canvas-actions">
              {editable && (
                <CanvasButton
                  label={t("Add node", "添加节点")}
                  aria-expanded={catalogOpen}
                  onClick={() => setCatalogOpen((open) => !open)}
                >
                  <Plus size={16} />
                </CanvasButton>
              )}
              {onOpenSidebar && (
                <CanvasButton
                  label={t("Open workflow panel", "打开工作流画布")}
                  onClick={onOpenSidebar}
                >
                  <PanelRight size={16} />
                </CanvasButton>
              )}
            </div>
          )}
          {editable && catalogOpen && (
            <div
              className="yomni-wf-catalog nodrag"
              role="dialog"
              aria-label={t("Node library", "节点库")}
            >
              <div className="yomni-wf-catalog-heading">
                <strong>{t("Add node", "添加节点")}</strong>
                <CanvasButton
                  label={t("Close node library", "关闭节点库")}
                  onClick={() => setCatalogOpen(false)}
                >
                  <X size={15} />
                </CanvasButton>
              </div>
              <Input
                label={t("Search nodes", "搜索节点")}
                hideLabel
                placeholder={t("Search nodes", "搜索节点")}
                leftIcon={<Search size={14} />}
                value={catalogQuery}
                onChange={setCatalogQuery}
              />
              <div className="yomni-wf-catalog-list">
                {catalog
                  .filter((item) =>
                    `${item.title} ${item.description}`
                      .toLowerCase()
                      .includes(catalogQuery.trim().toLowerCase()),
                  )
                  .map((item) => (
                    <Button
                      key={item.kind}
                      variant="quiet"
                      className="yomni-wf-catalog-item"
                      draggable
                      onDragStart={(event) =>
                        event.dataTransfer.setData(
                          "application/yomni-workflow-node",
                          item.kind,
                        )
                      }
                      onClick={() => addNode(item.kind)}
                    >
                      <KindIcon kind={item.kind} />
                      <span>
                        <strong>{item.title}</strong>
                        <small>{item.description}</small>
                      </span>
                    </Button>
                  ))}
              </div>
            </div>
          )}
          <div className="yomni-wf-canvas-zoom">
            <CanvasButton
              label={t("Zoom in", "放大画布")}
              onClick={() => void zoomIn({ duration: animationDuration() })}
            >
              <Plus size={15} />
            </CanvasButton>
            <CanvasButton
              label={t("Zoom out", "缩小画布")}
              onClick={() => void zoomOut({ duration: animationDuration() })}
            >
              −
            </CanvasButton>
            <CanvasButton
              label={t("Fit canvas", "适应画布")}
              onClick={() =>
                void fitView({
                  padding: 0.16,
                  maxZoom: 1,
                  duration: animationDuration(),
                })
              }
            >
              <Maximize2 size={15} />
            </CanvasButton>
          </div>
          {message && (
            <div className="yomni-wf-canvas-message" role="status">
              {message}
            </div>
          )}
        </div>
        {(node || edge) && (
          <aside
            ref={editorRef}
            className="yomni-wf-editor"
            style={{
              maxHeight:
                viewportHeight === "100%"
                  ? "100%"
                  : (viewportHeight ?? (graph.nodes.length <= 3 ? 340 : 440)),
            }}
            aria-label={t("Node settings", "节点设置")}
          >
            <div className="yomni-wf-editor-heading">
              <div className="yomni-wf-editor-title">
                {node && <KindIcon kind={nodeKind} />}
                <strong>
                  {node?.label || (edge ? t("Connection", "依赖连线") : "")}
                </strong>
              </div>
              <CanvasButton
                label={t("Close details", "关闭详情")}
                onClick={() => {
                  setSelectedNode(null);
                  setSelectedEdge(null);
                }}
              >
                <X size={15} />
              </CanvasButton>
            </div>
            <div className="yomni-wf-editor-content">
              {node &&
                (editable ? (
                  <>
                    <Input
                      label={t("Node name", "节点名称")}
                      value={node.label}
                      onChange={(label) => updateNode(node.id, { label })}
                    />
                    {nodeKind === "trigger" ? (
                      <>
                        <Select
                          label={t("Trigger", "触发方式")}
                          value="manual"
                          options={[
                            {
                              value: "manual",
                              label: t("Manual execution", "手动执行"),
                            },
                          ]}
                        />
                        {selection && onSelectionChange && (
                          <WorkflowModelDefaults
                            selection={selection}
                            models={models}
                            locale={locale}
                            onChange={onSelectionChange}
                          />
                        )}
                      </>
                    ) : nodeKind === "condition" ? (
                      <ConditionSettings
                        node={node}
                        graph={graph}
                        state={states?.[node.id]}
                        locale={locale}
                        onChange={onChange ?? (() => {})}
                        onMessage={setMessage}
                      />
                    ) : nodeKind === "script" ? (
                      <div className="yomni-wf-script-settings">
                        <Input
                          label={t("Program", "程序")}
                          value={node.script?.executable ?? ""}
                          onChange={(executable) =>
                            updateNode(node.id, {
                              script: {
                                executable,
                                args: node.script?.args ?? [],
                                timeoutMs: node.script?.timeoutMs ?? 300_000,
                                continueOnNonZero:
                                  node.script?.continueOnNonZero,
                              },
                            })
                          }
                        />
                        <Textarea
                          label={t(
                            "Arguments (one per line)",
                            "参数（每行一个）",
                          )}
                          value={node.script?.args.join("\n") ?? ""}
                          onChange={(event) =>
                            updateNode(node.id, {
                              script: {
                                executable: node.script?.executable ?? "",
                                args: event.target.value
                                  ? event.target.value.split("\n")
                                  : [],
                                timeoutMs: node.script?.timeoutMs ?? 300_000,
                                continueOnNonZero:
                                  node.script?.continueOnNonZero,
                              },
                            })
                          }
                          rows={4}
                        />
                        <Input
                          label={t("Timeout (seconds)", "超时（秒）")}
                          type="number"
                          min="1"
                          max="1800"
                          value={String(
                            (node.script?.timeoutMs ?? 300_000) / 1000,
                          )}
                          onChange={(value) =>
                            updateNode(node.id, {
                              script: {
                                executable: node.script?.executable ?? "",
                                args: node.script?.args ?? [],
                                timeoutMs: Math.max(
                                  1000,
                                  Math.min(
                                    1_800_000,
                                    Math.round(Number(value) * 1000) || 1000,
                                  ),
                                ),
                                continueOnNonZero:
                                  node.script?.continueOnNonZero,
                              },
                            })
                          }
                        />
                        <Switch
                          showLabel
                          label={t(
                            "Continue on nonzero exit",
                            "非零退出码后继续",
                          )}
                          checked={node.script?.continueOnNonZero === true}
                          onCheckedChange={(continueOnNonZero) =>
                            updateNode(node.id, {
                              script: {
                                executable: node.script?.executable ?? "",
                                args: node.script?.args ?? [],
                                timeoutMs: node.script?.timeoutMs ?? 300_000,
                                continueOnNonZero,
                              },
                            })
                          }
                        />
                      </div>
                    ) : (
                      <>
                        <Tooltip
                          content={t(
                            "The selected agent's configured model takes precedence over the fallback model.",
                            "所选智能体配置的模型优先于后备模型。",
                          )}
                        >
                          <div>
                            <Combobox
                              size="small"
                              label={t("Agent", "智能体")}
                              value={executorValue}
                              options={executorOptions}
                              filter={(option, query) =>
                                option.label
                                  .toLowerCase()
                                  .includes(query.toLowerCase())
                              }
                              onValueChange={(value) =>
                                updateExecutor(
                                  executors?.items.find(
                                    (item) =>
                                      executorKey(item.reference) === value,
                                  )?.reference,
                                )
                              }
                            />
                          </div>
                        </Tooltip>
                        <Textarea
                          label={t("Prompt", "提示词")}
                          value={node.prompt}
                          onChange={(event) =>
                            updateNode(node.id, { prompt: event.target.value })
                          }
                          rows={6}
                        />
                        {executors?.unavailable.length ? (
                          <p className="yomni-wf-editor-error" role="status">
                            {t(
                              "Some agents could not be loaded. Refresh or enable their source plugins.",
                              "部分智能体未能加载，请刷新或启用来源插件。",
                            )}
                          </p>
                        ) : null}
                        <label className="yomni-wf-field">
                          <span>
                            {node.executor
                              ? t("Fallback configuration", "后备模型配置")
                              : t("Model configuration", "模型配置")}
                          </span>
                          <Select
                            label={t(
                              "Node model configuration",
                              "节点模型配置",
                            )}
                            value={node.profileId || "inherit"}
                            disabled={!models.length}
                            onValueChange={(value) => {
                              const profileId =
                                value === "inherit" ? undefined : value;
                              const profile = models.find(
                                (item) =>
                                  item.profileId ===
                                  (profileId || selection?.profileId),
                              );
                              updateNodeModel({
                                profileId,
                                model: profile?.models.includes(
                                  selection?.model ?? "",
                                )
                                  ? undefined
                                  : profile?.models[0],
                              });
                            }}
                            options={[
                              {
                                value: "inherit",
                                label: t(
                                  "Use workflow configuration",
                                  "使用工作流配置",
                                ),
                              },
                              ...models.map((item) => ({
                                value: item.profileId,
                                label: item.name,
                              })),
                              ...(node.profileId &&
                              !models.some(
                                (item) => item.profileId === node.profileId,
                              )
                                ? [
                                    {
                                      value: node.profileId,
                                      label: t(
                                        "Configuration unavailable",
                                        "配置不可用",
                                      ),
                                      disabled: true,
                                    },
                                  ]
                                : []),
                            ]}
                          />
                        </label>
                        <label className="yomni-wf-field">
                          <span>
                            {node.executor
                              ? t("Fallback model", "后备模型")
                              : t("Model", "模型")}
                          </span>
                          <Select
                            label={t("Node model", "节点模型")}
                            value={node.model || "inherit"}
                            disabled={!selectedProfile}
                            onValueChange={(value) =>
                              updateNodeModel({
                                model: value === "inherit" ? undefined : value,
                              })
                            }
                            options={[
                              {
                                value: "inherit",
                                label: t(
                                  "Use workflow model",
                                  "使用工作流模型",
                                ),
                              },
                              ...(selectedProfile?.models ?? []).map(
                                (item) => ({ value: item, label: item }),
                              ),
                              ...(node.model &&
                              !selectedProfile?.models.includes(node.model)
                                ? [
                                    {
                                      value: node.model,
                                      label: t(
                                        "Model unavailable",
                                        "模型不可用",
                                      ),
                                      disabled: true,
                                    },
                                  ]
                                : []),
                            ]}
                          />
                        </label>
                        <label className="yomni-wf-field">
                          <span>{t("Reasoning effort", "思考等级")}</span>
                          {cliModel ? (
                            <Select
                              label={t("Node reasoning effort", "节点思考等级")}
                              value={
                                node.cliReasoning === undefined
                                  ? "inherit"
                                  : workflowNativeValue(
                                      resolvedSelection?.cliReasoning,
                                    )
                              }
                              options={[
                                {
                                  value: "inherit",
                                  label: `${t("Use workflow effort", "使用工作流等级")} (${workflowNativeLabel(inheritedSelection?.cliReasoning, cliOptions, locale)})`,
                                },
                                {
                                  value: FOLLOW_CLI_VALUE,
                                  label: workflowNativeLabel(
                                    undefined,
                                    [],
                                    locale,
                                  ),
                                },
                                ...cliOptions.map((option) => ({
                                  value: workflowNativeValue(option.id),
                                  label: option.label,
                                })),
                              ]}
                              onValueChange={(value) =>
                                updateNode(node.id, {
                                  reasoningEffort: undefined,
                                  cliReasoning:
                                    value === "inherit"
                                      ? undefined
                                      : value === FOLLOW_CLI_VALUE
                                        ? ""
                                        : cliOptions.find(
                                            (option) =>
                                              workflowNativeValue(option.id) ===
                                              value,
                                          )?.id,
                                })
                              }
                            />
                          ) : (
                            <Select
                              label={t("Node reasoning effort", "节点思考等级")}
                              value={
                                node.reasoningEffort === undefined
                                  ? "inherit"
                                  : (resolvedSelection?.reasoningEffort ??
                                    node.reasoningEffort)
                              }
                              disabled={!selectedEfforts.length}
                              options={[
                                {
                                  value: "inherit",
                                  label: `${t("Use workflow effort", "使用工作流等级")}${inheritedSelection ? ` (${workflowEffort(inheritedSelection.reasoningEffort, locale)})` : ""}`,
                                },
                                ...selectedEfforts.map((value) => ({
                                  value,
                                  label: workflowEffort(value, locale),
                                })),
                              ]}
                              onValueChange={(value) =>
                                updateNode(node.id, {
                                  reasoningEffort:
                                    value === "inherit"
                                      ? undefined
                                      : (value as ModelSelection["reasoningEffort"]),
                                })
                              }
                            />
                          )}
                        </label>
                        <Textarea
                          label={t("Instructions", "指令")}
                          value={node.instructions ?? ""}
                          onChange={(event) =>
                            updateNode(node.id, {
                              instructions: event.target.value || undefined,
                            })
                          }
                          rows={3}
                        />
                      </>
                    )}
                    {nodeKind !== "trigger" && nodeKind !== "condition" && (
                      <Input
                        label={t("Description", "描述")}
                        value={node.description}
                        onChange={(description) =>
                          updateNode(node.id, { description })
                        }
                      />
                    )}
                    {nodeKind !== "trigger" && (
                      <Button
                        size="small"
                        variant="quiet"
                        onClick={() => removeNode(node.id)}
                      >
                        <Trash2 size={14} />
                        {t("Delete node", "删除节点")}
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <span
                      className={`yomni-wf-state-line yomni-wf-state-${states?.[node.id]?.status ?? "pending"}`}
                    >
                      {generating
                        ? t("Generating", "生成中")
                        : workflowStatus(
                            states?.[node.id]?.status ?? "pending",
                            locale,
                          )}
                    </span>
                    {states?.[node.id]?.error && (
                      <p className="yomni-wf-editor-error" role="alert">
                        {nodeKind === "script"
                          ? t(
                              "The script did not finish. Check its program, arguments and output before resuming.",
                              "脚本未完成，请检查程序、参数和输出后续跑。",
                            )
                          : /executor|智能体|model|profile|模型|配置/i.test(
                                states[node.id]!.error ?? "",
                              )
                            ? workflowError(states[node.id]!.error, locale)
                            : states[node.id]?.sessionId
                              ? t(
                                  "The task did not finish. Open its conversation to review and resume.",
                                  "任务未完成，请打开执行对话检查后续跑。",
                                )
                              : t(
                                  "Return to the workflow, choose an available agent and model, then run it again.",
                                  "请返回工作流，选择可用的智能体和模型后重新执行。",
                                )}
                      </p>
                    )}
                    {states?.[node.id]?.handoff && nodeKind !== "condition" && (
                      <section className="yomni-wf-editor-section">
                        <h3>{t("Result", "运行结果")}</h3>
                        {nodeKind === "script" ? (
                          <pre>{states[node.id]!.handoff}</pre>
                        ) : (
                          <MarkdownView>
                            {states[node.id]!.handoff!}
                          </MarkdownView>
                        )}
                      </section>
                    )}
                    {node.description && <p>{node.description}</p>}
                    {nodeKind === "agent" && (
                      <section className="yomni-wf-editor-section">
                        <h3>{t("Prompt", "提示词")}</h3>
                        <p>{node.prompt}</p>
                      </section>
                    )}
                    {nodeKind === "script" && (
                      <section className="yomni-wf-editor-section">
                        <h3>{t("Command", "执行命令")}</h3>
                        <code>
                          {node.script?.executable}{" "}
                          {node.script?.args.join(" ")}
                        </code>
                        {states?.[node.id]?.exitCode !== undefined && (
                          <small>
                            {t("Exit code", "退出码")}:{" "}
                            {states[node.id]!.exitCode}
                          </small>
                        )}
                      </section>
                    )}
                    {nodeKind === "condition" && (
                      <ConditionSettings
                        node={node}
                        graph={graph}
                        state={states?.[node.id]}
                        locale={locale}
                        readOnly
                        onChange={() => {}}
                        onMessage={setMessage}
                      />
                    )}
                  </>
                ))}
              {edge &&
                (editable ? (
                  <>
                    {sourceNode?.kind === "condition" && (
                      <label className="yomni-wf-field">
                        <span>{t("Branch", "分支")}</span>
                        <Select
                          label={t("Branch", "分支")}
                          value={
                            edge.when || conditionElseId(sourceNode.condition)
                          }
                          options={[
                            ...conditionCases(sourceNode.condition).map(
                              (item, index) => ({
                                value: item.id,
                                label: index === 0 ? "IF" : `ELIF ${index}`,
                              }),
                            ),
                            {
                              value: conditionElseId(sourceNode.condition),
                              label: "ELSE",
                            },
                          ]}
                          onValueChange={(when) => {
                            if (
                              graph.edges.some(
                                (item) =>
                                  item !== edge &&
                                  item.source === edge.source &&
                                  item.when === when,
                              )
                            ) {
                              setMessage(
                                t(
                                  "This branch is already connected.",
                                  "此分支已连接。",
                                ),
                              );
                              return;
                            }
                            onChange?.({
                              ...graph,
                              edges: graph.edges.map((item) =>
                                item === edge ? { ...item, when } : item,
                              ),
                            });
                          }}
                        />
                      </label>
                    )}
                    <Input
                      label={t("Delay (seconds)", "延时（秒）")}
                      type="number"
                      min="0"
                      value={String(edge.delayMs / 1000)}
                      onChange={(value) =>
                        onChange?.({
                          ...graph,
                          edges: graph.edges.map((item) =>
                            item === edge
                              ? {
                                  ...item,
                                  delayMs: Math.max(
                                    0,
                                    Math.round(Number(value) * 1000) || 0,
                                  ),
                                }
                              : item,
                          ),
                        })
                      }
                    />
                    <Button
                      size="small"
                      variant="quiet"
                      onClick={() => {
                        onChange?.({
                          ...graph,
                          edges: graph.edges.filter((item) => item !== edge),
                        });
                        setSelectedEdge(null);
                      }}
                    >
                      {t("Delete connection", "删除连线")}
                    </Button>
                  </>
                ) : (
                  <span>
                    {edge.delayMs
                      ? `${t("Delay (seconds)", "延时（秒）")}: ${edge.delayMs / 1000}`
                      : t("Run after the previous task", "前置任务完成后执行")}
                  </span>
                ))}
            </div>
            {node &&
              !editable &&
              states?.[node.id]?.sessionId &&
              onOpenConversation && (
                <div className="yomni-wf-editor-footer">
                  <Button
                    size="small"
                    variant="outline"
                    onClick={() =>
                      onOpenConversation(states[node.id]!.sessionId!)
                    }
                  >
                    {t("Open conversation", "打开执行对话")}
                  </Button>
                </div>
              )}
          </aside>
        )}
      </div>
    </div>
  );
}

export function WorkflowCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <CanvasContent {...props} />
    </ReactFlowProvider>
  );
}
