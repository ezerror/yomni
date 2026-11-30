import { useEffect, useReducer, useState } from "react";
import type { PluginWorkspaceModeProps } from "@yomni/contracts";
import type { GroupChat, GroupSummary } from "../shared/group-chat";
import { client } from "./client";

export function useGroupChats(
  api: PluginWorkspaceModeProps["api"],
  id?: string,
) {
  const [groups, setGroups] = useState<readonly GroupSummary[]>([]);
  const [room, setRoom] = useState<GroupChat>();
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    let alive = true;
    let running = false;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      if (!alive) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        const groups = await client.groups.list();
        if (!alive) return;
        setGroups(groups);
        const room = id ? await client.groups.get(id) : undefined;
        if (!alive) return;
        setRoom(room);
        setFailed(false);
      } catch {
        if (alive) setFailed(true);
      } finally {
        running = false;
        if (pending && alive) {
          pending = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void load();
      }, 80);
    };
    setFailed(false);
    const unsubscribe = api.onChanged(schedule);
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [api, id, revision]);
  return { groups, room: room?.id === id ? room : undefined, failed, retry };
}
