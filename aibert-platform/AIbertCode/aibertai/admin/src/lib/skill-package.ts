import type JSZipType from "jszip"
import type { JSZipObject } from "jszip"

import {
  classifyImportSourcePath,
  fitsUncompressedBudget,
  getDeclaredUncompressedSize,
  isSkillMdFileName,
  readZipEntryLimited,
  relativizeZipEntry,
} from "../../../../../../packages/maker-shared/src/skillImportArchive.ts"

type ParseDocument = (typeof import("yaml"))["parseDocument"]

const MAX_PACKAGE_SIZE = 500 * 1024 * 1024
const MAX_UNPACKED_SIZE = 1024 * 1024 * 1024

export type SkillPackageErrorCode =
  | "fileTooLarge"
  | "invalidZip"
  | "unsafePath"
  | "symlink"
  | "unpackedTooLarge"
  | "missingManifest"
  | "multipleManifests"
  | "mixedRoot"
  | "invalidFrontmatter"
  | "missingName"
  | "invalidName"
  | "missingDescription"

export class SkillPackageError extends Error {
  code: SkillPackageErrorCode

  constructor(code: SkillPackageErrorCode) {
    super(code)
    this.name = "SkillPackageError"
    this.code = code
  }
}

export type SkillPackageAnalysis = {
  name: string
  description: string
  content: string
  tags: string[]
  entryPath: string
  rootPath: string
  fileCount: number
  files: string[]
  unpackedSize: number
}

type SkillSourceEntry = {
  path: string
  size: number
  text: () => Promise<string>
}

function getUnixPermissions(entry: JSZipObject) {
  if (typeof entry.unixPermissions === "number") {
    return entry.unixPermissions
  }

  if (typeof entry.unixPermissions === "string") {
    return Number.parseInt(entry.unixPermissions, 8)
  }

  return 0
}

function isUnsafePath(path: string) {
  const normalizedPath = path.replaceAll("\\", "/")
  const pathSegments = normalizedPath.split("/")

  return (
    normalizedPath.includes("\0") ||
    normalizedPath.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalizedPath) ||
    pathSegments.includes("..")
  )
}

function normalizeTags(tags: unknown) {
  const values = Array.isArray(tags)
    ? tags
    : typeof tags === "string"
      ? tags.split(/[,，]/)
      : []

  return Array.from(
    new Set(
      values
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim())
        .filter(Boolean)
    )
  )
}

function parseSkillManifest(content: string, parseDocument: ParseDocument) {
  const normalizedContent = content.replaceAll("\r\n", "\n")

  if (!normalizedContent.startsWith("---\n")) {
    throw new SkillPackageError("invalidFrontmatter")
  }

  const closingMarkerIndex = normalizedContent.indexOf("\n---\n", 4)
  if (closingMarkerIndex === -1) {
    throw new SkillPackageError("invalidFrontmatter")
  }

  const document = parseDocument(normalizedContent.slice(4, closingMarkerIndex))
  if (document.errors.length > 0) {
    throw new SkillPackageError("invalidFrontmatter")
  }

  const metadata = document.toJS() as Record<string, unknown> | null
  const name = typeof metadata?.name === "string" ? metadata.name.trim() : ""
  const description =
    typeof metadata?.description === "string" ? metadata.description.trim() : ""

  if (!name) {
    throw new SkillPackageError("missingName")
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new SkillPackageError("invalidName")
  }

  if (!description) {
    throw new SkillPackageError("missingDescription")
  }

  return {
    name,
    description,
    tags: normalizeTags(metadata?.tags),
  }
}

function isMeaningfulPath(path: string) {
  return (
    !path.startsWith("__MACOSX/") &&
    !path.endsWith("/.DS_Store") &&
    path !== ".DS_Store"
  )
}

function getRootPath(entryPath: string) {
  const separator = entryPath.lastIndexOf("/")
  return separator === -1 ? "" : entryPath.slice(0, separator)
}

function isInsideRoot(path: string, rootPath: string) {
  return relativizeZipEntry(path, rootPath ? rootPath + "/" : "") !== null
}

function getManifestEntries(entries: SkillSourceEntry[]) {
  const manifests = entries.filter(
    (entry) => isSkillMdFileName(entry.path.split("/").at(-1) ?? "")
  )
  const roots = new Set(manifests.map((entry) => getRootPath(entry.path)))
  const outer = manifests.filter((entry) => {
    const root = getRootPath(entry.path)
    for (let parent = root; parent;) {
      parent = getRootPath(parent)
      if (roots.has(parent)) return false
    }
    return true
  })
  if (new Set(outer.map((entry) => getRootPath(entry.path))).size !== outer.length) {
    throw new SkillPackageError("multipleManifests")
  }
  return outer
}

async function analyzeSkillEntries(
  entries: SkillSourceEntry[],
  manifestEntries: SkillSourceEntry[],
  parseDocument: ParseDocument
) {
  return Promise.all(
    manifestEntries.map(async (manifestEntry) => {
      const rootPath = getRootPath(manifestEntry.path)
      const skillEntries = entries.filter((entry) =>
        isInsideRoot(entry.path, rootPath)
      )

      const unpackedSize = skillEntries.reduce(
        (total, entry) => total + entry.size,
        0
      )
      if (!fitsUncompressedBudget(skillEntries.map((entry) => entry.size), MAX_UNPACKED_SIZE)) {
        throw new SkillPackageError("unpackedTooLarge")
      }

      const content = await manifestEntry.text()

      const metadata = parseSkillManifest(content, parseDocument)

      return {
        ...metadata,
        content,
        entryPath: manifestEntry.path,
        rootPath,
        fileCount: skillEntries.length,
        files: skillEntries.map((entry) => entry.path === manifestEntry.path
          ? "SKILL.md"
          : relativizeZipEntry(entry.path, rootPath ? rootPath + "/" : "")!),
        unpackedSize,
      } satisfies SkillPackageAnalysis
    })
  )
}

async function loadSkillArchive(file: File) {
  if (file.size > MAX_PACKAGE_SIZE) {
    throw new SkillPackageError("fileTooLarge")
  }

  const { default: JSZip } = await import("jszip")

  let archive: JSZipType
  try {
    archive = await JSZip.loadAsync(await file.arrayBuffer(), {
      createFolders: true,
    })
  } catch {
    throw new SkillPackageError("invalidZip")
  }

  const zipEntries = Object.values(archive.files)
  for (const entry of zipEntries) {
    if (isUnsafePath(entry.unsafeOriginalName ?? entry.name)) {
      throw new SkillPackageError("unsafePath")
    }

    if ((getUnixPermissions(entry) & 0o170000) === 0o120000) {
      throw new SkillPackageError("symlink")
    }
  }

  return zipEntries.filter((entry) => !entry.dir && isMeaningfulPath(entry.name))
}

async function readSkillZipEntry(entry: JSZipObject, maxBytes: number) {
  try {
    return await readZipEntryLimited(entry, maxBytes)
  } catch (error) {
    throw new SkillPackageError(error instanceof RangeError ? "unpackedTooLarge" : "invalidZip")
  }
}

async function readArchiveEntries(file: File): Promise<SkillSourceEntry[]> {
  const entries = await loadSkillArchive(file)
  return entries.map((entry) => {
    const size = getDeclaredUncompressedSize(entry)
    return {
      path: entry.name,
      size: size ?? 0,
      text: async () => new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await readSkillZipEntry(entry, size ?? MAX_UNPACKED_SIZE)
      ),
    }
  })
}

export async function inspectSkillUpload(file: File): Promise<SkillPackageAnalysis[]> {
  const source = classifyImportSourcePath(file.name)
  if ("error" in source) throw new SkillPackageError("invalidZip")
  if (source.kind === "zip") return inspectSkillArchive(file)
  if (file.size > MAX_PACKAGE_SIZE) throw new SkillPackageError("fileTooLarge")

  const manifest: SkillSourceEntry = {
    path: "SKILL.md",
    size: file.size,
    text: async () => new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
  }
  const { parseDocument } = await import("yaml")
  return analyzeSkillEntries([manifest], [manifest], parseDocument)
}

export async function packageSkillUpload(file: File, analysis: SkillPackageAnalysis) {
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  const source = classifyImportSourcePath(file.name)
  if ("error" in source) throw new SkillPackageError("invalidZip")

  if (source.kind === "md") {
    zip.file("SKILL.md", analysis.content)
  } else {
    const root = analysis.rootPath ? analysis.rootPath + "/" : ""
    const entries = await loadSkillArchive(file)
    let remaining = MAX_UNPACKED_SIZE
    for (const entry of entries) {
      const relativePath = relativizeZipEntry(entry.name, root)
      if (!relativePath) continue
      const size = getDeclaredUncompressedSize(entry) ?? remaining
      const bytes = await readSkillZipEntry(entry, Math.min(size, remaining))
      remaining -= bytes.byteLength
      zip.file(entry.name === analysis.entryPath ? "SKILL.md" : relativePath, bytes)
    }
  }

  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" })
  return new File([blob], analysis.name + ".zip", { type: "application/zip" })
}

export async function inspectSkillArchive(file: File) {
  const [entries, { parseDocument }] = await Promise.all([
    readArchiveEntries(file),
    import("yaml"),
  ])
  const manifestEntries = getManifestEntries(entries)

  if (manifestEntries.length === 0) {
    throw new SkillPackageError("missingManifest")
  }

  return analyzeSkillEntries(entries, manifestEntries, parseDocument)
}

export async function inspectSkillDirectory(files: File[]) {
  const entries = files
    .map((file): SkillSourceEntry => ({
      path: (file.webkitRelativePath || file.name).replaceAll("\\", "/"),
      size: file.size,
      text: () => file.text(),
    }))
    .filter((entry) => isMeaningfulPath(entry.path))

  for (const entry of entries) {
    if (isUnsafePath(entry.path)) {
      throw new SkillPackageError("unsafePath")
    }
  }

  const manifestEntries = getManifestEntries(entries)
  if (manifestEntries.length === 0) {
    throw new SkillPackageError("missingManifest")
  }

  const { parseDocument } = await import("yaml")
  return analyzeSkillEntries(entries, manifestEntries, parseDocument)
}

export async function inspectSkillPackage(file: File) {
  const entries = await readArchiveEntries(file)
  const manifestEntries = getManifestEntries(entries)
  if (manifestEntries.length === 0) {
    throw new SkillPackageError("missingManifest")
  }
  if (manifestEntries.length > 1) {
    throw new SkillPackageError("multipleManifests")
  }

  const manifestEntry = manifestEntries[0]
  const rootPath = getRootPath(manifestEntry.path)
  if (
    rootPath &&
    entries.some((entry) => !isInsideRoot(entry.path, rootPath))
  ) {
    throw new SkillPackageError("mixedRoot")
  }

  const { parseDocument } = await import("yaml")
  const [analysis] = await analyzeSkillEntries(
    entries,
    manifestEntries,
    parseDocument
  )
  return analysis
}
