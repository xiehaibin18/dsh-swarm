import {
  error_message,
  is_ptc_runtime,
  RESERVED_PTC_ENTRY_TOOL,
  type ParsedCreateRunInput,
  type RuntimeKind,
  type RuntimeStatus,
  type ToolProfile,
} from "@herbin/dsh-swarm-protocol";
import type { HostAgentPresetInfo, HostAgentPresetsService } from "./host-types.ts";

export type PresetBackedRuntimeKind = Exclude<RuntimeKind, "none">;

export type RuntimePresetOverrides = Partial<Record<PresetBackedRuntimeKind, string | readonly string[]>>;

export const SWARM_NATIVE_PRESET_ID = "swarm-native";
export const SWARM_PTC_BUN_PRESET_ID = "swarm-ptc-bun";

export const DEFAULT_RUNTIME_PRESET_CANDIDATES: Record<PresetBackedRuntimeKind, readonly string[]> = {
  direct: [SWARM_NATIVE_PRESET_ID],
  bun: [SWARM_PTC_BUN_PRESET_ID, "ptc"],
  psychoscript: ["swarm-ptc-psychoscript", "ptc-psychoscript"],
  jillclimb: ["swarm-ptc-jillclimb", "ptc-jillclimb"],
};

export const PROFILE_ALLOWED_TOOLS: Record<ToolProfile, readonly string[]> = {
  none: [],
  readonly: ["read", "read_image", "grep", "glob"],
  workspace: ["read", "read_image", "grep", "glob", "edit", "write", "apply_patch", "str_replace_editor", "bash"],
};

export interface RuntimeResolutionError {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export interface ResolvedRunRuntime {
  readonly runtime: RuntimeKind;
  readonly explicitRuntime: boolean;
  readonly desiredTools: readonly string[];
}

export function normalize_runtime_preset_candidates(
  overrides: RuntimePresetOverrides = {},
): Record<PresetBackedRuntimeKind, readonly string[]> {
  const result = { ...DEFAULT_RUNTIME_PRESET_CANDIDATES };
  for (const key of Object.keys(DEFAULT_RUNTIME_PRESET_CANDIDATES) as PresetBackedRuntimeKind[]) {
    const custom = overrides[key];
    if (custom === undefined) continue;
    const list = (typeof custom === "string" ? [custom] : [...custom])
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (list.length > 0) {
      result[key] = list;
    }
  }
  return result;
}

export function resolve_requested_runtime(
  input: ParsedCreateRunInput,
): { readonly ok: true; readonly value: ResolvedRunRuntime } | { readonly ok: false; readonly error: RuntimeResolutionError } {
  if (input.allowTools?.includes(RESERVED_PTC_ENTRY_TOOL)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "invalid_request",
        message: `allowTools cannot include reserved PTC entry "${RESERVED_PTC_ENTRY_TOOL}"; specify underlying tools (e.g. "read", "grep", "edit") instead.`,
      },
    };
  }

  const desiredTools = input.allowTools ?? PROFILE_ALLOWED_TOOLS[input.profile];
  const hasExplicitTools = (input.allowTools?.length ?? 0) > 0;

  if (input.runtime === "none") {
    if (input.profile !== "none" || hasExplicitTools) {
      return {
        ok: false,
        error: {
          status: 400,
          code: "invalid_request",
          message: 'runtime "none" cannot be combined with tools; omit profile/allowTools or choose another runtime.',
        },
      };
    }
    return {
      ok: true,
      value: { runtime: "none", explicitRuntime: true, desiredTools: [] },
    };
  }

  if (input.runtime === "direct") {
    if (desiredTools.length === 0) {
      return {
        ok: false,
        error: {
          status: 400,
          code: "invalid_request",
          message: 'runtime "direct" requires at least one tool; set profile ("readonly" or "workspace") or non-empty allowTools.',
        },
      };
    }
    return {
      ok: true,
      value: { runtime: "direct", explicitRuntime: true, desiredTools },
    };
  }

  if (input.runtime !== undefined) {
    return {
      ok: true,
      value: { runtime: input.runtime, explicitRuntime: true, desiredTools },
    };
  }

  const inferred: RuntimeKind = desiredTools.length > 0 ? "direct" : "none";
  return {
    ok: true,
    value: { runtime: inferred, explicitRuntime: false, desiredTools },
  };
}

function evaluate_candidates_from_roster(
  runtime: PresetBackedRuntimeKind,
  candidates: readonly string[],
  roster: ReadonlyMap<string, HostAgentPresetInfo>,
): RuntimeStatus {
  const brokenReasons: string[] = [];
  for (const id of candidates) {
    const entry = roster.get(id);
    if (!entry) continue;
    if (!entry.broken) {
      return { available: true, presetId: entry.id, candidates: [...candidates], reason: null };
    }
    brokenReasons.push(`preset "${entry.id}" is broken: ${entry.broken}`);
  }

  const reason =
    brokenReasons.length > 0
      ? brokenReasons.join("; ")
      : `Runtime "${runtime}" is unavailable: none of the configured presets (${candidates.join(", ")}) are installed on this host.`;
  return { available: false, presetId: null, candidates: [...candidates], reason };
}

async function probe_candidates_via_resolve(
  runtime: PresetBackedRuntimeKind,
  candidates: readonly string[],
  resolveFn: NonNullable<HostAgentPresetsService["resolve"]>,
): Promise<RuntimeStatus> {
  const brokenReasons: string[] = [];
  for (const id of candidates) {
    try {
      const entry = await resolveFn(id);
      if (!entry.broken) {
        return { available: true, presetId: entry.id, candidates: [...candidates], reason: null };
      }
      brokenReasons.push(`preset "${entry.id}" is broken: ${entry.broken}`);
    } catch {
      // Preset not found; continue to next candidate.
    }
  }
  const reason =
    brokenReasons.length > 0
      ? brokenReasons.join("; ")
      : `Runtime "${runtime}" is unavailable: none of the configured presets (${candidates.join(", ")}) are installed on this host.`;
  return { available: false, presetId: null, candidates: [...candidates], reason };
}

export async function probe_runtime_statuses(
  presets: HostAgentPresetsService | undefined,
  candidatesMap: Record<PresetBackedRuntimeKind, readonly string[]>,
): Promise<Record<RuntimeKind, RuntimeStatus>> {
  const statuses: Record<RuntimeKind, RuntimeStatus> = {
    none: { available: true, presetId: null, candidates: [], reason: null },
    direct: { available: true, presetId: null, candidates: [...candidatesMap.direct], reason: null },
    bun: { available: false, presetId: null, candidates: [...candidatesMap.bun], reason: null },
    psychoscript: { available: false, presetId: null, candidates: [...candidatesMap.psychoscript], reason: null },
    jillclimb: { available: false, presetId: null, candidates: [...candidatesMap.jillclimb], reason: null },
  };

  if (!presets) {
    const noPresetsReason = "Host does not provide agentPresets service required to mount PTC runtimes.";
    statuses.bun = { available: false, presetId: null, candidates: [...candidatesMap.bun], reason: noPresetsReason };
    statuses.psychoscript = {
      available: false,
      presetId: null,
      candidates: [...candidatesMap.psychoscript],
      reason: noPresetsReason,
    };
    statuses.jillclimb = {
      available: false,
      presetId: null,
      candidates: [...candidatesMap.jillclimb],
      reason: noPresetsReason,
    };
    return statuses;
  }

  if (typeof presets.list === "function") {
    try {
      const listed = await presets.list();
      const roster = new Map(listed.map((item) => [item.id, item]));
      for (const runtime of ["direct", "bun", "psychoscript", "jillclimb"] as const) {
        statuses[runtime] = evaluate_candidates_from_roster(runtime, candidatesMap[runtime], roster);
      }
      return statuses;
    } catch (error) {
      const msg = `Failed to inspect agentPresets: ${error_message(error)}`;
      for (const runtime of ["direct", "bun", "psychoscript", "jillclimb"] as const) {
        statuses[runtime] = {
          available: false,
          presetId: null,
          candidates: [...candidatesMap[runtime]],
          reason: msg,
        };
      }
      return statuses;
    }
  }

  if (typeof presets.resolve === "function") {
    const resolveFn = presets.resolve.bind(presets);
    for (const runtime of ["direct", "bun", "psychoscript", "jillclimb"] as const) {
      statuses[runtime] = await probe_candidates_via_resolve(runtime, candidatesMap[runtime], resolveFn);
    }
    return statuses;
  }

  // Fallback for minimal hosts exposing only mount() without list()/resolve():
  // keep direct usable via first candidate, and fail closed for PTC runtimes.
  statuses.direct = {
    available: true,
    presetId: candidatesMap.direct[0] ?? null,
    candidates: [...candidatesMap.direct],
    reason: null,
  };
  const noDiscoveryReason = "Host agentPresets service does not expose list() or resolve() to verify PTC runtime availability.";
  for (const runtime of ["bun", "psychoscript", "jillclimb"] as const) {
    statuses[runtime] = {
      available: false,
      presetId: null,
      candidates: [...candidatesMap[runtime]],
      reason: noDiscoveryReason,
    };
  }
  return statuses;
}

export async function resolve_preset_for_runtime(
  presets: HostAgentPresetsService | undefined,
  runtime: RuntimeKind,
  explicitRuntime: boolean,
  candidatesMap: Record<PresetBackedRuntimeKind, readonly string[]>,
): Promise<
  | { readonly ok: true; readonly presetId: string | null }
  | { readonly ok: false; readonly error: RuntimeResolutionError }
> {
  if (runtime === "none") {
    return { ok: true, presetId: null };
  }

  if (runtime === "direct" && !presets) {
    // Non-preset-routed host (or test harness without agentPresets): tools come directly from host scope.
    return { ok: true, presetId: null };
  }

  const statuses = await probe_runtime_statuses(presets, candidatesMap);
  const status = statuses[runtime];
  if (status.available) {
    return { ok: true, presetId: status.presetId };
  }

  if (is_ptc_runtime(runtime) || explicitRuntime) {
    return {
      ok: false,
      error: {
        status: 503,
        code: "runtime_unavailable",
        message: status.reason ?? `Runtime "${runtime}" is unavailable on this host.`,
      },
    };
  }

  // Implicit direct fallback when a host has agentPresets without swarm-native:
  // allow direct inherited host tools without failing legacy callers.
  return { ok: true, presetId: null };
}
