import { useState } from "react";
import { Bookmark, Cookie, Download, Globe, History, KeyRound, Upload } from "@anypal/ui/icons";
import { ActionTile, Button, Dialog, Input, Select, Switch, type Locale } from "@anypal/ui";
import { Form, FormItem, SettingsPage, SettingsPanel, SettingsSummary } from "@anypal/ui/settings";

/** Preview data only. Browser scanning and imports belong to the host application. */
export default function BrowserSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [startPage, setStartPage] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [manager, setManager] = useState("");
  const [profile, setProfile] = useState("chrome");
  const [closedBrowser, setClosedBrowser] = useState(false);
  const [passwords, setPasswords] = useState(true);
  const [cookies, setCookies] = useState(false);
  const [bookmarks, setBookmarks] = useState(true);
  const [message, setMessage] = useState("");
  const managerTitle: Record<string, string> = { bookmarks: t("书签管理器", "Bookmarks"), passwords: t("密码管理器", "Passwords"), history: t("浏览历史", "History"), cookies: t("Cookie 导入", "Import cookies") };
  const metrics = [
    { icon: <KeyRound size={16} />, value: "12", label: t("已保存密码", "Saved passwords") },
    { icon: <Cookie size={16} />, value: "38", label: t("本机 Cookie", "Browser cookies") },
    { icon: <Bookmark size={16} />, value: "64", label: t("书签", "Bookmarks") },
    { icon: <Globe size={16} />, value: startPage || t("空白页", "Blank page"), label: t("起始页", "Start page"), title: startPage },
  ];
  return <div className="sample-surface"><SettingsPage title={t("浏览器设置", "Browser settings")} description={t("设置起始页，查看本机浏览数据。", "Set a start page and review local browser data.")}>
    <SettingsSummary items={metrics} />
    <SettingsPanel variant={"preferences"} title={t("偏好设置", "Preferences")}>
      <Form columns={1}>
      <FormItem variant={"inline"} span={1} label={t("起始页", "Start page")} description={t("新标签页打开时显示；留空则显示空白页。", "Shown in new tabs; leave empty for a blank page.")}><Input label={t("起始页", "Start page")} hideLabel type="url" placeholder="https://example.com" leftIcon={<Globe size={15} />} value={startPage} onChange={setStartPage} /></FormItem>
      <FormItem variant="inline" label={t("从其他浏览器导入", "Import from another browser")} description={t("选择浏览器配置和需要迁移的数据。", "Choose a browser profile and the data to bring over.")}><Button variant="outline" onClick={() => setImportOpen(true)}><Download size={14} />{t("打开导入", "Open import")}</Button></FormItem>
      </Form>
    </SettingsPanel>
    {message && <p className="sample-browser-message" role="status">{message}</p>}
    <section className="sample-browser-managers"><header><h2>{t("浏览数据", "Browsing data")}</h2><p>{t("管理浏览器中保存的个人数据。", "Manage personal data stored by the browser.")}</p></header><div className="sample-browser-manager-grid">
      {[["bookmarks", Bookmark, t("书签管理器", "Bookmarks"), t("整理文件夹、搜索和编辑收藏", "Organize, search and edit bookmarks")], ["passwords", KeyRound, t("密码管理器", "Passwords"), t("管理本机保存的密码", "Manage locally saved passwords")], ["history", History, t("浏览历史", "History"), t("查看和清理访问记录", "Review browsing activity")], ["cookies", Upload, t("Cookie 导入", "Import cookies"), t("导入浏览器导出的 JSON 文件", "Import an exported JSON file")]].map(([id, Icon, title, description]) => { const IconComponent = Icon as typeof Bookmark; return <ActionTile key={id as string} icon={<IconComponent size={18} />} title={title as string} description={description as string} onClick={() => setManager(id as string)} />; })}
    </div></section>
    <Dialog open={importOpen} onOpenChange={setImportOpen} title={t("从浏览器导入", "Import from browser")} description={t("选择浏览器及要导入的数据。", "Choose a browser and the data to import.")} footer={<><Button variant="quiet" onClick={() => setImportOpen(false)}>{t("取消", "Cancel")}</Button><Button variant="primary" disabled={!closedBrowser || ![passwords, cookies, bookmarks].some(Boolean)} onClick={() => { setMessage(t("这是预览数据，未进行实际导入。", "Preview only; no data was imported.")); setImportOpen(false); }}>{t("导入所选", "Import selected")}</Button></>}>
      <div className="sample-browser-import"><Form><FormItem label={t("浏览器配置", "Browser profile")}><Select label={t("浏览器配置", "Browser profile")} value={profile} onValueChange={setProfile} options={[{ value: "chrome", label: "Google Chrome · Default" }, { value: "edge", label: "Microsoft Edge · Profile 1" }]} /></FormItem><p>{t("导入前请关闭所选浏览器，确保数据完整。", "Close the selected browser first to keep its data complete.")}</p><FormItem variant="inline" label={t("我已关闭所选浏览器", "I have closed the selected browser")}><Switch label={t("我已关闭所选浏览器", "I have closed the selected browser")} checked={closedBrowser} onCheckedChange={setClosedBrowser} /></FormItem><FormItem variant="inline" label={t("导入密码（12）", "Import passwords (12)")}><Switch label={t("导入密码（12）", "Import passwords (12)")} checked={passwords} onCheckedChange={setPasswords} /></FormItem><FormItem variant="inline" label={t("导入 Cookie（38）", "Import cookies (38)")}><Switch label={t("导入 Cookie（38）", "Import cookies (38)")} checked={cookies} onCheckedChange={setCookies} /></FormItem><FormItem variant="inline" label={t("导入书签（64）", "Import bookmarks (64)")}><Switch label={t("导入书签（64）", "Import bookmarks (64)")} checked={bookmarks} onCheckedChange={setBookmarks} /></FormItem></Form></div>
    </Dialog>
    <Dialog open={Boolean(manager)} onOpenChange={(open) => { if (!open) setManager(""); }} title={managerTitle[manager] ?? t("浏览数据", "Browsing data")} description={t("此入口演示通用管理组件的组合。", "This entry previews a reusable management action.")}><p>{t("真实数据管理由浏览器插件提供。", "Real data management is provided by the browser plugin.")}</p></Dialog>
  </SettingsPage></div>;
}
