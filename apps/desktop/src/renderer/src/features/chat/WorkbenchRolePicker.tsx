import { useEffect, useState } from "react";
import { RotateCcw } from "@anypal/ui/icons";
import { ChatToolbarButton } from "@anypal/ui/chat";
import type { PluginUiRequest } from "@anypal/contracts";

export function WorkbenchRolePicker({
  request,
  roleId,
  disabled,
  zh,
  draft,
  onChange,
}: {
  request: PluginUiRequest;
  roleId: string | undefined;
  disabled: boolean;
  zh: boolean;
  draft?: boolean;
  onChange(roleId?: string): void;
}): React.JSX.Element {
  const [roles, setRoles] = useState<
    readonly { id: string; name: string; description: string }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setRoles([]);
    setError("");
    void window.pal.plugins
      .roleTaskCatalog({
        id: request.id,
        projectId: request.projectId!,
        sessionId: "",
        locale: request.locale,
      })
      .then((value) => {
        if (alive) setRoles(value);
      })
      .catch((cause) => {
        if (alive) setError(String(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [request.id, request.projectId, request.locale, revision]);
  const selected = roles.find((role) => role.id === roleId);
  const label = draft
    ? zh
      ? "当前草稿角色"
      : "Current draft role"
    : zh
      ? "新独立问题的角色"
      : "Role for new independent questions";
  return (
    <div className="native-workbench-role">
      <label>
        <span>{label}</span>
        <select
          aria-label={label}
          value={roleId ?? ""}
          disabled={disabled || loading || !!error}
          onChange={(event) => onChange(event.target.value || undefined)}
        >
          <option value="">{zh ? "默认智能体" : "Default agent"}</option>
          {roleId && !selected && (
            <option value={roleId} disabled>
              {loading
                ? zh
                  ? "读取角色…"
                  : "Loading role…"
                : zh
                  ? "角色已不可用"
                  : "Role unavailable"}
            </option>
          )}
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </label>
      <ChatToolbarButton
        title={zh ? "刷新角色" : "Refresh roles"}
        aria-label={zh ? "刷新角色" : "Refresh roles"}
        disabled={loading || disabled}
        onClick={() => refresh((value) => value + 1)}
      >
        <RotateCcw size={14} />
      </ChatToolbarButton>
      {selected?.description && <p>{selected.description}</p>}
      {error && (
        <p role="alert" className="run-error">
          {error}
        </p>
      )}
    </div>
  );
}
