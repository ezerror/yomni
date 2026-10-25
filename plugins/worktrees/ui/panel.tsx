import React, { useState } from "react";
import type { PluginSurfaceSnapshot } from "@anypal/contracts";
import { Button, Input, Textarea, Select, Dialog, UiProvider, Tooltip } from "@anypal/ui";
import type { PanelData } from "../src/index";
import type { Mode } from "../src/worktrees";

const states: Record<string, string> = { ready: "已检出", pending: "待检出", creating: "创建中", error: "需检查", external: "现有工作树" };
const formatTime = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
export function WorktreesPanel({ snapshot, act, busy }: { snapshot: PluginSurfaceSnapshot; act: (id: string, value?: string) => Promise<boolean>; busy: boolean }) {
  const data = snapshot.view.data as PanelData;
  const [create, setCreate] = useState(false);
  const [name, setName] = useState("");
  const [ref, setRef] = useState("HEAD");
  const [branch, setBranch] = useState("");
  const [mode, setMode] = useState<Mode>("full");
  const [directories, setDirectories] = useState("");
  const [workers, setWorkers] = useState(String(data.workers));
  const [switchId, setSwitchId] = useState<string>();
  const [switchRef, setSwitchRef] = useState("");
  const [detached, setDetached] = useState("branch");
  const running = busy || data.job?.state === "running";
  const colors = Object.fromEntries(Object.entries(snapshot.theme?.colors ?? {}).map(([key, value]) => [`--mu-${key}`, value])) as React.CSSProperties;
  return <UiProvider theme={snapshot.theme?.mode ?? "light"} density="compact" motion="reduced" locale="zh-CN" style={colors}>
    <main className="worktrees-panel">
      <header><h1>工作树</h1><span className="muted">{data.entries.length} 个</span>{data.currentResourceId && <Button variant="quiet" size="small" disabled={running} onClick={() => void act("unbind")}>切回项目</Button>}<Button variant="quiet" size="small" disabled={busy} onClick={() => void act("refresh")}>刷新</Button><Button size="small" variant="primary" disabled={running || Boolean(data.error)} onClick={() => { setWorkers(String(data.workers)); setCreate(true); }}>创建</Button></header>
      {data.error && <p role="alert" className="notice">{data.error}</p>}
      {data.job && <div role="status" className={`job ${data.job.state}`}><span>{data.job.state === "running" ? `${data.job.label}…` : data.job.message}</span><span className="muted">{formatTime(data.job.elapsedMs)}</span>{data.job.state === "running" && <Button size="small" variant="quiet" onClick={() => void act("cancel")}>取消</Button>}</div>}
      <div className="tree-list">{data.entries.map(entry => <article key={entry.id}>
        <div className="tree-heading"><h2>{entry.name}</h2><span className="muted">{entry.primary ? "主工作区" : entry.current ? "当前对话" : entry.usedCount ? `${entry.usedCount} 个对话使用中` : entry.locked ? "已锁定" : entry.prunable ? "目录不可用" : states[entry.state]}</span></div>
        <div className="branch">{entry.branch ?? `分离 HEAD · ${entry.head.slice(0, 8)}`}</div>
        <footer><div className="muted">{entry.timing && <Tooltip content="登记与检出分别计时；总耗时还包含检查和保存记录。"><span tabIndex={0}>创建 {formatTime(entry.timing.totalMs)} · 检出 {formatTime(entry.timing.checkoutMs)}</span></Tooltip>}{entry.mode === "sparse" && <span> · 稀疏目录</span>}</div>
          <div className="row-actions"><Button size="small" variant="quiet" disabled={busy} onClick={() => void act("copy", JSON.stringify({ id: entry.id }))}>复制路径</Button>
            {!entry.primary && !entry.prunable && ["ready", "external"].includes(entry.state) && <>
              <Button size="small" variant="quiet" disabled={running} onClick={() => void act("new-conversation", JSON.stringify({ id: entry.id }))}>新对话</Button>
              {data.hasSession && !entry.current && <Button size="small" variant="quiet" disabled={running} onClick={() => void act("bind", JSON.stringify({ id: entry.id }))}>用于当前对话</Button>}
            </>}
            {entry.managed && !entry.primary && <>
              {entry.state === "pending" && <Button size="small" disabled={running} onClick={() => void act("materialize", JSON.stringify({ id: entry.id }))}>检出文件</Button>}
              {entry.state === "ready" && <Button size="small" variant="quiet" disabled={running || entry.locked} onClick={() => { setSwitchId(entry.id); setSwitchRef(""); setDetached("branch"); }}>切换分支</Button>}
              <Button size="small" variant="quiet" disabled={running || entry.locked || entry.usedCount > 0} onClick={() => void act("remove", JSON.stringify({ id: entry.id }))}>移除</Button>
            </>}
          </div>
        </footer>
      </article>)}</div>
      {!data.error && <p className="footnote">运行中的对话不能切换工作区；移除前请先切换使用此工作树的对话。</p>}
      <Dialog open={create} onOpenChange={value => { if (!busy) setCreate(value); }} title="创建工作树" size="compact" footer={<><Button size="small" disabled={busy} onClick={() => setCreate(false)}>取消</Button><Button size="small" variant="primary" disabled={running || !name.trim() || !ref.trim() || (mode === "sparse" && !directories.trim())} onClick={async () => {
        const input = { name, ref, mode, workers: Number(workers), ...(branch.trim() ? { branch: branch.trim() } : {}), ...(mode === "sparse" ? { directories: directories.split(/\r?\n/).map(value => value.trim()).filter(Boolean) } : {}) };
        if (await act("create", JSON.stringify(input))) { setCreate(false); setName(""); setBranch(""); }
      }}>创建</Button></>}>
        <div className="tree-form"><Input label="名称" value={name} maxLength={80} onChange={setName} placeholder="例如：登录功能" /><Input label="起点分支或提交" value={ref} maxLength={250} onChange={setRef} suggestions={data.branches} /><Input label="新分支（可选）" hint="留空使用分离 HEAD，现有分支保持不变。" value={branch} maxLength={200} onChange={setBranch} placeholder="feature/login" />
          <Select label="检出方式" value={mode} options={[{ value: "full", label: "完整检出" }, { value: "deferred", label: "延迟检出" }, { value: "sparse", label: "按目录检出" }]} onValueChange={value => setMode(value as Mode)} />
          {mode === "deferred" && <p className="form-note">只登记工作树，暂不写出文件。使用前需点击“检出文件”。</p>}
          {mode === "sparse" && <Textarea label="需要检出的目录" hint="每行一个仓库内相对目录；根目录文件也会检出。" rows={3} value={directories} onChange={event => setDirectories(event.target.value)} placeholder={"packages/core\napps/desktop"} />}
          <Select label="检出进程数" value={workers} options={[{ value: "1", label: "1 · 串行" }, { value: "2", label: "2" }, { value: "4", label: "4" }, { value: "8", label: "8" }, { value: "0", label: "自动 · 使用可用 CPU" }]} onValueChange={setWorkers} />
        </div>
      </Dialog>
      <Dialog open={Boolean(switchId)} onOpenChange={value => { if (!value && !busy) setSwitchId(undefined); }} title="切换工作树分支" size="compact" footer={<><Button size="small" disabled={busy} onClick={() => setSwitchId(undefined)}>取消</Button><Button size="small" variant="primary" disabled={running || !switchRef.trim()} onClick={async () => { if (await act("checkout", JSON.stringify({ id: switchId, ref: switchRef.trim(), detached: detached === "commit" }))) setSwitchId(undefined); }}>检出</Button></>}>
        <div className="tree-form"><Select label="目标类型" value={detached} onValueChange={setDetached} options={[{ value: "branch", label: "现有本地分支" }, { value: "commit", label: "提交或标签 · 分离 HEAD" }]} /><Input label="分支或提交" value={switchRef} maxLength={250} onChange={setSwitchRef} suggestions={data.branches} /><p className="form-note">有本地改动时会停止切换，请先提交或备份。</p></div>
      </Dialog>
    </main>
  </UiProvider>;
}
