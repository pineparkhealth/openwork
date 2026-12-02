#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRootPackages = ["@openwork/app", "@openwork/desktop", "openwork-server"];
const workspaceRoots = ["apps", "packages", "ee/apps", "ee/packages"];
const ignoredDirectories = new Set(["dist", "node_modules", "test", "tests"]);
const sourceExtensions = new Set([".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);
const importSpecifierPattern = /(?:from\s*|import\s*\(|require\s*\()\s*["']([^"']+)["']/g;

function readWorkspacePackages(repoRoot) {
  const packages = new Map();
  for (const workspaceRoot of workspaceRoots) {
    const absoluteRoot = path.join(repoRoot, workspaceRoot);
    if (!existsSync(absoluteRoot)) continue;
    for (const entry of readdirSync(absoluteRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const folder = path.join(workspaceRoot, entry.name);
      const manifestPath = path.join(repoRoot, folder, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.name === "string") packages.set(manifest.name, { folder, manifest });
    }
  }
  return packages;
}

function productionSourceFiles(folder) {
  const files = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ignoredDirectories.has(entry.name)) continue;
    const absolute = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      files.push(...productionSourceFiles(absolute));
      continue;
    }
    if (!sourceExtensions.has(path.extname(entry.name))) continue;
    if (entry.name.includes(".test.") || entry.name.includes(".spec.")) continue;
    files.push(absolute);
  }
  return files;
}

function eeImportProblems(repoRoot, packageFolder) {
  const problems = [];
  const absolutePackageFolder = path.join(repoRoot, packageFolder);
  for (const file of productionSourceFiles(absolutePackageFolder)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(importSpecifierPattern)) {
      const specifier = match[1];
      if (specifier.startsWith("@openwork-ee/")) {
        problems.push(`${path.relative(repoRoot, file)} imports ${specifier}`);
        continue;
      }
      if (!specifier.startsWith(".")) continue;
      const target = path.resolve(path.dirname(file), specifier);
      const relativeTarget = path.relative(repoRoot, target).split(path.sep).join("/");
      if (relativeTarget === "ee" || relativeTarget.startsWith("ee/")) {
        problems.push(`${path.relative(repoRoot, file)} imports ${specifier} from ee/`);
      }
    }
  }
  return problems;
}

export function checkHealthcareMitBoundary(repoRoot = root) {
  const packages = readWorkspacePackages(repoRoot);
  const problems = [];
  const pending = [...runtimeRootPackages];
  const visited = new Set();

  while (pending.length) {
    const packageName = pending.shift();
    if (visited.has(packageName)) continue;
    visited.add(packageName);
    const workspacePackage = packages.get(packageName);
    if (!workspacePackage) {
      problems.push(`Missing runtime workspace package ${packageName}`);
      continue;
    }
    if (workspacePackage.folder === "ee" || workspacePackage.folder.startsWith("ee/")) {
      problems.push(`${packageName} resolves to ${workspacePackage.folder}`);
      continue;
    }

    problems.push(...eeImportProblems(repoRoot, workspacePackage.folder));
    for (const dependencyName of Object.keys(workspacePackage.manifest.dependencies ?? {})) {
      if (dependencyName.startsWith("@openwork-ee/")) {
        problems.push(`${packageName} depends on ${dependencyName}`);
        continue;
      }
      if (packages.has(dependencyName)) pending.push(dependencyName);
    }
  }

  return [...new Set(problems)].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkHealthcareMitBoundary();
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
  console.log("Healthcare desktop runtime has no dependency or source import from ee/.");
}
