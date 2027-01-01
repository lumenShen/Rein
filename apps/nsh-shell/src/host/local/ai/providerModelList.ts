// LobeHub 模型列表语法解析（Rein 与 LobeHub 兼容的模型清单）。
//
// 从 `host/local/ai/model.ts` 按职责拆出；`model.ts` 仍作为兼容聚合出口。

/* ───────────────────── LobeHub 模型列表解析 ───────────────────── */

type CapabilityKey = "fc" | "vision" | "image_output" | "reasoning" | "search" | "video" | "file";

export interface ParsedModelSpec {
  id: string;
  deployment: string | null;
  display_name: string;
  max_tokens: number | null;
  capabilities: CapabilityKey[];
}

export interface ModelListOutcome {
  readonly models: ParsedModelSpec[];
  readonly warnings: string[];
}

function parseCapability(raw: string): CapabilityKey | null {
  switch (raw.trim().toLowerCase()) {
    case "fc":
      return "fc";
    case "vision":
      return "vision";
    case "imageoutput":
    case "image_output":
      return "image_output";
    case "reasoning":
      return "reasoning";
    case "search":
      return "search";
    case "video":
      return "video";
    case "file":
      return "file";
    default:
      return null;
  }
}

export function parseModelList(input: string, builtin: readonly ParsedModelSpec[] = []): ModelListOutcome {
  const models: ParsedModelSpec[] = builtin.map((m) => ({
    ...m,
    capabilities: [...m.capabilities],
  }));
  const warnings: string[] = [];

  for (const rawEntry of input.split(",")) {
    const entry = rawEntry.trim();
    if (entry.length === 0) continue;

    let action: "add" | "hide" | "override" = "override";
    let rest = entry;
    if (entry.startsWith("-")) {
      action = "hide";
      rest = entry.slice(1).trim();
    } else if (entry.startsWith("+")) {
      action = "add";
      rest = entry.slice(1).trim();
    }

    if (action === "hide" && rest.toLowerCase() === "all") {
      models.length = 0;
      continue;
    }
    if (rest.length === 0) {
      warnings.push(`「${entry}」缺少模型名，已忽略`);
      continue;
    }

    const lt = rest.indexOf("<");
    let head = rest;
    let capsRaw: string | null = null;
    if (lt >= 0) {
      const gt = rest.indexOf(">", lt);
      if (gt < 0) {
        warnings.push(`「${rest}」的 \`<\` 没有闭合，已忽略`);
        continue;
      }
      head = rest.slice(0, lt).trim();
      capsRaw = rest.slice(lt + 1, gt);
    }

    const eq = head.indexOf("=");
    const left = (eq >= 0 ? head.slice(0, eq) : head).trim();
    const displayRaw = eq >= 0 ? head.slice(eq + 1).trim() : "";
    const display = displayRaw.length > 0 ? displayRaw : null;

    const arrow = left.indexOf("->");
    const id = (arrow >= 0 ? left.slice(0, arrow) : left).trim();
    const deployRaw = arrow >= 0 ? left.slice(arrow + 2).trim() : "";
    const deployment = deployRaw.length > 0 ? deployRaw : null;

    if (id.length === 0) {
      warnings.push(`「${entry}」缺少模型 ID，已忽略`);
      continue;
    }
    if (action === "hide") {
      for (let i = models.length - 1; i >= 0; i -= 1) {
        if (models[i].id === id) models.splice(i, 1);
      }
      continue;
    }

    let maxTokens: number | null = null;
    const caps: CapabilityKey[] = [];
    const capWarnings: string[] = [];
    if (capsRaw !== null) {
      const fields = capsRaw
        .split(":")
        .map((f) => f.trim())
        .filter((f) => f.length > 0);
      for (let i = 0; i < fields.length; i += 1) {
        const field = fields[i];
        const isPosInt = /^\d+$/.test(field) && Number.parseInt(field, 10) > 0;
        if (i === 0 && isPosInt) {
          maxTokens = Number.parseInt(field, 10);
          continue;
        }
        if (i > 0 && /^\d+$/.test(field)) {
          capWarnings.push(
            `上下文长度必须写在尖括号的**第一位**（例如 \`<8192:fc>\`），\`${field}\` 已按能力标签忽略`,
          );
          continue;
        }
        const parsed = parseCapability(field);
        if (parsed !== null) {
          if (!caps.includes(parsed)) caps.push(parsed);
        } else {
          capWarnings.push(`未知的能力标签 \`${field}\`，已忽略`);
        }
      }
    }

    const existing = models.find((m) => m.id === id);
    if (action === "override" && !existing) {
      warnings.push(`「${entry}」试图修改一个不存在的模型 \`${id}\`：想新增请在前面加 \`+\`，已忽略`);
      continue;
    }
    if (existing) {
      if (deployment !== null) existing.deployment = deployment;
      if (display !== null) existing.display_name = display;
      if (maxTokens !== null) existing.max_tokens = maxTokens;
      for (const cap of caps) {
        if (!existing.capabilities.includes(cap)) existing.capabilities.push(cap);
      }
    } else {
      models.push({
        id,
        deployment,
        display_name: display ?? id,
        max_tokens: maxTokens,
        capabilities: caps,
      });
    }
    if (capWarnings.length > 0) warnings.push(capWarnings[0]);
  }

  return { models, warnings };
}
