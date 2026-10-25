import { Eye, EyeOff, Mail, Search } from "@anypal/ui/icons";
import { useState } from "react";
import { Input, Textarea, useUi } from "@anypal/ui";

export function InputPreview() {
  const en = useUi().locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("hunter2");
  const [query, setQuery] = useState("");
  const [show, setShow] = useState(false);
  const emailError = email.length > 0 && !email.includes("@") ? t("请输入有效的邮箱地址。", "Enter a valid email address.") : undefined;
  return <div className="demo-gallery demo-fields">
    <section><h3>{t("校验与图标", "Validation and icons")}</h3>
      <Input label={t("联系邮箱", "Contact email")} type="email" placeholder="hello@example.com" leftIcon={<Mail size={16} />} value={email} onChange={setEmail} error={emailError} reserveErrorLine />
      <Input label={t("访问密码", "Access password")} type={show ? "text" : "password"} value={password} onChange={setPassword} rightIcon={<button type="button" onClick={() => setShow((current) => !current)} aria-label={show ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>} reserveErrorLine />
      <Input label={t("搜索书名", "Search books")} leftIcon={<Search size={16} />} value={query} onChange={setQuery} success={query.length > 1} reserveErrorLine />
    </section>
    <section><h3>{t("原生属性与单位", "Native fields and units")}</h3>
      <Input label={t("冲泡时间", "Brewing time")} type="number" min={1} max={20} step={1} defaultValue={4} unit={t("分钟", "min")} />
      <Input label={t("模型上下文窗口", "Model context window")} type="number" min={16000} max={2000000} defaultValue={128000} suggestions={[32000,64000,128000,256000,1000000].map((value) => ({ value, label: `${value.toLocaleString()} tokens` }))} hint={t("可直接输入，也可从提示中选择。", "Type any value or choose a suggestion.")} />
      <Input label={t("会员编号", "Member ID")} disabled value="AB-2048" readOnly />
      <Textarea label={t("旅行笔记", "Travel notes")} rows={3} placeholder={t("写下想去的地方", "Places you'd like to visit")} />
    </section>
  </div>;
}
export default InputPreview;
