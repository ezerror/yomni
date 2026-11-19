import { useTranslation } from "react-i18next";
import type { ConnectionInspection } from "@yomni/contracts";
import { ChevronRight } from "@yomni/ui/icons";

export function ConnectionQuota({
  quota,
}: {
  quota: NonNullable<ConnectionInspection["quota"]>;
}) {
  const { t, i18n } = useTranslation("core");
  const date = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const now = Date.now();
  const window =
    quota.windows.find((item) => item.minutes === 10080) ?? quota.windows[0];
  const current =
    window &&
    (!window.resetsAt || window.resetsAt > now) &&
    now - quota.observedAt < 15 * 60_000;
  return (
    <details className="model-quota">
      <summary>
        <strong>{t("models.accountQuota")}</strong>
        {current && (
          <>
            <span className="model-quota-meter" aria-hidden>
              <i style={{ width: window.remainingPercent + "%" }} />
            </span>
            <span className="model-quota-amount">
              {t(
                window.minutes === 10080
                  ? "models.weekRemaining"
                  : "models.remaining",
              )}{" "}
              {percent.format(window.remainingPercent / 100)}
            </span>
          </>
        )}
        <ChevronRight aria-hidden size={13} />
      </summary>
      <dl className="model-quota-details">
        {quota.windows.map((window, index) => (
          <div key={index}>
            <dt>
              {window.minutes === 10080
                ? t("models.weekRemaining")
                : window.minutes % 60 === 0
                  ? t("models.hoursRemaining", { count: window.minutes / 60 })
                  : t("models.minutesRemaining", { count: window.minutes })}
            </dt>
            <dd>
              {window.resetsAt && now >= window.resetsAt
                ? t("models.refreshQuota")
                : percent.format(window.remainingPercent / 100)}
              {window.resetsAt && now < window.resetsAt && (
                <small>
                  {t("models.resetsAt", { time: date.format(window.resetsAt) })}
                </small>
              )}
            </dd>
          </div>
        ))}
        {quota.balance !== undefined && (
          <div>
            <dt>{t("models.creditBalance")}</dt>
            <dd>{quota.balance} credits</dd>
          </div>
        )}
        {quota.resetCredits !== undefined && (
          <div>
            <dt>{t("models.resetCredits")}</dt>
            <dd>{quota.resetCredits}</dd>
          </div>
        )}
      </dl>
      <small className="muted">
        {t("models.observedAt", { time: date.format(quota.observedAt) })}
      </small>
    </details>
  );
}
