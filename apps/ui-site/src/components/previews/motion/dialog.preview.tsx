import { useState } from "react";
import { Check, Plug, SlidersHorizontal } from "@anypal/ui/icons";
import { Button, Dialog, DialogNotice, DialogSection, Input, Select, Switch, useUi } from "@anypal/ui";
import { Form, FormItem } from "@anypal/ui/settings";

export default function DialogPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [simple, setSimple] = useState(false);
  const [editor, setEditor] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [service, setService] = useState("atlas");
  const [enabled, setEnabled] = useState(true);
  return <div className="demo-stack">
    <div className="demo-inline"><Button onClick={() => setSimple(true)}>{t("基础弹窗", "Basic dialog")}</Button><Button variant="primary" onClick={() => setEditor(true)}>{t("服务编辑弹窗", "Service editor dialog")}</Button></div>
    <Dialog open={simple} onOpenChange={setSimple} title={t("保存工作区", "Save workspace")} description={t("保存后可以继续编辑。", "You can keep editing after saving.")} footer={<><Button variant="quiet" onClick={() => setSimple(false)}>{t("取消", "Cancel")}</Button><Button variant="primary" onClick={() => setSimple(false)}>{t("保存", "Save")}</Button></>}><p>{t("确认保存当前工作区的改动。", "Confirm the changes to this workspace.")}</p></Dialog>
    <Dialog open={editor} onOpenChange={setEditor} size="wide" icon={<Plug size={21} />} title={t("添加连接服务", "Add connection service")} description={t("配置服务并选择使用方式。", "Configure a service and choose how to use it.")} footerStart={<span><Check size={14} /> {t("已启用 1 个连接", "1 connection enabled")}</span>} footer={<><Button variant="quiet" onClick={() => setEditor(false)}>{t("取消", "Cancel")}</Button><Button variant="primary" onClick={() => setEditor(false)}>{t("保存服务", "Save service")}</Button></>}>
      <DialogSection title={t("服务连接", "Service connection")} actions={<Button variant="quiet" onClick={() => setAdvanced(!advanced)}><SlidersHorizontal size={14} />{t("高级设置", "Advanced")}</Button>}>
        <Form columns={2}><FormItem label={t("服务", "Service")}><Select label={t("服务", "Service")} value={service} onValueChange={setService} options={[{ value: "atlas", label: "Atlas" }, { value: "north", label: "North" }]} /></FormItem><FormItem label={t("访问密钥", "Access key")}><Input label={t("访问密钥", "Access key")} hideLabel type="password" placeholder={t("输入密钥", "Enter key")} /></FormItem></Form>
        {advanced && <Form columns={2} style={{ marginTop: 18 }}><FormItem label={t("配置名称", "Profile name")}><Input label={t("配置名称", "Profile name")} hideLabel defaultValue="Atlas primary" /></FormItem><FormItem label={t("接口地址", "Endpoint")}><Input label={t("接口地址", "Endpoint")} hideLabel defaultValue="https://api.example.com" /></FormItem></Form>}
      </DialogSection>
      <DialogNotice>{t("已找到 2 个可用连接。", "2 connections are available.")}</DialogNotice>
      <DialogSection title={t("可用连接", "Available connections")} description={t("启用后可在工作区中选择。", "Enabled connections can be selected in the workspace.")}><FormItem variant="inline" label="Atlas primary" description={t("标准接口", "Standard endpoint")}><Switch label="Atlas primary" checked={enabled} onCheckedChange={setEnabled} /></FormItem></DialogSection>
    </Dialog>
  </div>;
}
