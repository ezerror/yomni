import {
  AlertTriangle,
  Folder,
  Globe2,
  TerminalSquare,
} from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { Dialog } from "@yomni/ui/dialog";
import { useTranslation } from "react-i18next";
import "./full-access-confirmation.css";

interface Props {
  open: boolean;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function FullAccessConfirmation({
  open,
  busy,
  error,
  onCancel,
  onConfirm,
}: Props) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const capabilities = zh
    ? ([
        [
          Folder,
          "文件和文件夹",
          "读取、创建、修改、上传或删除此电脑上任意位置的文件",
        ],
        [TerminalSquare, "终端命令", "运行命令、安装软件和更改系统设置"],
        [
          Globe2,
          "互联网和已连接的应用",
          "访问网站、发送数据并使用已启用的插件",
        ],
      ] as const)
    : ([
        [
          Folder,
          "Files and folders",
          "Read, create, change, upload, or delete files anywhere on this computer",
        ],
        [
          TerminalSquare,
          "Terminal commands",
          "Run commands, install software, and change system settings",
        ],
        [
          Globe2,
          "Internet and connected apps",
          "Visit websites, send data, and use enabled plugins",
        ],
      ] as const);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
      title={zh ? "要开启完全访问权限吗？" : "Enable full access?"}
      description={
        zh
          ? "Yomni 可在不逐次征求批准的情况下执行操作，包括但不限于："
          : "Yomni can take actions without asking each time, including:"
      }
      icon={<AlertTriangle size={20} />}
      className="full-access-confirmation"
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            {zh ? "取消" : "Cancel"}
          </Button>
          <Button disabled={busy} onClick={onConfirm}>
            {zh ? "确认" : "Confirm"}
          </Button>
        </>
      }
    >
      <div className="full-access-capabilities">
        {capabilities.map(([Icon, title, detail]) => (
          <div key={title} className="full-access-capability">
            <Icon size={23} />
            <span>
              <strong>{title}</strong>
              <small>{detail}</small>
            </span>
          </div>
        ))}
      </div>
      <p className="full-access-warning">
        {zh
          ? "这可能导致敏感数据丢失或泄露、提示注入等风险。你可以随时关闭。仅在信任当前任务时开启。"
          : "This may cause data loss, disclosure, or prompt-injection risks. You can turn it off at any time. Enable it only for trusted work."}
      </p>
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
