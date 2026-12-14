import {
  addValue,
  emptyValue,
  estimate,
  referenceRates,
  type Rates,
  type Valuation,
} from "./valuation";
import { priceSource } from "./prices";

export interface UsageRecord {
  projectId?: string;
  sessionId: string;
  runId: string;
  createdAt: string;
  model: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  profileId?: string;
  profileName?: string;
  reasoningEffort?: string;
  tools?: { owner: string; tool: string }[];
}
export interface DailyUsage {
  value: Valuation;
  durationMs: number;
  date: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  runs: number;
}

export interface TodayUsage {
  value: Valuation;
  date: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  groups: readonly {
    name: string;
    tokens: number;
    models: readonly { name: string; tokens: number }[];
  }[];
}

export const dayKey = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const ranked = <T extends { tokens: number }>(values: Iterable<T>): T[] =>
  [...values].sort((a, b) => b.tokens - a.tokens);

export function aggregate(records: readonly UsageRecord[], now = new Date()) {
  const daily = new Map<string, DailyUsage>();
  const today = dayKey(now.toISOString());
  const todayUsage: Omit<TodayUsage, "groups"> = {
    value: emptyValue(),
    date: today,
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  const todayGroups = new Map<
    string,
    {
      name: string;
      tokens: number;
      models: Map<string, { name: string; tokens: number }>;
    }
  >();
  const models = new Map<
    string,
    {
      name: string;
      tokens: number;
      runs: number;
      value: Valuation;
      rates?: Rates;
    }
  >();
  const profiles = new Map<
    string,
    { name: string; tokens: number; runs: number; value: Valuation }
  >();
  const efforts = new Map<string, number>();
  const tools = new Map<
    string,
    { owner: string; tool: string; runs: number }
  >();
  const sessions = new Set<string>();
  const hours = Array.from({ length: 24 }, () => 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  const value = emptyValue();
  let totalTokens = 0,
    peakTokens = 0,
    longestDurationMs = 0,
    totalDurationMs = 0;
  let inputTokens = 0,
    outputTokens = 0,
    cacheReadTokens = 0,
    cacheWriteTokens = 0,
    reasoningTokens = 0;
  for (const record of records) {
    const tokens = record.inputTokens + record.outputTokens;
    totalTokens += tokens;
    peakTokens = Math.max(peakTokens, tokens);
    longestDurationMs = Math.max(longestDurationMs, record.durationMs);
    totalDurationMs += record.durationMs;
    inputTokens += record.inputTokens;
    outputTokens += record.outputTokens;
    cacheReadTokens += record.cacheReadTokens;
    cacheWriteTokens += record.cacheWriteTokens;
    reasoningTokens += record.reasoningTokens;
    sessions.add(`${record.projectId}:${record.sessionId}`);
    const instant = new Date(record.createdAt);
    if (!Number.isNaN(instant.getTime())) {
      hours[instant.getHours()]! += tokens;
      weekdays[instant.getDay()]! += tokens;
    }
    const model = models.get(record.model) ?? {
      name: record.model,
      value: emptyValue(),
      rates: referenceRates(record.model),
      tokens: 0,
      runs: 0,
    };
    const usd = estimate(record, model.rates);
    addValue(value, usd);
    addValue(model.value, usd);
    model.tokens += tokens;
    model.runs += 1;
    models.set(record.model, model);
    const profileName = record.profileName || record.profileId || "default";
    const profile = profiles.get(profileName) ?? {
      name: profileName,
      value: emptyValue(),
      tokens: 0,
      runs: 0,
    };
    addValue(profile.value, usd);
    profile.tokens += tokens;
    profile.runs += 1;
    profiles.set(profileName, profile);
    const effort = record.reasoningEffort || "unknown";
    efforts.set(effort, (efforts.get(effort) ?? 0) + 1);
    for (const tool of record.tools ?? []) {
      const id = `${tool.owner}:${tool.tool}`;
      const current = tools.get(id) ?? { ...tool, runs: 0 };
      current.runs += 1;
      tools.set(id, current);
    }
    const date = dayKey(record.createdAt);
    const current = daily.get(date) ?? {
      value: emptyValue(),
      durationMs: 0,
      date,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      runs: 0,
    };
    addValue(current.value, usd);
    current.tokens += tokens;
    current.inputTokens += record.inputTokens;
    current.outputTokens += record.outputTokens;
    current.runs += 1;
    current.durationMs += record.durationMs;
    daily.set(date, current);
    if (date === today) {
      addValue(todayUsage.value, usd);
      // Cached input and reasoning output are already included in provider totals.
      const read = Math.max(
        0,
        Math.min(record.cacheReadTokens ?? 0, record.inputTokens),
      );
      const write = Math.max(
        0,
        Math.min(record.cacheWriteTokens ?? 0, record.inputTokens - read),
      );
      const reasoning = Math.max(
        0,
        Math.min(record.reasoningTokens ?? 0, record.outputTokens),
      );
      todayUsage.tokens += tokens;
      todayUsage.inputTokens += record.inputTokens - read - write;
      todayUsage.outputTokens += record.outputTokens - reasoning;
      todayUsage.cacheReadTokens += read;
      todayUsage.cacheWriteTokens += write;
      todayUsage.reasoningTokens += reasoning;

      const name = record.profileName ?? "";
      const group = todayGroups.get(name) ?? {
        name,
        tokens: 0,
        models: new Map(),
      };
      const model = group.models.get(record.model) ?? {
        name: record.model,
        tokens: 0,
      };
      group.tokens += tokens;
      model.tokens += tokens;
      group.models.set(record.model, model);
      todayGroups.set(name, group);
    }
  }
  const activeDays = [...daily.keys()].sort();
  let longestStreak = 0,
    streak = 0,
    previous = "";
  for (const date of activeDays) {
    const prior = new Date(`${date}T12:00:00`);
    prior.setDate(prior.getDate() - 1);
    streak = previous === dayKey(prior.toISOString()) ? streak + 1 : 1;
    longestStreak = Math.max(longestStreak, streak);
    previous = date;
  }
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const latest = activeDays.at(-1);
  let currentStreak = 0;
  if (latest === today || latest === dayKey(yesterday.toISOString())) {
    currentStreak = 1;
    const cursor = new Date(`${latest}T12:00:00`);
    for (let i = activeDays.length - 2; i >= 0; i--) {
      cursor.setDate(cursor.getDate() - 1);
      if (activeDays[i] !== dayKey(cursor.toISOString())) break;
      currentStreak += 1;
    }
  }
  return {
    value,
    priceSource,
    totalTokens,
    peakTokens,
    longestDurationMs,
    currentStreak,
    longestStreak,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    runs: records.length,
    sessions: sessions.size,
    totalDurationMs,
    averageTokens: records.length
      ? Math.round(totalTokens / records.length)
      : 0,
    cacheHitRate: inputTokens ? Math.min(1, cacheReadTokens / inputTokens) : 0,
    busiestHour: totalTokens ? hours.indexOf(Math.max(...hours)) : -1,
    busiestWeekday: totalTokens ? weekdays.indexOf(Math.max(...weekdays)) : -1,
    models: ranked(models.values()),
    profiles: ranked(profiles.values()),
    efforts: [...efforts]
      .map(([name, runs]) => ({ name, runs }))
      .sort((a, b) => b.runs - a.runs),
    tools: [...tools.values()].sort((a, b) => b.runs - a.runs),
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    today: {
      ...todayUsage,
      groups: ranked(todayGroups.values()).map(({ models, ...group }) => ({
        ...group,
        models: ranked(models.values()),
      })),
    },
  };
}
