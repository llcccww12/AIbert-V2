import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canonicalManagedSkillCommandName, leadingSlashInvocation } from "@aibert/maker-shared";
import type { AgentDeps } from "../base-agent.js";

type ManagedSkills = Awaited<
  ReturnType<NonNullable<AgentDeps["getManagedSkills"]>>
>;

/**
 * Restore a previously persisted invocation only when this Query mounted the
 * corresponding current Skill after its path-based permission checks.
 */
export function restoreLegacyManagedSkillInvocation(
  text: string,
  mounted: ReadonlySet<string> | undefined,
): string {
  if (!mounted?.size) return text;
  const token = leadingSlashInvocation(text);
  if (!token) return text;
  const canonical = canonicalManagedSkillCommandName(token.name);
  if (canonical === token.name || !mounted.has(canonical)) return text;
  return `${text.slice(0, token.start)}/${canonical}${text.slice(token.end)}`;
}

export interface ManagedSkillPlugins {
  /** Absolute path of this call's staging directory, when one was created. */
  stagingDir?: string;
  roots: string[];
  commandNames: ReadonlySet<string>;
  dispose: () => Promise<void>;
}

/** Claude ignores skillOverrides for plugins. Mount only this session's allowed skills. */
export async function prepareManagedSkillPlugins(
  skills: ManagedSkills,
  onUnavailable?: (name: string) => void,
): Promise<ManagedSkillPlugins> {
  const commandNames = new Set<string>();
  if (!skills.length) return { roots: [], commandNames, dispose: async () => {} };
  const staging = await fs.mkdtemp(
    path.join(os.tmpdir(), "aibert-claude-skills-"),
  );
  const dispose = () => fs.rm(staging, { recursive: true, force: true });
  const roots = new Map<string, string>();
  try {
    for (const skill of skills) {
      if (!skill.path)
        throw new Error(`Managed skill has no path: ${skill.name}`);
      const [pluginName, skillName, extra] = skill.claudeCommandName.split(":");
      if (
        extra !== undefined ||
        !pluginName ||
        !skillName ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(pluginName) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(skillName)
      ) {
        throw new Error(
          `Invalid managed Claude command: ${skill.claudeCommandName}`,
        );
      }
      // An uninstall can finish after discovery but before projection. Only a
      // missing source is skippable; other I/O failures still fail closed.
      let source: string;
      try {
        source = await fs.realpath(path.dirname(skill.path));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        onUnavailable?.(skill.claudeCommandName);
        continue;
      }
      let root = roots.get(pluginName);
      if (!root) {
        root = path.join(staging, pluginName);
        await fs.mkdir(path.join(root, ".claude-plugin"), { recursive: true });
        await fs.mkdir(path.join(root, "skills"));
        await fs.writeFile(
          path.join(root, ".claude-plugin", "plugin.json"),
          JSON.stringify({ name: pluginName, version: "1.0.0" }),
        );
        roots.set(pluginName, root);
      }
      // Freeze the approved source rather than following a mutable discovery link.
      await fs.symlink(
        source,
        path.join(root, "skills", skillName),
        process.platform === "win32" ? "junction" : "dir",
      );
      commandNames.add(skill.claudeCommandName);
    }
    return { stagingDir: staging, roots: [...roots.values()], commandNames, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
