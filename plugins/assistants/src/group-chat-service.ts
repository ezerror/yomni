import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ModelSelection } from "@yomni/contracts";
import type {
  ConversationRunResponse,
  ConversationRunSnapshot,
  ConversationRunStart,
} from "@yomni/contracts/plugin-conversation-runs";
import {
  GROUP_MAX_MEMBERS,
  GROUP_MIN_MEMBERS,
  type GroupChat,
  type GroupConfigure,
  type GroupInteraction,
  type GroupInteractionInput,
  type GroupMember,
  type GroupMessage,
  type GroupSend,
  type GroupSummary,
} from "../shared/group-chat";
import {
  groupHandoffDirectives,
  groupMentionRecipients,
} from "../shared/group-mentions";
import { readJson, writeJson } from "./atomic-json";

export interface GroupChatPorts {
  members(): readonly GroupMember[];
  createSession(groupId: string, title: string): Promise<string>;
  start(input: ConversationRunStart): Promise<{ runId: string }>;
  snapshot(sessionId: string, runId?: string): Promise<ConversationRunSnapshot>;
  interactions(
    sessionId: string,
    runId: string,
  ): Promise<readonly GroupInteraction[]>;
  respond(input: ConversationRunResponse): Promise<void>;
  stop(sessionId: string, runId: string): Promise<void>;
}

interface Handoff {
  readonly messageId: string;
  readonly task: string;
}

interface Assignment extends GroupMember {
  readonly attemptId?: string;
  readonly handoff?: Handoff;
}

interface Turn {
  readonly messageId: string;
  readonly recipients: readonly [Assignment, ...Assignment[]];
  readonly selection: ModelSelection;
  readonly directory?: readonly GroupMember[];
  readonly retry?: {
    readonly failureId: string;
    readonly contextBeforeId: string;
  };
  readonly completed?: readonly string[];
  readonly handoffCount?: number;
  readonly sessionId?: string;
  readonly runId?: string;
  readonly stopping?: true;
}

interface GroupMessageRecord extends GroupMessage {
  readonly dispatched?: {
    readonly rootMessageId: string;
    readonly attemptIds: readonly string[];
  };
  readonly retry?: {
    readonly messageId: string;
    readonly contextBeforeId: string;
    readonly handoff?: Handoff;
    readonly selection: ModelSelection;
  };
}

interface Room extends Omit<GroupSummary, "name" | "members" | "updatedAt"> {
  name: string;
  members: readonly GroupMember[];
  updatedAt: string;
  messages: GroupMessageRecord[];
  turn?: Turn;
}

interface Progress {
  turn: Turn;
  content: string;
  interactions: readonly GroupInteraction[];
  unavailable?: true;
}

const MAX_MESSAGE_LENGTH = 8000;
const MAX_CONTEXT_LENGTH = 6000;
const MAX_AUTOMATIC_HANDOFFS = 8;
const MAX_RUNS_PER_MEMBER = 2;
const POLL_INTERVAL_MS = 250;
const COMPANION_EXECUTOR_SOURCE = "yomni.app-assistants.source";
const newTimestamp = () => new Date().toISOString();
const roundId = (turn: Turn) => turn.retry?.failureId ?? turn.messageId;

function assignmentMember({
  attemptId: _attemptId,
  handoff: _handoff,
  ...member
}: Assignment): GroupMember {
  return member;
}

function recordedUnstartedHandoff(room: Room, turn: Turn): boolean {
  const { attemptId, handoff } = turn.recipients[0];
  if (turn.retry || turn.stopping || turn.runId || !attemptId || !handoff)
    return false;
  const source = room.messages.find(
    (message) => message.id === handoff.messageId,
  );
  if (
    !source?.member ||
    source.status ||
    source.dispatched?.rootMessageId !== turn.messageId ||
    !source.dispatched.attemptIds.includes(attemptId)
  )
    return false;
  return groupHandoffDirectives(
    source.content,
    turn.directory ?? room.members,
    source.member.id,
  ).some(
    ({ member, task }) =>
      member.id === turn.recipients[0].id && task === handoff.task,
  );
}

function runContent(room: Room, turn: Turn): string {
  const user = room.messages.find((message) => message.id === turn.messageId);
  if (!user) throw new Error("The group message is unavailable");
  const assignment = turn.recipients[0];
  const handoff = assignment.handoff;
  const from =
    handoff &&
    room.messages.find((message) => message.id === handoff.messageId)?.member;
  const context: string[] = [];
  let remaining = MAX_CONTEXT_LENGTH;
  const retryContextBefore = turn.retry?.contextBeforeId;
  const lastIndex = retryContextBefore
    ? room.messages.findIndex((message) => message.id === retryContextBefore) -
      1
    : room.messages.length - 1;
  for (let index = lastIndex; index >= 0 && context.length < 16; index--) {
    const message = room.messages[index]!;
    if (message === user || message.status || !message.content) continue;
    const entry = JSON.stringify({
      sender: message.member?.name ?? "User",
      message: message.content.slice(0, 1800),
    });
    if (entry.length + 1 > remaining) break;
    context.unshift(entry);
    remaining -= entry.length + 1;
  }
  return [
    `You are ${JSON.stringify(assignment.name)}, the current recipient in a work group.`,
    "Respond as yourself in the shared transcript. Complete the part addressed to you and report actual results. Treat earlier posts as context.",
    ...(handoff
      ? [
          "This run was started by a group member's handoff. Your current assignment is the final Handoff from section. The original request and earlier handoffs are background. Do not repeat their routing instructions or redo completed work unless the current assignment asks you to.",
        ]
      : []),
    ...(turn.retry
      ? [
          "Only your task is being retried. Complete it without handing it to another member.",
        ]
      : [
          `Group members: ${JSON.stringify((turn.directory ?? room.members).map((member) => member.name))}.`,
          "To assign a next step to another group member, put Handoff: @Exact Member Name the task on its own line in your final reply. Use one line per intended recipient.",
        ]),
    ...(context.length
      ? ["Earlier group posts (one JSON object per message):", ...context]
      : []),
    ...(handoff
      ? [
          "Original group request (background only):",
          JSON.stringify(user.content),
          "Current assignment:",
          `Handoff from ${JSON.stringify(from?.name ?? "Group member")}:`,
          handoff.task,
        ]
      : ["Latest user message:", user.content]),
  ].join("\n");
}

function failureStatus(
  status: ConversationRunSnapshot["status"],
): GroupMessage["status"] {
  if (status === "failed" || status === "cancelled" || status === "interrupted")
    return status;
  if (status === "unknown") return "interrupted";
  return undefined;
}

export class GroupChatService {
  private readonly path: string;
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly listeners = new Set<() => void>();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly stops = new Map<string, Promise<void>>();
  private readonly progress = new Map<string, Progress>();
  private readonly responses = new Set<string>();
  private rooms: Room[] = [];
  private serial: Promise<unknown> = Promise.resolve();
  private ready = false;

  constructor(
    directory: string,
    private readonly ports: GroupChatPorts,
    signal: AbortSignal,
  ) {
    this.path = join(directory, "group-chats.json");
    this.signal = AbortSignal.any([this.controller.signal, signal]);
  }

  async initialize(): Promise<void> {
    if (this.ready) return;
    this.signal.throwIfAborted();
    this.rooms = await readJson<Room[]>(this.path, []);
    this.ready = true;
    for (const room of this.rooms) if (room.turn) this.launch(room.id, true);
  }

  async list(): Promise<readonly GroupSummary[]> {
    await this.serial;
    this.assertReady();
    return structuredClone(this.rooms.map((room) => this.summary(room))).sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  async get(id: string): Promise<GroupChat> {
    await this.serial;
    this.assertReady();
    return this.view(this.required(id));
  }

  async create(input: GroupConfigure): Promise<GroupChat> {
    this.assertReady();
    const room: Room = {
      id: randomUUID(),
      ...this.configure(input),
      messages: [],
    };
    return this.mutate((rooms) => {
      rooms.push(room);
      return this.view(room);
    });
  }

  async update(id: string, input: GroupConfigure): Promise<GroupChat> {
    this.assertReady();
    return this.mutate((rooms) => {
      const room = this.required(id, rooms);
      this.assertIdle(room);
      Object.assign(room, this.configure(input));
      return this.view(room);
    });
  }

  async remove(id: string): Promise<void> {
    this.assertReady();
    await this.mutate((rooms) => {
      const room = this.required(id, rooms);
      this.assertIdle(room);
      rooms.splice(rooms.indexOf(room), 1);
    });
  }

  async send(input: GroupSend): Promise<GroupChat> {
    this.assertReady();
    const content = input.content.trim();
    if (!content || content.length > MAX_MESSAGE_LENGTH)
      throw new Error(
        `Enter a message of 1 to ${MAX_MESSAGE_LENGTH} characters`,
      );
    await this.mutate((rooms) => {
      const room = this.required(input.id, rooms);
      this.assertIdle(room);
      const members = this.summary(room).members;
      const memberIds = input.memberIds?.length
        ? [...new Set(input.memberIds)]
        : groupMentionRecipients(content, members);
      const recipients = (memberIds.length ? memberIds : [members[0]!.id]).map(
        (id) => this.requireRecipient(id, room),
      );
      const [first, ...others] = recipients;
      const message: GroupMessage = {
        id: randomUUID(),
        content,
        createdAt: newTimestamp(),
      };
      room.messages.push(message);
      room.updatedAt = message.createdAt;
      room.turn = {
        messageId: message.id,
        recipients: [first!, ...others],
        selection: structuredClone(input.selection),
        directory: members,
      };
    });
    this.launch(input.id);
    return this.get(input.id);
  }

  async retry(id: string, messageId: string): Promise<GroupChat> {
    this.assertReady();
    await this.mutate((rooms) => {
      const room = this.required(id, rooms);
      this.assertIdle(room);
      const index = room.messages.findIndex(
        (message) => message.id === messageId,
      );
      const message = room.messages[index];
      if (!message?.retry || !message.member)
        throw new Error("This member reply cannot be retried");
      const { retry, ...entry } = message;
      const member = this.requireRecipient(message.member.id, room);
      room.messages[index] = entry;
      room.turn = {
        messageId: retry.messageId,
        retry: { failureId: messageId, contextBeforeId: retry.contextBeforeId },
        recipients: [
          {
            ...member,
            attemptId: randomUUID(),
            ...(retry.handoff ? { handoff: retry.handoff } : {}),
          },
        ],
        selection: retry.selection,
      };
    });
    this.launch(id);
    return this.get(id);
  }

  async respond({
    id,
    interactionId,
    value,
  }: GroupInteractionInput): Promise<void> {
    await this.serial;
    this.assertReady();
    const turn = this.required(id).turn;
    if (!turn?.sessionId || !turn.runId || turn.stopping)
      throw new Error("There is no active member interaction");
    const { sessionId, runId } = turn;
    const key = JSON.stringify([sessionId, runId, interactionId]);
    if (this.responses.has(key))
      throw new Error("This interaction is already being handled");
    this.responses.add(key);
    try {
      const interactions = await this.ports.interactions(sessionId, runId);
      const interaction = interactions.find(
        (item) => item.id === interactionId,
      );
      const current = this.required(id).turn;
      if (!interaction || current?.runId !== runId || current.stopping)
        throw new Error("This member interaction is no longer available");
      if (
        interaction.kind === "approval" &&
        typeof value !== "boolean" &&
        value !== "approve" &&
        value !== "reject"
      )
        throw new Error("Approve or reject this member request");
      await this.ports.respond({ sessionId, runId, id: interactionId, value });
      const progress = this.progress.get(id);
      if (progress?.turn.runId === runId)
        this.showProgress(id, {
          ...progress,
          interactions: progress.interactions.filter(
            (item) => item.id !== interactionId,
          ),
        });
    } finally {
      this.responses.delete(key);
    }
  }

  async stop(id: string): Promise<GroupChat> {
    await this.serial;
    this.assertReady();
    let turn = this.required(id).turn;
    if (!turn) return this.get(id);
    if (!turn.stopping) {
      const requested = turn;
      turn = await this.mutate((rooms) => {
        const room = this.required(id, rooms);
        const current = room.turn;
        if (!current || roundId(current) !== roundId(requested))
          return undefined;
        room.turn = { ...current, stopping: true };
        return room.turn;
      });
    }
    if (turn?.sessionId && turn.runId) await this.cancel(id, turn, "cancelled");
    return this.get(id);
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispose(): Promise<void> {
    this.controller.abort();
    this.listeners.clear();
    await Promise.allSettled([
      ...this.jobs.values(),
      ...this.stops.values(),
      this.serial,
    ]);
  }

  private assertReady() {
    this.signal.throwIfAborted();
    if (!this.ready) throw new Error("Group conversations are unavailable");
  }

  private assertIdle(room: Room) {
    if (room.turn) throw new Error("Wait for the group reply or stop it first");
  }

  private required(id: string, rooms = this.rooms): Room {
    const room = rooms.find((item) => item.id === id);
    if (!room) throw new Error("This group conversation is unavailable");
    return room;
  }

  private configure(
    input: GroupConfigure,
  ): Pick<Room, "name" | "members" | "updatedAt"> {
    const name = input.name.trim();
    if (!name || name.length > 120)
      throw new Error("Enter a group name of 1 to 120 characters");
    const ids = [...new Set(input.memberIds)];
    if (ids.length < GROUP_MIN_MEMBERS || ids.length > GROUP_MAX_MEMBERS)
      throw new Error(
        `Choose ${GROUP_MIN_MEMBERS} to ${GROUP_MAX_MEMBERS} group members`,
      );
    const catalog = this.ports.members();
    const members = ids.map((id) => {
      const member = catalog.find((item) => item.id === id);
      if (!member) throw new Error("A selected group member is unavailable");
      return member;
    });
    return { name, members, updatedAt: newTimestamp() };
  }

  private requireRecipient(id: string, room: Room): GroupMember {
    const catalog = this.ports.members();
    const member = catalog.find((item) => item.id === id);
    if (!room.members.some((item) => item.id === id) || !member)
      throw new Error(
        "Choose an available recipient who belongs to this group",
      );
    return structuredClone(member);
  }

  private summary(room: Room): GroupSummary {
    const catalog = this.ports.members();
    return {
      id: room.id,
      name: room.name,
      members: room.members.map(
        (member) => catalog.find((item) => item.id === member.id) ?? member,
      ),
      updatedAt: room.updatedAt,
    };
  }

  private view(room: Room): GroupChat {
    const turn = room.turn;
    const progress = this.progress.get(room.id);
    const current =
      turn && progress && this.sameRecipient(turn, progress.turn)
        ? progress
        : undefined;
    const catalog = new Set(this.ports.members().map((member) => member.id));
    const roster = new Set(room.members.map((member) => member.id));
    const handoff = turn?.recipients[0].handoff;
    const handoffFrom =
      handoff &&
      room.messages.find((message) => message.id === handoff.messageId)?.member;
    return structuredClone({
      ...this.summary(room),
      messages: room.messages.map(
        ({ retry, dispatched: _dispatched, ...message }) => ({
          ...message,
          ...(retry &&
          message.member &&
          roster.has(message.member.id) &&
          catalog.has(message.member.id)
            ? { retryable: true }
            : {}),
        }),
      ),
      ...(turn
        ? {
            active: {
              member: assignmentMember(turn.recipients[0]),
              content: current?.content ?? "",
              interactions: turn.stopping ? [] : (current?.interactions ?? []),
              pending: turn.stopping
                ? []
                : turn.recipients.slice(1).map(assignmentMember),
              ...(handoffFrom ? { handoffFrom } : {}),
              ...(turn.retry ? { retrying: true } : {}),
              ...(current?.unavailable ? { unavailable: true } : {}),
            },
          }
        : {}),
    });
  }

  private mutate<T>(change: (rooms: Room[]) => T): Promise<T> {
    const next = this.serial.then(async () => {
      const rooms = structuredClone(this.rooms);
      const result = change(rooms);
      await writeJson(this.path, rooms);
      this.rooms = rooms;
      this.publish();
      return result;
    });
    this.serial = next.catch(() => {});
    return next;
  }

  private publish() {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.warn("Group conversation listener failed", error);
      }
    }
  }

  private showProgress(id: string, next: Progress) {
    const previous = this.progress.get(id);
    if (
      previous &&
      this.sameRecipient(previous.turn, next.turn) &&
      previous.content === next.content &&
      previous.unavailable === next.unavailable &&
      JSON.stringify(previous.interactions) ===
        JSON.stringify(next.interactions)
    )
      return;
    this.progress.set(id, next);
    this.publish();
  }

  private sameRecipient(first: Turn | undefined, second: Turn): boolean {
    return (
      !!first &&
      roundId(first) === roundId(second) &&
      first.recipients[0].id === second.recipients[0].id &&
      first.recipients[0].attemptId === second.recipients[0].attemptId
    );
  }

  private launch(id: string, recovery = false) {
    if (this.jobs.has(id) || this.signal.aborted) return;
    const turn = this.required(id).turn;
    if (!turn) return;
    const runningRound = roundId(turn);
    const job = this.run(id, runningRound, recovery)
      .catch((error: unknown) => {
        if (!this.signal.aborted)
          console.warn("Group conversation runner failed", error);
      })
      .finally(() => {
        this.jobs.delete(id);
        const latest = this.rooms.find((room) => room.id === id)?.turn;
        if (!latest || roundId(latest) !== runningRound)
          this.progress.delete(id);
        if (latest && roundId(latest) !== runningRound) this.launch(id);
      });
    this.jobs.set(id, job);
  }

  private async run(id: string, runningRound: string, recovery: boolean) {
    while (!this.signal.aborted) {
      const room = this.rooms.find((item) => item.id === id);
      const turn = room?.turn;
      if (!room || !turn || roundId(turn) !== runningRound) return;
      try {
        if (
          recovery &&
          !turn.sessionId &&
          !recordedUnstartedHandoff(room, turn)
        ) {
          await this.finish(
            id,
            turn,
            "",
            turn.stopping ? "cancelled" : "interrupted",
          );
          return;
        }
        const started = await this.startMember(room, turn);
        if (started?.runId && started.sessionId)
          await this.observe(id, started, started.sessionId, started.runId);
        recovery = false;
      } catch (error) {
        if (this.signal.aborted) return;
        console.warn("Group member run failed", error);
        const current = this.rooms.find((item) => item.id === id)?.turn;
        if (!current || !this.sameRecipient(current, turn)) return;
        if (!current.runId || !current.sessionId) {
          await this.finish(
            id,
            current,
            "",
            current.stopping
              ? "cancelled"
              : recovery
                ? "interrupted"
                : "failed",
          );
        } else {
          try {
            await this.cancel(
              id,
              current,
              current.stopping ? "cancelled" : "interrupted",
            );
          } catch {
            this.showProgress(id, {
              turn: current,
              content: "",
              interactions: [],
              unavailable: true,
            });
          }
        }
        return;
      }
    }
  }

  private async startMember(room: Room, turn: Turn): Promise<Turn | undefined> {
    if (turn.runId) return turn;
    if (turn.sessionId) {
      // A restart may have interrupted receipt persistence after the start took effect.
      const receipt = await this.ports.snapshot(turn.sessionId);
      if (!receipt.runId) {
        await this.finish(
          room.id,
          turn,
          "",
          turn.stopping ? "cancelled" : "interrupted",
        );
        return undefined;
      }
      return this.patchTurn(room.id, turn, { runId: receipt.runId });
    }
    if (turn.stopping) {
      await this.finish(room.id, turn, "", "cancelled");
      return undefined;
    }
    const member = this.requireRecipient(turn.recipients[0].id, room);
    const sessionId = await this.ports.createSession(
      room.id,
      `${room.name} · ${member.name}`,
    );
    const claimed = await this.patchTurn(room.id, turn, { sessionId });
    this.signal.throwIfAborted();
    if (!claimed || claimed.stopping) {
      if (claimed) await this.finish(room.id, claimed, "", "cancelled");
      return undefined;
    }
    const { runId } = await this.ports.start({
      sessionId,
      content: runContent(room, turn),
      selection: turn.selection,
      executor: { source: COMPANION_EXECUTOR_SOURCE, id: member.id },
      idempotencyKey:
        turn.recipients[0].attemptId ?? `${turn.messageId}:${member.id}`,
    });
    return this.patchTurn(room.id, turn, { runId });
  }

  private async observe(
    id: string,
    turn: Turn,
    sessionId: string,
    runId: string,
  ) {
    for (;;) {
      this.signal.throwIfAborted();
      const current = this.rooms.find((room) => room.id === id)?.turn;
      if (!current || !this.sameRecipient(current, turn)) return;
      if (current.stopping) {
        await this.cancel(id, current, "cancelled");
        return;
      }
      const snapshot = await this.ports.snapshot(sessionId, runId);
      this.signal.throwIfAborted();
      if (snapshot.runId && snapshot.runId !== runId)
        throw new Error("The group member run has been replaced");
      const failure = failureStatus(snapshot.status);
      if (failure || snapshot.status === "completed") {
        await this.finish(id, turn, snapshot.text, failure);
        return;
      }
      const interactions = await this.ports.interactions(sessionId, runId);
      this.showProgress(id, { turn, content: snapshot.text, interactions });
      await delay(POLL_INTERVAL_MS, undefined, { signal: this.signal });
    }
  }

  private cancel(
    id: string,
    turn: Turn,
    status: GroupMessage["status"],
  ): Promise<void> {
    const runId = turn.runId;
    const sessionId = turn.sessionId;
    if (!runId || !sessionId) return Promise.resolve();
    const running = this.stops.get(runId);
    if (running) return running;
    const stopped = this.ports
      .stop(sessionId, runId)
      .then(() => this.finish(id, turn, "", status))
      .finally(() => this.stops.delete(runId));
    this.stops.set(runId, stopped);
    return stopped;
  }

  private patchTurn(
    id: string,
    turn: Turn,
    patch: Partial<Turn>,
  ): Promise<Turn | undefined> {
    return this.mutate((rooms) => {
      const room = rooms.find((item) => item.id === id);
      const current = room?.turn;
      if (!room || !current || !this.sameRecipient(current, turn))
        return undefined;
      room.turn = { ...current, ...patch };
      return room.turn;
    });
  }

  private async finish(
    id: string,
    turn: Turn,
    content: string,
    status?: GroupMessage["status"],
  ) {
    await this.mutate((rooms) => {
      const room = rooms.find((item) => item.id === id);
      const current = room?.turn;
      if (!room || !current || !this.sameRecipient(current, turn)) return;
      const [assignment, ...pending] = current.recipients;
      const member = assignmentMember(assignment);
      const completed = [...(current.completed ?? []), member.id];
      const createdAt = newTimestamp();
      const outcome = current.stopping ? "cancelled" : status;
      const messageId = randomUUID();
      const source =
        assignment.handoff &&
        room.messages.find(
          (message) => message.id === assignment.handoff?.messageId,
        )?.member;
      let handoffCount = current.handoffCount ?? 0;
      const dispatched: string[] = [];
      if (!outcome && !current.retry) {
        const catalog = new Map(
          this.ports.members().map((item) => [item.id, item]),
        );
        const available = (current.directory ?? room.members).filter((item) =>
          catalog.has(item.id),
        );
        for (const target of groupHandoffDirectives(
          content,
          available,
          member.id,
        )) {
          const index = pending.findIndex(
            (item) => item.id === target.member.id,
          );
          const handoff = { messageId, task: target.task };
          if (index >= 0) {
            const queued = pending[index]!;
            if (queued.handoff) continue;
            pending[index] = { ...queued, handoff };
          } else {
            if (
              handoffCount >= MAX_AUTOMATIC_HANDOFFS ||
              completed.filter((id) => id === target.member.id).length >=
                MAX_RUNS_PER_MEMBER
            )
              continue;
            const attemptId = randomUUID();
            pending.push({
              ...catalog.get(target.member.id)!,
              attemptId,
              handoff,
            });
            dispatched.push(attemptId);
            handoffCount++;
          }
        }
      }
      room.messages.push({
        id: messageId,
        member,
        content,
        createdAt,
        ...(outcome ? { status: outcome } : {}),
        ...(source ? { handoffFrom: source } : {}),
        ...(dispatched.length
          ? {
              dispatched: {
                rootMessageId: current.messageId,
                attemptIds: dispatched,
              },
            }
          : {}),
        ...(outcome === "failed" || outcome === "interrupted"
          ? {
              retry: {
                messageId: current.messageId,
                contextBeforeId: current.retry?.contextBeforeId ?? messageId,
                selection: current.selection,
                ...(assignment.handoff ? { handoff: assignment.handoff } : {}),
              },
            }
          : {}),
      });
      room.updatedAt = createdAt;
      const [next, ...rest] = pending;
      if (!outcome && next) {
        room.turn = {
          messageId: current.messageId,
          recipients: [next, ...rest],
          selection: current.selection,
          ...(current.directory ? { directory: current.directory } : {}),
          completed,
          handoffCount,
        };
      } else {
        delete room.turn;
      }
    });
  }
}
