import { useEffect, useRef, useState } from "react";
import {
  AppWindow,
  ArrowUpRight,
  Check,
  Globe,
  LoaderCircle,
} from "lucide-react";
import {
  Button,
  Dialog,
  Disclosure,
  SegmentedControl,
  Select,
  TextArea,
  TextField,
} from "@modera/ui";
import {
  SaveStatus,
  SettingsGroup,
  SettingRow,
  type SaveState,
} from "@modera/ui/settings";
import { CodeBlock } from "@modera/ui/agent";

// Product composition only. Replace demo persistence and scan with host adapters.
export default function SearchRecipe() {
  const [engine, setEngine] = useState("bing"),
    [proxy, setProxy] = useState("system"),
    [url, setUrl] = useState(""),
    [urlError, setUrlError] = useState("");
  const [browser, setBrowser] = useState("自动选择"),
    [open, setOpen] = useState(false),
    [scan, setScan] = useState<
      "idle" | "scanning" | "ready" | "empty" | "error"
    >("idle");
  const [scenario, setScenario] = useState("ready"),
    [save, setSave] = useState<SaveState>("idle"),
    [timeout, setTimeoutValue] = useState("30"),
    [blocked, setBlocked] = useState("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(saveTimer.current), []);
  useEffect(() => {
    if (scan !== "scanning" || !open) return;
    const timer = setTimeout(
      () => setScan(scenario as "ready" | "empty" | "error"),
      750,
    );
    return () => clearTimeout(timer);
  }, [scan, open, scenario]);
  function saved() {
    clearTimeout(saveTimer.current);
    setSave("saving");
    saveTimer.current = setTimeout(() => setSave("saved"), 450);
  }
  function proxyChanged(value: string) {
    setProxy(value);
    setUrlError("");
    if (value === "system" || validUrl(url)) saved();
    else setSave("idle");
  }
  function validUrl(value: string) {
    try {
      const parsed = new URL(value);
      return ["http:", "https:"].includes(parsed.protocol) && !!parsed.hostname;
    } catch {
      return false;
    }
  }
  function commitUrl() {
    if (!validUrl(url)) {
      setUrlError("请输入完整的 HTTP 或 HTTPS 地址。");
      setSave("error");
      return;
    }
    setUrlError("");
    saved();
  }
  const browsers = [
    { name: "自动选择", path: "执行时寻找可用浏览器。" },
    {
      name: "Microsoft Edge",
      path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    },
    {
      name: "Google Chrome",
      path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    },
  ];
  return (
    <div className="recipe">
      <div className="recipe-note">
        <span>组合示例 · 本地演示，不读取或保存真实配置</span>
        <Select
          label="演示检测结果"
          value={scenario}
          onValueChange={setScenario}
          options={[
            { value: "ready", label: "正常检测" },
            { value: "empty", label: "未找到浏览器" },
            { value: "error", label: "检测失败" },
          ]}
        />
      </div>
      <div className="recipe-heading">
        <div>
          <h2>搜索与网络</h2>
          <p className="mu-hint">为你的 Agent 选择信息来源与连接方式。</p>
        </div>
        <SaveStatus state={save} error={urlError || undefined} />
      </div>
      <div className="engine-choices" role="group" aria-label="默认搜索引擎">
        {[
          { id: "bing", name: "Bing", description: "广泛的网页来源" },
          { id: "duck", name: "DuckDuckGo", description: "注重隐私的检索" },
        ].map((item) => (
          <button
            key={item.id}
            className="engine-choice"
            aria-pressed={engine === item.id}
            onClick={() => {
              setEngine(item.id);
              saved();
            }}
          >
            <span className="engine-letter">{item.name.slice(0, 1)}</span>
            <span>
              <strong>{item.name}</strong>
              <small>{item.description}</small>
            </span>
            {engine === item.id && <Check size={15} />}
          </button>
        ))}
      </div>
      <SettingsGroup title="连接方式">
        <SettingRow
          label="网络代理"
          description="跟随系统，或指定独立的网络出口。"
          detail={
            proxy === "custom" ? (
              <TextField
                label="代理地址"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onBlur={commitUrl}
                placeholder="http://127.0.0.1:7890"
                error={urlError}
                hint="输入完成后保存。"
              />
            ) : undefined
          }
        >
          <SegmentedControl
            label="网络代理"
            value={proxy}
            onValueChange={proxyChanged}
            options={[
              { value: "system", label: "跟随系统" },
              { value: "custom", label: "自定义" },
            ]}
          />
        </SettingRow>
        <SettingRow label="检索浏览器" description="用于后台网页检索。">
          <Dialog
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (next) setScan("idle");
            }}
            title="选择浏览器"
            description="只决定检索环境，不影响侧栏网页预览。"
            trigger={
              <Button>
                <AppWindow size={15} />
                {browser}
                <ArrowUpRight size={14} />
              </Button>
            }
            footer={
              <>
                <span className="mu-hint">演示检测，不扫描本机</span>
                <Button
                  loading={scan === "scanning"}
                  onClick={() => setScan("scanning")}
                >
                  {scan === "idle" ? "检测可用浏览器" : "重新检测"}
                </Button>
              </>
            }
          >
            {scan === "idle" ? (
              <div className="browser-idle">
                <AppWindow size={23} />
                <strong>{browser}</strong>
                <p className="mu-hint">当前选择。检测后可指定固定版本。</p>
              </div>
            ) : scan === "scanning" ? (
              <div className="browser-idle" role="status">
                <LoaderCircle className="mu-spin" />
                <strong>正在寻找可用浏览器</strong>
                <p className="mu-hint">当前选择保持不变。</p>
              </div>
            ) : scan === "empty" ? (
              <div className="browser-idle" role="status">
                <Globe />
                <strong>未找到可用浏览器</strong>
                <p className="mu-hint">安装浏览器后可重新检测。</p>
              </div>
            ) : scan === "error" ? (
              <div className="browser-idle" role="alert">
                <strong>检测暂未完成</strong>
                <p className="mu-error">请重试，当前配置未改变。</p>
              </div>
            ) : (
              <div className="browser-results">
                {browsers.map((item) => (
                  <button
                    key={item.name}
                    className="browser-choice"
                    onClick={() => {
                      setBrowser(item.name);
                      setOpen(false);
                      saved();
                    }}
                  >
                    <AppWindow size={17} />
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.path}</small>
                    </span>
                    {browser === item.name && <Check size={15} />}
                  </button>
                ))}
              </div>
            )}
          </Dialog>
        </SettingRow>
      </SettingsGroup>
      <Disclosure title="高级设置与诊断">
        <SettingsGroup title="搜索边界">
          <SettingRow label="搜索超时" description="5–60 秒。">
            <TextField
              label="秒"
              type="number"
              min={5}
              max={60}
              value={timeout}
              onChange={(e) => setTimeoutValue(e.target.value)}
              onBlur={(e) => {
                if (e.target.checkValidity()) saved();
                else e.target.reportValidity();
              }}
            />
          </SettingRow>
          <SettingRow
            label="屏蔽域名"
            description="每行一个域名，包含其子域名。"
            detail={
              <TextArea
                label="域名列表"
                value={blocked}
                onChange={(e) => setBlocked(e.target.value)}
                onBlur={saved}
                placeholder="example.com"
              />
            }
          >
            <span className="mu-hint">可选</span>
          </SettingRow>
          <SettingRow label="搜索诊断">
            <Dialog
              title="最近的诊断"
              description="演示记录，不包含真实请求。"
              trigger={
                <Button variant="ghost">
                  查看记录
                  <ArrowUpRight size={14} />
                </Button>
              }
            >
              <CodeBlock
                label="诊断输出"
                code="读取配置 → 初始化环境 → 演示完成"
              />
            </Dialog>
          </SettingRow>
        </SettingsGroup>
      </Disclosure>
    </div>
  );
}
