import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { scopedPlugins } from "@anypal/plugin-sdk/application-clients";
import { useEffect, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";

/** Host settings only: plugin pages cannot submit their own grants. */
export function PluginFileAccess({
  owner,
  projectId,
  canWrite,
}: {
  owner: string;
  projectId: string;
  canWrite: boolean;
}) {
  const platform = useApplicationPlatform();
  const [grants, setGrants] = useState<
    readonly { id: string; path: string; write: boolean }[]
  >([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setGrants([]);
    void scopedPlugins(projectId, undefined, platform)
      .fileAccessList({ owner: owner })
      .then((value) => {
        if (alive) setGrants(value);
      })
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
    };
  }, [owner, projectId]);
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await task();
      setGrants(
        await scopedPlugins(projectId, undefined, platform).fileAccessList({
          owner: owner,
        }),
      );
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h2>文件访问范围</h2>
      <p>
        已批准插件的项目文件权限默认作用于当前项目目录。额外目录仅在当前项目中使用，包含其子目录；读取不包含写入。
      </p>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      {grants.map((grant) => (
        <div className="capability-row" key={grant.id}>
          <div>
            <strong>{grant.path}</strong>
            <p>{grant.write ? "读取和修改" : "只读"}</p>
          </div>
          <Button
            data-tone="danger"
            variant="quiet"
            disabled={busy}
            onClick={() =>
              void run(() =>
                scopedPlugins(undefined, undefined, platform).removeFileAccess({
                  owner: owner,
                  id: grant.id,
                }),
              )
            }
          >
            撤销
          </Button>
        </div>
      ))}
      <Button
        variant="quiet"
        disabled={busy}
        onClick={() =>
          void run(() =>
            scopedPlugins(projectId, undefined, platform).chooseFileAccess({
              owner: owner,
              write: false,
            }),
          )
        }
      >
        添加只读目录
      </Button>
      {canWrite && (
        <Button
          variant="quiet"
          disabled={busy}
          onClick={() =>
            void run(() =>
              scopedPlugins(projectId, undefined, platform).chooseFileAccess({
                owner: owner,
                write: true,
              }),
            )
          }
        >
          添加读写目录
        </Button>
      )}
    </section>
  );
}
