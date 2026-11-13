"use client";
import {
  createContext,
  forwardRef,
  useContext,
  type ReactNode,
  type SVGProps,
  type ComponentType,
} from "react";

import { WarningCircleIcon as AlertCircleGlyph } from "@phosphor-icons/react/dist/csr/WarningCircle";
import { WarningIcon as AlertTriangleGlyph } from "@phosphor-icons/react/dist/csr/Warning";
import { ArchiveIcon as ArchiveGlyph } from "@phosphor-icons/react/dist/csr/Archive";
import { TrayArrowUpIcon as ArchiveRestoreGlyph } from "@phosphor-icons/react/dist/csr/TrayArrowUp";
import { ArrowsDownUpIcon as ArrowDownUpGlyph } from "@phosphor-icons/react/dist/csr/ArrowsDownUp";
import { ArrowLeftIcon as ArrowLeftGlyph } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { ArrowsLeftRightIcon as ArrowLeftRightGlyph } from "@phosphor-icons/react/dist/csr/ArrowsLeftRight";
import { ArrowRightIcon as ArrowRightGlyph } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { ArrowUpIcon as ArrowUpGlyph } from "@phosphor-icons/react/dist/csr/ArrowUp";
import { ArrowUpRightIcon as ArrowUpRightGlyph } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { AtIcon as AtSignGlyph } from "@phosphor-icons/react/dist/csr/At";
import { ChartBarIcon as BarChart3Glyph } from "@phosphor-icons/react/dist/csr/ChartBar";
import { BellIcon as BellGlyph } from "@phosphor-icons/react/dist/csr/Bell";
import { BellSlashIcon as BellOffGlyph } from "@phosphor-icons/react/dist/csr/BellSlash";
import { SquaresFourIcon as BlocksGlyph } from "@phosphor-icons/react/dist/csr/SquaresFour";
import { BookOpenIcon as BookOpenGlyph } from "@phosphor-icons/react/dist/csr/BookOpen";
import { BookmarkIcon as BookmarkGlyph } from "@phosphor-icons/react/dist/csr/Bookmark";
import { BookmarkSimpleIcon as BookmarkCheckGlyph } from "@phosphor-icons/react/dist/csr/BookmarkSimple";
import { RobotIcon as BotGlyph } from "@phosphor-icons/react/dist/csr/Robot";
import { CubeIcon as BoxGlyph } from "@phosphor-icons/react/dist/csr/Cube";
import { BracketsCurlyIcon as BracesGlyph } from "@phosphor-icons/react/dist/csr/BracketsCurly";
import { BrainIcon as BrainGlyph } from "@phosphor-icons/react/dist/csr/Brain";
import { BuildingsIcon as Building2Glyph } from "@phosphor-icons/react/dist/csr/Buildings";
import { CalendarDotsIcon as CalendarDaysGlyph } from "@phosphor-icons/react/dist/csr/CalendarDots";
import { CameraIcon as CameraGlyph } from "@phosphor-icons/react/dist/csr/Camera";
import { CheckIcon as CheckGlyph } from "@phosphor-icons/react/dist/csr/Check";
import { ChecksIcon as CheckCheckGlyph } from "@phosphor-icons/react/dist/csr/Checks";
import { CheckCircleIcon as CheckCircle2Glyph } from "@phosphor-icons/react/dist/csr/CheckCircle";
import { CaretDownIcon as ChevronDownGlyph } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CaretLeftIcon as ChevronLeftGlyph } from "@phosphor-icons/react/dist/csr/CaretLeft";
import { CaretRightIcon as ChevronRightGlyph } from "@phosphor-icons/react/dist/csr/CaretRight";
import { CaretUpIcon as ChevronUpGlyph } from "@phosphor-icons/react/dist/csr/CaretUp";
import { CaretUpDownIcon as ChevronsUpDownGlyph } from "@phosphor-icons/react/dist/csr/CaretUpDown";
import { CircleIcon as CircleGlyph } from "@phosphor-icons/react/dist/csr/Circle";
import { WarningCircleIcon as CircleAlertGlyph } from "@phosphor-icons/react/dist/csr/WarningCircle";
import { CheckCircleIcon as CircleCheckGlyph } from "@phosphor-icons/react/dist/csr/CheckCircle";
import { RecordIcon as CircleDotGlyph } from "@phosphor-icons/react/dist/csr/Record";
import { QuestionIcon as CircleHelpGlyph } from "@phosphor-icons/react/dist/csr/Question";
import { UserCircleIcon as CircleUserRoundGlyph } from "@phosphor-icons/react/dist/csr/UserCircle";
import { ClockIcon as ClockGlyph } from "@phosphor-icons/react/dist/csr/Clock";
import { ClockIcon as Clock3Glyph } from "@phosphor-icons/react/dist/csr/Clock";
import { CodeIcon as Code2Glyph } from "@phosphor-icons/react/dist/csr/Code";
import { CoffeeIcon as CoffeeGlyph } from "@phosphor-icons/react/dist/csr/Coffee";
import { ColumnsIcon as Columns2Glyph } from "@phosphor-icons/react/dist/csr/Columns";
import { CommandIcon as CommandGlyph } from "@phosphor-icons/react/dist/csr/Command";
import { CompassIcon as CompassGlyph } from "@phosphor-icons/react/dist/csr/Compass";
import { CookieIcon as CookieGlyph } from "@phosphor-icons/react/dist/csr/Cookie";
import { CopyIcon as CopyGlyph } from "@phosphor-icons/react/dist/csr/Copy";
import { ArrowElbowDownLeftIcon as CornerDownLeftGlyph } from "@phosphor-icons/react/dist/csr/ArrowElbowDownLeft";
import { ArrowElbowDownRightIcon as CornerDownRightGlyph } from "@phosphor-icons/react/dist/csr/ArrowElbowDownRight";
import { CpuIcon as CpuGlyph } from "@phosphor-icons/react/dist/csr/Cpu";
import { DatabaseIcon as DatabaseGlyph } from "@phosphor-icons/react/dist/csr/Database";
import { DownloadIcon as DownloadGlyph } from "@phosphor-icons/react/dist/csr/Download";
import { DotsThreeIcon as EllipsisGlyph } from "@phosphor-icons/react/dist/csr/DotsThree";
import { ArrowSquareOutIcon as ExternalLinkGlyph } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { EyeIcon as EyeGlyph } from "@phosphor-icons/react/dist/csr/Eye";
import { EyeSlashIcon as EyeOffGlyph } from "@phosphor-icons/react/dist/csr/EyeSlash";
import { FileIcon as FileGlyph } from "@phosphor-icons/react/dist/csr/File";
import { FileMinusIcon as FileDiffGlyph } from "@phosphor-icons/react/dist/csr/FileMinus";
import { FileArrowDownIcon as FileDownGlyph } from "@phosphor-icons/react/dist/csr/FileArrowDown";
import { NotePencilIcon as FilePenLineGlyph } from "@phosphor-icons/react/dist/csr/NotePencil";
import { FileTextIcon as FileTextGlyph } from "@phosphor-icons/react/dist/csr/FileText";
import { FilesIcon as FilesGlyph } from "@phosphor-icons/react/dist/csr/Files";
import { FingerprintIcon as FingerprintGlyph } from "@phosphor-icons/react/dist/csr/Fingerprint";
import { FolderIcon as FolderGlyph } from "@phosphor-icons/react/dist/csr/Folder";
import { FolderOpenIcon as FolderOpenGlyph } from "@phosphor-icons/react/dist/csr/FolderOpen";
import { FolderPlusIcon as FolderPlusGlyph } from "@phosphor-icons/react/dist/csr/FolderPlus";
import { GaugeIcon as GaugeGlyph } from "@phosphor-icons/react/dist/csr/Gauge";
import { GitBranchIcon as GitBranchGlyph } from "@phosphor-icons/react/dist/csr/GitBranch";
import { GitForkIcon as GitForkGlyph } from "@phosphor-icons/react/dist/csr/GitFork";
import { GlobeIcon as GlobeGlyph } from "@phosphor-icons/react/dist/csr/Globe";
import { GlobeIcon as Globe2Glyph } from "@phosphor-icons/react/dist/csr/Globe";
import { DotsSixIcon as GripGlyph } from "@phosphor-icons/react/dist/csr/DotsSix";
import { HandIcon as HandGlyph } from "@phosphor-icons/react/dist/csr/Hand";
import { HeadphonesIcon as HeadphonesGlyph } from "@phosphor-icons/react/dist/csr/Headphones";
import { ClockCounterClockwiseIcon as HistoryGlyph } from "@phosphor-icons/react/dist/csr/ClockCounterClockwise";
import { HouseIcon as HomeGlyph } from "@phosphor-icons/react/dist/csr/House";
import { TrayIcon as InboxGlyph } from "@phosphor-icons/react/dist/csr/Tray";
import { InfoIcon as InfoGlyph } from "@phosphor-icons/react/dist/csr/Info";
import { KanbanIcon as KanbanSquareGlyph } from "@phosphor-icons/react/dist/csr/Kanban";
import { KeyIcon as KeyRoundGlyph } from "@phosphor-icons/react/dist/csr/Key";
import { KeyboardIcon as KeyboardGlyph } from "@phosphor-icons/react/dist/csr/Keyboard";
import { TranslateIcon as LanguagesGlyph } from "@phosphor-icons/react/dist/csr/Translate";
import { StackIcon as LayersGlyph } from "@phosphor-icons/react/dist/csr/Stack";
import { SquaresFourIcon as LayoutGridGlyph } from "@phosphor-icons/react/dist/csr/SquaresFour";
import { LayoutIcon as LayoutTemplateGlyph } from "@phosphor-icons/react/dist/csr/Layout";
import { LightbulbIcon as LightbulbGlyph } from "@phosphor-icons/react/dist/csr/Lightbulb";
import { ListIcon as ListGlyph } from "@phosphor-icons/react/dist/csr/List";
import { ListChecksIcon as ListChecksGlyph } from "@phosphor-icons/react/dist/csr/ListChecks";
import { FunnelIcon as ListFilterGlyph } from "@phosphor-icons/react/dist/csr/Funnel";
import { ListPlusIcon as ListPlusGlyph } from "@phosphor-icons/react/dist/csr/ListPlus";
import { ListChecksIcon as ListTodoGlyph } from "@phosphor-icons/react/dist/csr/ListChecks";
import { SpinnerGapIcon as LoaderCircleGlyph } from "@phosphor-icons/react/dist/csr/SpinnerGap";
import { LockIcon as LockGlyph } from "@phosphor-icons/react/dist/csr/Lock";
import { EnvelopeIcon as MailGlyph } from "@phosphor-icons/react/dist/csr/Envelope";
import { MapPinIcon as MapPinGlyph } from "@phosphor-icons/react/dist/csr/MapPin";
import { ArrowsOutIcon as Maximize2Glyph } from "@phosphor-icons/react/dist/csr/ArrowsOut";
import { ChatCircleIcon as MessageCircleGlyph } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { ChatCircleDotsIcon as MessageCircleQuestionGlyph } from "@phosphor-icons/react/dist/csr/ChatCircleDots";
import { ChatIcon as MessageSquareGlyph } from "@phosphor-icons/react/dist/csr/Chat";
import { ChatTeardropTextIcon as MessageSquarePlusGlyph } from "@phosphor-icons/react/dist/csr/ChatTeardropText";
import { ChatsIcon as MessagesSquareGlyph } from "@phosphor-icons/react/dist/csr/Chats";
import { MicrophoneIcon as MicGlyph } from "@phosphor-icons/react/dist/csr/Microphone";
import { ArrowsInIcon as Minimize2Glyph } from "@phosphor-icons/react/dist/csr/ArrowsIn";
import { MonitorIcon as MonitorGlyph } from "@phosphor-icons/react/dist/csr/Monitor";
import { MoonIcon as MoonGlyph } from "@phosphor-icons/react/dist/csr/Moon";
import { DotsThreeIcon as MoreHorizontalGlyph } from "@phosphor-icons/react/dist/csr/DotsThree";
import { CursorIcon as MousePointer2Glyph } from "@phosphor-icons/react/dist/csr/Cursor";
import { CursorClickIcon as MousePointerClickGlyph } from "@phosphor-icons/react/dist/csr/CursorClick";
import { GraphIcon as NetworkGlyph } from "@phosphor-icons/react/dist/csr/Graph";
import { NotebookIcon as NotebookTabsGlyph } from "@phosphor-icons/react/dist/csr/Notebook";
import { PackageIcon as PackageGlyph } from "@phosphor-icons/react/dist/csr/Package";
import { PaletteIcon as PaletteGlyph } from "@phosphor-icons/react/dist/csr/Palette";
import { SidebarSimpleIcon as PanelBottomGlyph } from "@phosphor-icons/react/dist/csr/SidebarSimple";
import { SidebarSimpleIcon as PanelLeftGlyph } from "@phosphor-icons/react/dist/csr/SidebarSimple";
import { SidebarSimpleIcon as PanelRightGlyph } from "@phosphor-icons/react/dist/csr/SidebarSimple";
import { SidebarIcon as PanelTopGlyph } from "@phosphor-icons/react/dist/csr/Sidebar";
import { AppWindowIcon as PanelsTopLeftGlyph } from "@phosphor-icons/react/dist/csr/AppWindow";
import { PaperclipIcon as PaperclipGlyph } from "@phosphor-icons/react/dist/csr/Paperclip";
import { PencilIcon as PencilGlyph } from "@phosphor-icons/react/dist/csr/Pencil";
import { PushPinIcon as PinGlyph } from "@phosphor-icons/react/dist/csr/PushPin";
import { PushPinSlashIcon as PinOffGlyph } from "@phosphor-icons/react/dist/csr/PushPinSlash";
import { PlayIcon as PlayGlyph } from "@phosphor-icons/react/dist/csr/Play";
import { PlugIcon as PlugGlyph } from "@phosphor-icons/react/dist/csr/Plug";
import { PlusIcon as PlusGlyph } from "@phosphor-icons/react/dist/csr/Plus";
import { PowerIcon as PowerGlyph } from "@phosphor-icons/react/dist/csr/Power";
import { PuzzlePieceIcon as PuzzleGlyph } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { QuotesIcon as QuoteGlyph } from "@phosphor-icons/react/dist/csr/Quotes";
import { RadioIcon as RadioGlyph } from "@phosphor-icons/react/dist/csr/Radio";
import { ArrowsClockwiseIcon as RefreshCwGlyph } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import { RepeatIcon as RepeatGlyph } from "@phosphor-icons/react/dist/csr/Repeat";
import { ArrowCounterClockwiseIcon as RotateCcwGlyph } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { RowsIcon as Rows2Glyph } from "@phosphor-icons/react/dist/csr/Rows";
import { ScanIcon as ScanSearchGlyph } from "@phosphor-icons/react/dist/csr/Scan";
import { MagnifyingGlassIcon as SearchGlyph } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PaperPlaneTiltIcon as SendGlyph } from "@phosphor-icons/react/dist/csr/PaperPlaneTilt";
import { HardDrivesIcon as ServerGlyph } from "@phosphor-icons/react/dist/csr/HardDrives";
import { GearSixIcon as SettingsGlyph } from "@phosphor-icons/react/dist/csr/GearSix";
import { SlidersIcon as Settings2Glyph } from "@phosphor-icons/react/dist/csr/Sliders";
import { ShieldIcon as ShieldGlyph } from "@phosphor-icons/react/dist/csr/Shield";
import { ShieldWarningIcon as ShieldAlertGlyph } from "@phosphor-icons/react/dist/csr/ShieldWarning";
import { ShieldCheckIcon as ShieldCheckGlyph } from "@phosphor-icons/react/dist/csr/ShieldCheck";
import { SigmaIcon as SigmaGlyph } from "@phosphor-icons/react/dist/csr/Sigma";
import { SlidersHorizontalIcon as SlidersHorizontalGlyph } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { SparkleIcon as SparklesGlyph } from "@phosphor-icons/react/dist/csr/Sparkle";
import { SquareIcon as SquareGlyph } from "@phosphor-icons/react/dist/csr/Square";
import { NotePencilIcon as SquarePenGlyph } from "@phosphor-icons/react/dist/csr/NotePencil";
import { TerminalWindowIcon as SquareTerminalGlyph } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { StarIcon as StarGlyph } from "@phosphor-icons/react/dist/csr/Star";
import { SunIcon as SunGlyph } from "@phosphor-icons/react/dist/csr/Sun";
import { TargetIcon as TargetGlyph } from "@phosphor-icons/react/dist/csr/Target";
import { TerminalIcon as TerminalGlyph } from "@phosphor-icons/react/dist/csr/Terminal";
import { TerminalWindowIcon as TerminalSquareGlyph } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { TextboxIcon as TextCursorInputGlyph } from "@phosphor-icons/react/dist/csr/Textbox";
import { TimerIcon as TimerGlyph } from "@phosphor-icons/react/dist/csr/Timer";
import { TrashIcon as Trash2Glyph } from "@phosphor-icons/react/dist/csr/Trash";
import { UploadIcon as UploadGlyph } from "@phosphor-icons/react/dist/csr/Upload";
import { UserIcon as UserRoundGlyph } from "@phosphor-icons/react/dist/csr/User";
import { ShareNetworkIcon as WaypointsGlyph } from "@phosphor-icons/react/dist/csr/ShareNetwork";
import { FlowArrowIcon as WorkflowGlyph } from "@phosphor-icons/react/dist/csr/FlowArrow";
import { WrenchIcon as WrenchGlyph } from "@phosphor-icons/react/dist/csr/Wrench";
import { XIcon as XGlyph } from "@phosphor-icons/react/dist/csr/X";

import { IconContext } from "@phosphor-icons/react/dist/lib/context";
const SelectedIconContext = createContext(false);
export function SelectedIconProvider({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const inherited = useContext(IconContext) as AppIconProps;
  return (
    <IconContext.Provider
      value={{ ...inherited, weight: active ? "fill" : "regular" }}
    >
      <SelectedIconContext.Provider value={active}>
        {children}
      </SelectedIconContext.Provider>
    </IconContext.Provider>
  );
}
export interface AppIconProps extends SVGProps<SVGSVGElement> {
  selected?: boolean;
  size?: number | string;
  weight?: "thin" | "light" | "regular" | "bold" | "fill" | "duotone";
  mirrored?: boolean;
  alt?: string;
}
export type AppIcon = ReturnType<typeof createIcon>;
function createIcon(
  Glyph: ComponentType<AppIconProps>,
  name: string,
  rotation = 0,
) {
  const Icon = forwardRef<SVGSVGElement, AppIconProps>(function AppIcon(
    { selected, weight, size = 24, ...props },
    ref,
  ) {
    const active = useContext(SelectedIconContext);
    const resolved =
      weight ??
      ((selected ?? active) || props.fill === "currentColor"
        ? "fill"
        : "regular");
    return (
      <Glyph
        {...props}
        style={
          rotation ? { rotate: `${rotation}deg`, ...props.style } : props.style
        }
        mirrored={props.mirrored ?? name.startsWith("panel-right")}
        ref={ref}
        size={size}
        weight={resolved}
        data-icon={name}
        data-icon-weight={resolved}
        aria-hidden={props["aria-label"] || props.alt ? undefined : true}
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
export const PanelBottom = createIcon(PanelBottomGlyph, "panel-bottom", -90);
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

import { ListIcon as MenuGlyph } from "@phosphor-icons/react/dist/csr/List";
export const Menu = createIcon(MenuGlyph, "menu");

import { DotIcon as DotGlyph } from "@phosphor-icons/react/dist/csr/Dot";
export const Dot = createIcon(DotGlyph, "dot");

import { RectangleIcon as RectangleHorizontalGlyph } from "@phosphor-icons/react/dist/csr/Rectangle";
export const RectangleHorizontal = createIcon(
  RectangleHorizontalGlyph,
  "rectangle-horizontal",
);

import { BooksIcon as SquareLibraryGlyph } from "@phosphor-icons/react/dist/csr/Books";
export const SquareLibrary = createIcon(SquareLibraryGlyph, "square-library");

import { ArrowDownIcon as ArrowDownGlyph } from "@phosphor-icons/react/dist/csr/ArrowDown";
export const ArrowDown = createIcon(ArrowDownGlyph, "arrow-down");

import { SpinnerGapIcon as LoaderGlyph } from "@phosphor-icons/react/dist/csr/SpinnerGap";
export const Loader = createIcon(LoaderGlyph, "loader");

import { UsersIcon as UsersGlyph } from "@phosphor-icons/react/dist/csr/Users";
export const Users = createIcon(UsersGlyph, "users");

import { RocketIcon as RocketGlyph } from "@phosphor-icons/react/dist/csr/Rocket";
export const Rocket = createIcon(RocketGlyph, "rocket");

import { HeartIcon as HeartGlyph } from "@phosphor-icons/react/dist/csr/Heart";
export const Heart = createIcon(HeartGlyph, "heart");

import { PaintBrushIcon as PaintbrushGlyph } from "@phosphor-icons/react/dist/csr/PaintBrush";
export const Paintbrush = createIcon(PaintbrushGlyph, "paintbrush");

import { UserIcon as UserGlyph } from "@phosphor-icons/react/dist/csr/User";
export const User = createIcon(UserGlyph, "user");

import { ImageIcon as ImageIconGlyph } from "@phosphor-icons/react/dist/csr/Image";
export const ImageIcon = createIcon(ImageIconGlyph, "image-icon");

import { LinkIcon as LinkGlyph } from "@phosphor-icons/react/dist/csr/Link";
export const Link = createIcon(LinkGlyph, "link");

import { PauseIcon as PauseGlyph } from "@phosphor-icons/react/dist/csr/Pause";
export const Pause = createIcon(PauseGlyph, "pause");

import { EyedropperIcon as PipetteGlyph } from "@phosphor-icons/react/dist/csr/Eyedropper";
export const Pipette = createIcon(PipetteGlyph, "pipette");

import { ResizeIcon as ScalingGlyph } from "@phosphor-icons/react/dist/csr/Resize";
export const Scaling = createIcon(ScalingGlyph, "scaling");

import { SkipForwardIcon as SkipForwardGlyph } from "@phosphor-icons/react/dist/csr/SkipForward";
export const SkipForward = createIcon(SkipForwardGlyph, "skip-forward");

import { DotsThreeVerticalIcon as EllipsisVerticalGlyph } from "@phosphor-icons/react/dist/csr/DotsThreeVertical";
export const EllipsisVertical = createIcon(
  EllipsisVerticalGlyph,
  "ellipsis-vertical",
);

import { CalendarIcon as CalendarGlyph } from "@phosphor-icons/react/dist/csr/Calendar";
export const Calendar = createIcon(CalendarGlyph, "calendar");

import { TextAlignJustifyIcon as AlignJustifyGlyph } from "@phosphor-icons/react/dist/csr/TextAlignJustify";
export const AlignJustify = createIcon(AlignJustifyGlyph, "align-justify");
import { SignOutIcon as SignOutGlyph } from "@phosphor-icons/react/dist/csr/SignOut";
export const LogOut = createIcon(SignOutGlyph, "log-out");
import { PawPrintIcon as PawPrintGlyph } from "@phosphor-icons/react/dist/csr/PawPrint";
export const PawPrint = createIcon(PawPrintGlyph, "paw-print");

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
