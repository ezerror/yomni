import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger, useUi } from "@modera/ui";

export default function TabsPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  return <div className="demo-tabs-gallery">
    <Section title={t("胶囊", "Pill")}>
      <Tabs defaultValue="books" variant="pill">
        <TabsList aria-label={t("书架", "Bookshelf")}>
          <TabsTrigger value="books">{t("书籍", "Books")}</TabsTrigger>
          <TabsTrigger value="notes">{t("笔记", "Notes")}</TabsTrigger>
          <TabsTrigger value="quotes">{t("摘录", "Quotes")}</TabsTrigger>
        </TabsList>
        <TabsContent value="books">{t("最近读过的书。", "Recently read books.")}</TabsContent>
        <TabsContent value="notes">{t("阅读笔记。", "Reading notes.")}</TabsContent>
        <TabsContent value="quotes">{t("收藏的摘录。", "Saved quotes.")}</TabsContent>
      </Tabs>
    </Section>
    <Section title={t("溢出", "Overflow")}>
      <Tabs defaultValue="monday" variant="pill">
        <TabsList aria-label={t("星期", "Days of the week")} wrapperClassName="demo-tabs-overflow">
          {([["monday", t("周一", "Monday")], ["tuesday", t("周二", "Tuesday")], ["wednesday", t("周三", "Wednesday")], ["thursday", t("周四", "Thursday")], ["friday", t("周五", "Friday")], ["saturday", t("周六", "Saturday")]] as const).map(([value, label]) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
    </Section>
    <Section title={t("分段", "Segment")}>
      <Tabs defaultValue="walk" variant="segment">
        <TabsList aria-label={t("出行方式", "Transport") }>
          <TabsTrigger value="walk">{t("步行", "Walk")}</TabsTrigger>
          <TabsTrigger value="bike">{t("骑行", "Cycle")}</TabsTrigger>
          <TabsTrigger value="train">{t("火车", "Train")}</TabsTrigger>
        </TabsList>
      </Tabs>
    </Section>
    <Section title={t("中性与计数", "Quiet with counts")}>
      <Tabs defaultValue="installed" variant="quiet">
        <TabsList aria-label={t("扩展", "Extensions")}>
          <TabsTrigger value="all" count={11}>{t("全部", "All")}</TabsTrigger>
          <TabsTrigger value="installed" count={8}>{t("已安装", "Installed")}</TabsTrigger>
          <TabsTrigger value="updates" count={3}>{t("更新", "Updates")}</TabsTrigger>
        </TabsList>
      </Tabs>
    </Section>
    <Section title={t("下划线", "Underline")}>
      <Tabs defaultValue="photos" variant="underline">
        <TabsList aria-label={t("相册", "Gallery")}>
          <TabsTrigger value="photos">{t("照片", "Photos")}</TabsTrigger>
          <TabsTrigger value="videos">{t("视频", "Videos")}</TabsTrigger>
          <TabsTrigger value="favorites">{t("收藏", "Favorites")}</TabsTrigger>
        </TabsList>
      </Tabs>
    </Section>
  </div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3>{title}</h3>{children}</section>;
}
