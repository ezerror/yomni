"use client";
import {
  createContext,
  forwardRef,
  useContext,
  type ReactNode,
  type SVGProps,
} from "react";
import {
  AlertCircle as AlertCircleGlyph,
  AlertTriangle as AlertTriangleGlyph,
  Archive as ArchiveGlyph,
  ArchiveRestore as ArchiveRestoreGlyph,
  ArrowDownUp as ArrowDownUpGlyph,
  ArrowLeft as ArrowLeftGlyph,
  ArrowLeftRight as ArrowLeftRightGlyph,
  ArrowRight as ArrowRightGlyph,
  ArrowUp as ArrowUpGlyph,
  ArrowUpRight as ArrowUpRightGlyph,
  AtSign as AtSignGlyph,
  BarChart3 as BarChart3Glyph,
  Bell as BellGlyph,
  BellOff as BellOffGlyph,
  Blocks as BlocksGlyph,
  BookOpen as BookOpenGlyph,
  Bookmark as BookmarkGlyph,
  BookmarkCheck as BookmarkCheckGlyph,
  Bot as BotGlyph,
  Box as BoxGlyph,
  Braces as BracesGlyph,
  Brain as BrainGlyph,
  Building2 as Building2Glyph,
  CalendarDays as CalendarDaysGlyph,
  Camera as CameraGlyph,
  Check as CheckGlyph,
  CheckCheck as CheckCheckGlyph,
  CheckCircle2 as CheckCircle2Glyph,
  ChevronDown as ChevronDownGlyph,
  ChevronLeft as ChevronLeftGlyph,
  ChevronRight as ChevronRightGlyph,
  ChevronUp as ChevronUpGlyph,
  ChevronsUpDown as ChevronsUpDownGlyph,
  Circle as CircleGlyph,
  CircleAlert as CircleAlertGlyph,
  CircleCheck as CircleCheckGlyph,
  CircleDot as CircleDotGlyph,
  CircleHelp as CircleHelpGlyph,
  CircleUserRound as CircleUserRoundGlyph,
  Clock as ClockGlyph,
  Clock3 as Clock3Glyph,
  Code2 as Code2Glyph,
  Coffee as CoffeeGlyph,
  Columns2 as Columns2Glyph,
  Command as CommandGlyph,
  Compass as CompassGlyph,
  Cookie as CookieGlyph,
  Copy as CopyGlyph,
  CornerDownLeft as CornerDownLeftGlyph,
  CornerDownRight as CornerDownRightGlyph,
  Cpu as CpuGlyph,
  Database as DatabaseGlyph,
  Download as DownloadGlyph,
  Ellipsis as EllipsisGlyph,
  ExternalLink as ExternalLinkGlyph,
  Eye as EyeGlyph,
  EyeOff as EyeOffGlyph,
  File as FileGlyph,
  FileDiff as FileDiffGlyph,
  FileDown as FileDownGlyph,
  FilePenLine as FilePenLineGlyph,
  FileText as FileTextGlyph,
  Files as FilesGlyph,
  Fingerprint as FingerprintGlyph,
  Folder as FolderGlyph,
  FolderOpen as FolderOpenGlyph,
  FolderPlus as FolderPlusGlyph,
  Gauge as GaugeGlyph,
  GitBranch as GitBranchGlyph,
  GitFork as GitForkGlyph,
  Globe as GlobeGlyph,
  Globe2 as Globe2Glyph,
  Grip as GripGlyph,
  Hand as HandGlyph,
  Headphones as HeadphonesGlyph,
  History as HistoryGlyph,
  Home as HomeGlyph,
  IdCard as IdCardGlyph,
  Inbox as InboxGlyph,
  Info as InfoGlyph,
  KanbanSquare as KanbanSquareGlyph,
  KeyRound as KeyRoundGlyph,
  Keyboard as KeyboardGlyph,
  Languages as LanguagesGlyph,
  Layers as LayersGlyph,
  LayoutGrid as LayoutGridGlyph,
  LayoutTemplate as LayoutTemplateGlyph,
  Lightbulb as LightbulbGlyph,
  List as ListGlyph,
  ListChecks as ListChecksGlyph,
  Filter as FilterGlyph,
  ListFilter as ListFilterGlyph,
  ListPlus as ListPlusGlyph,
  ListTodo as ListTodoGlyph,
  LoaderCircle as LoaderCircleGlyph,
  Lock as LockGlyph,
  Mail as MailGlyph,
  MapPin as MapPinGlyph,
  Maximize2 as Maximize2Glyph,
  MessageCircle as MessageCircleGlyph,
  MessageCircleQuestion as MessageCircleQuestionGlyph,
  MessageSquare as MessageSquareGlyph,
  MessageSquarePlus as MessageSquarePlusGlyph,
  MessagesSquare as MessagesSquareGlyph,
  Mic as MicGlyph,
  Minimize2 as Minimize2Glyph,
  Monitor as MonitorGlyph,
  Moon as MoonGlyph,
  MoreHorizontal as MoreHorizontalGlyph,
  MousePointer2 as MousePointer2Glyph,
  MousePointerClick as MousePointerClickGlyph,
  Network as NetworkGlyph,
  NotebookTabs as NotebookTabsGlyph,
  Package as PackageGlyph,
  Palette as PaletteGlyph,
  PanelBottom as PanelBottomGlyph,
  PanelLeft as PanelLeftGlyph,
  PanelRight as PanelRightGlyph,
  PanelTop as PanelTopGlyph,
  PanelsTopLeft as PanelsTopLeftGlyph,
  Paperclip as PaperclipGlyph,
  Pencil as PencilGlyph,
  Pin as PinGlyph,
  PinOff as PinOffGlyph,
  Play as PlayGlyph,
  Plug as PlugGlyph,
  Plus as PlusGlyph,
  Power as PowerGlyph,
  Puzzle as PuzzleGlyph,
  Quote as QuoteGlyph,
  Radio as RadioGlyph,
  RefreshCw as RefreshCwGlyph,
  Repeat as RepeatGlyph,
  RotateCcw as RotateCcwGlyph,
  Rows2 as Rows2Glyph,
  ScanSearch as ScanSearchGlyph,
  Search as SearchGlyph,
  Send as SendGlyph,
  Server as ServerGlyph,
  Settings as SettingsGlyph,
  Settings2 as Settings2Glyph,
  Shield as ShieldGlyph,
  ShieldAlert as ShieldAlertGlyph,
  ShieldCheck as ShieldCheckGlyph,
  Sigma as SigmaGlyph,
  SlidersHorizontal as SlidersHorizontalGlyph,
  Sparkles as SparklesGlyph,
  Square as SquareGlyph,
  SquarePen as SquarePenGlyph,
  SquareTerminal as SquareTerminalGlyph,
  Star as StarGlyph,
  Sun as SunGlyph,
  Target as TargetGlyph,
  Terminal as TerminalGlyph,
  TerminalSquare as TerminalSquareGlyph,
  TextCursorInput as TextCursorInputGlyph,
  Timer as TimerGlyph,
  Trash2 as Trash2Glyph,
  Upload as UploadGlyph,
  UserRound as UserRoundGlyph,
  Waypoints as WaypointsGlyph,
  Workflow as WorkflowGlyph,
  Wrench as WrenchGlyph,
  X as XGlyph,
  Menu as MenuGlyph,
  Dot as DotGlyph,
  RectangleHorizontal as RectangleHorizontalGlyph,
  SquareLibrary as SquareLibraryGlyph,
  ArrowDown as ArrowDownGlyph,
  Loader as LoaderGlyph,
  Users as UsersGlyph,
  Rocket as RocketGlyph,
  Heart as HeartGlyph,
  Paintbrush as PaintbrushGlyph,
  User as UserGlyph,
  ImageIcon as ImageIconGlyph,
  Link as LinkGlyph,
  Pause as PauseGlyph,
  Pipette as PipetteGlyph,
  Scaling as ScalingGlyph,
  SkipForward as SkipForwardGlyph,
  EllipsisVertical as EllipsisVerticalGlyph,
  Calendar as CalendarGlyph,
  AlignJustify as AlignJustifyGlyph,
  LogOut as LogOutGlyph,
  PawPrint as PawPrintGlyph,
  GripVertical as GripVerticalGlyph,
  FileMinus2 as FileMinus2Glyph,
  Minus as MinusGlyph,
  Library as LibraryGlyph,
  SplitSquareHorizontal as SplitSquareHorizontalGlyph,
  ChevronsRight as ChevronsRightGlyph,
  RotateCw as RotateCwGlyph,
  PanelLeftClose as PanelLeftCloseGlyph,
  PanelLeftOpen as PanelLeftOpenGlyph,
  PanelRightClose as PanelRightCloseGlyph,
  PanelRightOpen as PanelRightOpenGlyph,
  Volume2 as Volume2Glyph,
  VolumeX as VolumeXGlyph,
  AppWindow as AppWindowGlyph,
  Scissors as ScissorsGlyph,
  Clipboard as ClipboardGlyph,
  Route as RouteGlyph,
  SquareArrowOutUpRight as SquareArrowOutUpRightGlyph,
  WholeWord as WholeWordGlyph,
  ListCollapse as ListCollapseGlyph,
  ListTree as ListTreeGlyph,
  Undo2 as Undo2Glyph,
  Redo2 as Redo2Glyph,
  Bold as BoldGlyph,
  Italic as ItalicGlyph,
  Underline as UnderlineGlyph,
  Strikethrough as StrikethroughGlyph,
  Code as CodeGlyph,
  Type as TypeGlyph,
  Heading1 as Heading1Glyph,
  Heading2 as Heading2Glyph,
  Heading3 as Heading3Glyph,
  ListOrdered as ListOrderedGlyph,
  FilePlus2 as FilePlus2Glyph,
  type LucideIcon,
} from "lucide-react";

const SelectedIconContext = createContext(false);
export function SelectedIconProvider({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return (
    <SelectedIconContext.Provider value={active}>
      {children}
    </SelectedIconContext.Provider>
  );
}
export interface AppIconProps extends SVGProps<SVGSVGElement> {
  selected?: boolean;
  size?: number | string;
  /** Legacy weight names map to strokes; selection always retains the Lucide outline. */
  weight?: "thin" | "light" | "regular" | "bold" | "fill" | "duotone";
  mirrored?: boolean;
  alt?: string;
}
export type AppIcon = ReturnType<typeof createIcon>;
// Each wrapper only configures the new component. Named imports can omit unrelated glyphs.
/* @__NO_SIDE_EFFECTS__ */
function createIcon(Glyph: LucideIcon, name: string) {
  const Icon = forwardRef<SVGSVGElement, AppIconProps>(function AppIcon(
    {
      selected,
      weight = "regular",
      size = 16,
      strokeWidth,
      mirrored,
      alt,
      fill = "none",
      style,
      ...props
    },
    ref,
  ) {
    const active = useContext(SelectedIconContext);
    const width =
      strokeWidth ??
      style?.strokeWidth ??
      (weight === "thin"
        ? 1
        : weight === "light"
          ? 1.5
          : weight === "bold"
            ? 2.5
            : 1.5);
    return (
      <Glyph
        {...props}
        ref={ref}
        size={size}
        fill={fill}
        strokeWidth={width}
        style={{
          ...style,
          strokeWidth: width,
          ...(mirrored ? { scale: "-1 1" } : {}),
        }}
        data-icon={name}
        data-icon-library="lucide"
        data-icon-weight={
          weight === "fill" || weight === "duotone" ? "regular" : weight
        }
        data-icon-selected={(selected ?? active) || undefined}
        aria-label={props["aria-label"] ?? alt}
        aria-hidden={props["aria-label"] || alt ? undefined : true}
      />
    );
  });
  Icon.displayName = name;
  return Icon;
}

export const AlertCircle = createIcon(AlertCircleGlyph, "alert-circle");
export const AlertTriangle = createIcon(AlertTriangleGlyph, "alert-triangle");
export const Archive = createIcon(ArchiveGlyph, "archive");
export const ArchiveRestore = createIcon(
  ArchiveRestoreGlyph,
  "archive-restore",
);
export const ArrowDownUp = createIcon(ArrowDownUpGlyph, "arrow-down-up");
export const ArrowLeft = createIcon(ArrowLeftGlyph, "arrow-left");
export const ArrowLeftRight = createIcon(
  ArrowLeftRightGlyph,
  "arrow-left-right",
);
export const ArrowRight = createIcon(ArrowRightGlyph, "arrow-right");
export const ArrowUp = createIcon(ArrowUpGlyph, "arrow-up");
export const ArrowUpRight = createIcon(ArrowUpRightGlyph, "arrow-up-right");
export const AtSign = createIcon(AtSignGlyph, "at-sign");
export const BarChart3 = createIcon(BarChart3Glyph, "bar-chart3");
export const Bell = createIcon(BellGlyph, "bell");
export const BellOff = createIcon(BellOffGlyph, "bell-off");
export const Blocks = createIcon(BlocksGlyph, "blocks");
export const BookOpen = createIcon(BookOpenGlyph, "book-open");
export const Bookmark = createIcon(BookmarkGlyph, "bookmark");
export const BookmarkCheck = createIcon(BookmarkCheckGlyph, "bookmark-check");
export const Bot = createIcon(BotGlyph, "bot");
export const Box = createIcon(BoxGlyph, "box");
export const Braces = createIcon(BracesGlyph, "braces");
export const Brain = createIcon(BrainGlyph, "brain");
export const Building2 = createIcon(Building2Glyph, "building2");
export const CalendarDays = createIcon(CalendarDaysGlyph, "calendar-days");
export const Camera = createIcon(CameraGlyph, "camera");
export const Check = createIcon(CheckGlyph, "check");
export const CheckCheck = createIcon(CheckCheckGlyph, "check-check");
export const CheckCircle2 = createIcon(CheckCircle2Glyph, "check-circle2");
export const ChevronDown = createIcon(ChevronDownGlyph, "chevron-down");
export const ChevronLeft = createIcon(ChevronLeftGlyph, "chevron-left");
export const ChevronRight = createIcon(ChevronRightGlyph, "chevron-right");
export const ChevronUp = createIcon(ChevronUpGlyph, "chevron-up");
export const ChevronsUpDown = createIcon(
  ChevronsUpDownGlyph,
  "chevrons-up-down",
);
export const Circle = createIcon(CircleGlyph, "circle");
export const CircleAlert = createIcon(CircleAlertGlyph, "circle-alert");
export const CircleCheck = createIcon(CircleCheckGlyph, "circle-check");
export const CircleDot = createIcon(CircleDotGlyph, "circle-dot");
export const CircleHelp = createIcon(CircleHelpGlyph, "circle-help");
export const CircleUserRound = createIcon(
  CircleUserRoundGlyph,
  "circle-user-round",
);
export const Clock = createIcon(ClockGlyph, "clock");
export const Clock3 = createIcon(Clock3Glyph, "clock3");
export const Code2 = createIcon(Code2Glyph, "code2");
export const Coffee = createIcon(CoffeeGlyph, "coffee");
export const Columns2 = createIcon(Columns2Glyph, "columns2");
export const Command = createIcon(CommandGlyph, "command");
export const Compass = createIcon(CompassGlyph, "compass");
export const Cookie = createIcon(CookieGlyph, "cookie");
export const Copy = createIcon(CopyGlyph, "copy");
export const CornerDownLeft = createIcon(
  CornerDownLeftGlyph,
  "corner-down-left",
);
export const CornerDownRight = createIcon(
  CornerDownRightGlyph,
  "corner-down-right",
);
export const Cpu = createIcon(CpuGlyph, "cpu");
export const Database = createIcon(DatabaseGlyph, "database");
export const Download = createIcon(DownloadGlyph, "download");
export const Ellipsis = createIcon(EllipsisGlyph, "ellipsis");
export const ExternalLink = createIcon(ExternalLinkGlyph, "external-link");
export const Eye = createIcon(EyeGlyph, "eye");
export const EyeOff = createIcon(EyeOffGlyph, "eye-off");
export const File = createIcon(FileGlyph, "file");
export const FileDiff = createIcon(FileDiffGlyph, "file-diff");
export const FileDown = createIcon(FileDownGlyph, "file-down");
export const FilePenLine = createIcon(FilePenLineGlyph, "file-pen-line");
export const FileText = createIcon(FileTextGlyph, "file-text");
export const Files = createIcon(FilesGlyph, "files");
export const Fingerprint = createIcon(FingerprintGlyph, "fingerprint");
export const Folder = createIcon(FolderGlyph, "folder");
export const FolderOpen = createIcon(FolderOpenGlyph, "folder-open");
export const FolderPlus = createIcon(FolderPlusGlyph, "folder-plus");
export const Gauge = createIcon(GaugeGlyph, "gauge");
export const GitBranch = createIcon(GitBranchGlyph, "git-branch");
export const GitFork = createIcon(GitForkGlyph, "git-fork");
export const Globe = createIcon(GlobeGlyph, "globe");
export const Globe2 = createIcon(Globe2Glyph, "globe2");
export const Grip = createIcon(GripGlyph, "grip");
export const Hand = createIcon(HandGlyph, "hand");
export const Headphones = createIcon(HeadphonesGlyph, "headphones");
export const History = createIcon(HistoryGlyph, "history");
export const Home = createIcon(HomeGlyph, "home");
export const IdCard = createIcon(IdCardGlyph, "id-card");
export const Inbox = createIcon(InboxGlyph, "inbox");
export const Info = createIcon(InfoGlyph, "info");
export const KanbanSquare = createIcon(KanbanSquareGlyph, "kanban-square");
export const KeyRound = createIcon(KeyRoundGlyph, "key-round");
export const Keyboard = createIcon(KeyboardGlyph, "keyboard");
export const Languages = createIcon(LanguagesGlyph, "languages");
export const Layers = createIcon(LayersGlyph, "layers");
export const LayoutGrid = createIcon(LayoutGridGlyph, "layout-grid");
export const LayoutTemplate = createIcon(
  LayoutTemplateGlyph,
  "layout-template",
);
export const Lightbulb = createIcon(LightbulbGlyph, "lightbulb");
export const List = createIcon(ListGlyph, "list");
export const ListChecks = createIcon(ListChecksGlyph, "list-checks");
export const Filter = createIcon(FilterGlyph, "filter");
export const ListFilter = createIcon(ListFilterGlyph, "list-filter");
export const ListPlus = createIcon(ListPlusGlyph, "list-plus");
export const ListTodo = createIcon(ListTodoGlyph, "list-todo");
export const LoaderCircle = createIcon(LoaderCircleGlyph, "loader-circle");
export const Lock = createIcon(LockGlyph, "lock");
export const Mail = createIcon(MailGlyph, "mail");
export const MapPin = createIcon(MapPinGlyph, "map-pin");
export const Maximize2 = createIcon(Maximize2Glyph, "maximize2");
export const MessageCircle = createIcon(MessageCircleGlyph, "message-circle");
export const MessageCircleQuestion = createIcon(
  MessageCircleQuestionGlyph,
  "message-circle-question",
);
export const MessageSquare = createIcon(MessageSquareGlyph, "message-square");
export const MessageSquarePlus = createIcon(
  MessageSquarePlusGlyph,
  "message-square-plus",
);
export const MessagesSquare = createIcon(
  MessagesSquareGlyph,
  "messages-square",
);
export const Mic = createIcon(MicGlyph, "mic");
export const Minimize2 = createIcon(Minimize2Glyph, "minimize2");
export const Monitor = createIcon(MonitorGlyph, "monitor");
export const Moon = createIcon(MoonGlyph, "moon");
export const MoreHorizontal = createIcon(
  MoreHorizontalGlyph,
  "more-horizontal",
);
export const MousePointer2 = createIcon(MousePointer2Glyph, "mouse-pointer2");
export const MousePointerClick = createIcon(
  MousePointerClickGlyph,
  "mouse-pointer-click",
);
export const Network = createIcon(NetworkGlyph, "network");
export const NotebookTabs = createIcon(NotebookTabsGlyph, "notebook-tabs");
export const Package = createIcon(PackageGlyph, "package");
export const Palette = createIcon(PaletteGlyph, "palette");
export const PanelBottom = createIcon(PanelBottomGlyph, "panel-bottom");
export const PanelLeft = createIcon(PanelLeftGlyph, "panel-left");
export const PanelRight = createIcon(PanelRightGlyph, "panel-right");
export const PanelTop = createIcon(PanelTopGlyph, "panel-top");
export const PanelsTopLeft = createIcon(PanelsTopLeftGlyph, "panels-top-left");
export const Paperclip = createIcon(PaperclipGlyph, "paperclip");
export const Pencil = createIcon(PencilGlyph, "pencil");
export const Pin = createIcon(PinGlyph, "pin");
export const PinOff = createIcon(PinOffGlyph, "pin-off");
export const Play = createIcon(PlayGlyph, "play");
export const Plug = createIcon(PlugGlyph, "plug");
export const Plus = createIcon(PlusGlyph, "plus");
export const Power = createIcon(PowerGlyph, "power");
export const Puzzle = createIcon(PuzzleGlyph, "puzzle");
export const Quote = createIcon(QuoteGlyph, "quote");
export const Radio = createIcon(RadioGlyph, "radio");
export const RefreshCw = createIcon(RefreshCwGlyph, "refresh-cw");
export const Repeat = createIcon(RepeatGlyph, "repeat");
export const RotateCcw = createIcon(RotateCcwGlyph, "rotate-ccw");
export const Rows2 = createIcon(Rows2Glyph, "rows2");
export const ScanSearch = createIcon(ScanSearchGlyph, "scan-search");
export const Search = createIcon(SearchGlyph, "search");
export const Send = createIcon(SendGlyph, "send");
export const Server = createIcon(ServerGlyph, "server");
export const Settings = createIcon(SettingsGlyph, "settings");
export const Settings2 = createIcon(Settings2Glyph, "settings2");
export const Shield = createIcon(ShieldGlyph, "shield");
export const ShieldAlert = createIcon(ShieldAlertGlyph, "shield-alert");
export const ShieldCheck = createIcon(ShieldCheckGlyph, "shield-check");
export const Sigma = createIcon(SigmaGlyph, "sigma");
export const SlidersHorizontal = createIcon(
  SlidersHorizontalGlyph,
  "sliders-horizontal",
);
export const Sparkles = createIcon(SparklesGlyph, "sparkles");
export const Square = createIcon(SquareGlyph, "square");
export const SquarePen = createIcon(SquarePenGlyph, "square-pen");
export const SquareTerminal = createIcon(
  SquareTerminalGlyph,
  "square-terminal",
);
export const Star = createIcon(StarGlyph, "star");
export const Sun = createIcon(SunGlyph, "sun");
export const Target = createIcon(TargetGlyph, "target");
export const Terminal = createIcon(TerminalGlyph, "terminal");
export const TerminalSquare = createIcon(
  TerminalSquareGlyph,
  "terminal-square",
);
export const TextCursorInput = createIcon(
  TextCursorInputGlyph,
  "text-cursor-input",
);
export const Timer = createIcon(TimerGlyph, "timer");
export const Trash2 = createIcon(Trash2Glyph, "trash2");
export const Upload = createIcon(UploadGlyph, "upload");
export const UserRound = createIcon(UserRoundGlyph, "user-round");
export const Waypoints = createIcon(WaypointsGlyph, "waypoints");
export const Workflow = createIcon(WorkflowGlyph, "workflow");
export const Wrench = createIcon(WrenchGlyph, "wrench");
export const X = createIcon(XGlyph, "x");
export const Menu = createIcon(MenuGlyph, "menu");
export const Dot = createIcon(DotGlyph, "dot");
export const RectangleHorizontal = createIcon(
  RectangleHorizontalGlyph,
  "rectangle-horizontal",
);
export const SquareLibrary = createIcon(SquareLibraryGlyph, "square-library");
export const ArrowDown = createIcon(ArrowDownGlyph, "arrow-down");
export const Loader = createIcon(LoaderGlyph, "loader");
export const Users = createIcon(UsersGlyph, "users");
export const Rocket = createIcon(RocketGlyph, "rocket");
export const Heart = createIcon(HeartGlyph, "heart");
export const Paintbrush = createIcon(PaintbrushGlyph, "paintbrush");
export const User = createIcon(UserGlyph, "user");
export const ImageIcon = createIcon(ImageIconGlyph, "image-icon");
export const Link = createIcon(LinkGlyph, "link");
export const Pause = createIcon(PauseGlyph, "pause");
export const Pipette = createIcon(PipetteGlyph, "pipette");
export const Scaling = createIcon(ScalingGlyph, "scaling");
export const SkipForward = createIcon(SkipForwardGlyph, "skip-forward");
export const EllipsisVertical = createIcon(
  EllipsisVerticalGlyph,
  "ellipsis-vertical",
);
export const Calendar = createIcon(CalendarGlyph, "calendar");
export const AlignJustify = createIcon(AlignJustifyGlyph, "align-justify");
export const LogOut = createIcon(LogOutGlyph, "log-out");
export const PawPrint = createIcon(PawPrintGlyph, "paw-print");
export const GripVertical = createIcon(GripVerticalGlyph, "grip-vertical");
export const FileMinus2 = createIcon(FileMinus2Glyph, "file-minus2");
export const Minus = createIcon(MinusGlyph, "minus");
export const Library = createIcon(LibraryGlyph, "library");
export const SplitSquareHorizontal = createIcon(
  SplitSquareHorizontalGlyph,
  "split-square-horizontal",
);
export const ChevronsRight = createIcon(ChevronsRightGlyph, "chevrons-right");
export const RotateCw = createIcon(RotateCwGlyph, "rotate-cw");
export const PanelLeftClose = createIcon(
  PanelLeftCloseGlyph,
  "panel-left-close",
);
export const PanelLeftOpen = createIcon(PanelLeftOpenGlyph, "panel-left-open");
export const PanelRightClose = createIcon(
  PanelRightCloseGlyph,
  "panel-right-close",
);
export const PanelRightOpen = createIcon(
  PanelRightOpenGlyph,
  "panel-right-open",
);
export const Volume2 = createIcon(Volume2Glyph, "volume2");
export const VolumeX = createIcon(VolumeXGlyph, "volume-x");
export const AppWindow = createIcon(AppWindowGlyph, "app-window");
export const Scissors = createIcon(ScissorsGlyph, "scissors");
export const Clipboard = createIcon(ClipboardGlyph, "clipboard");
export const Route = createIcon(RouteGlyph, "route");
export const SquareArrowOutUpRight = createIcon(
  SquareArrowOutUpRightGlyph,
  "square-arrow-out-up-right",
);
export const WholeWord = createIcon(WholeWordGlyph, "whole-word");
export const ListCollapse = createIcon(ListCollapseGlyph, "list-collapse");
export const ListTree = createIcon(ListTreeGlyph, "list-tree");
export const Undo2 = createIcon(Undo2Glyph, "undo2");
export const Redo2 = createIcon(Redo2Glyph, "redo2");
export const Bold = createIcon(BoldGlyph, "bold");
export const Italic = createIcon(ItalicGlyph, "italic");
export const Underline = createIcon(UnderlineGlyph, "underline");
export const Strikethrough = createIcon(StrikethroughGlyph, "strikethrough");
export const Code = createIcon(CodeGlyph, "code");
export const Type = createIcon(TypeGlyph, "type");
export const Heading1 = createIcon(Heading1Glyph, "heading1");
export const Heading2 = createIcon(Heading2Glyph, "heading2");
export const Heading3 = createIcon(Heading3Glyph, "heading3");
export const ListOrdered = createIcon(ListOrderedGlyph, "list-ordered");
export const FilePlus2 = createIcon(FilePlus2Glyph, "file-plus2");

/** Resolve public icon declarations without coupling presentation to a plugin ID. */
export function resolveAppIcon(name?: string): AppIcon {
  return (
    (
      {
        box: Box,
        blocks: Blocks,
        bot: Bot,
        brain: Brain,
        users: Users,
        user: UserRound,
        compass: Compass,
        camera: Camera,
        file: FileText,
        key: KeyRound,
        keyboard: Keyboard,
        "message-square": MessageSquare,
        lightbulb: Lightbulb,
        bell: Bell,
        palette: Palette,
        plug: Plug,
        folder: Folder,
        layers: Layers,
        "circle-dot": CircleDot,
        globe: Globe2,
        shield: ShieldCheck,
        settings: SlidersHorizontal,
        terminal: Terminal,
        monitor: Monitor,
        "mouse-pointer": MousePointer2,
        "mouse-pointer-2": MousePointer2,
        "paw-print": PawPrint,
        "chart-no-axes-column-increasing": BarChart3,
        "bar-chart3": BarChart3,
        image: ImageIcon,
        "image-icon": ImageIcon,
        sparkles: Sparkles,
        "file-text": FileText,
        "scroll-text": FileText,
        workflow: Workflow,
        target: Target,
        "git-branch": GitBranch,
        webhook: Waypoints,
        clock: Clock,
        calendar: CalendarDays,
        database: Database,
        cpu: Cpu,
        network: Network,
        braces: Braces,
        search: Search,
        "book-open": BookOpen,
      } as Record<string, AppIcon>
    )[name ?? "box"] ?? Box
  );
}
