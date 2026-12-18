import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import type * as PageTree from "fumadocs-core/page-tree";
import { decodeHTML } from "entities";
import type { LocaleData } from "../lib/articles";
import { i18n } from "../lib/i18n";
import type { SearchPage } from "../lib/search";
import { basePath, docsRoute, site, siteOrigin } from "../lib/shared";
import { schema } from "./content";

const outDir = "out";
const doubleBasePath = basePath + basePath;
const requiredNewSlugs = [
  "configuration/provider",
  "configuration/provider/override_dialer",
  "configuration/provider/override_tls",
  "configuration/provider/override_anytls",
  "configuration/provider/override_endpoint",
  "configuration/dns/server/group",
  "configuration/outbound/loadbalance",
  "configuration/experimental/observability",
  "configuration/inbound/ebpf",
  "manual/misc/ebpf-troubleshooting",
  "manual/misc/ebpf-kernel-requirements",
  "manual/misc/ebpf-checksum-offload-verification",
];

const errors: string[] = [];

function fail(message: string) {
  errors.push(message);
}

async function sha256File(path: string): Promise<string> {
  const data = await readFile(path);
  return createHash("sha256").update(data).digest("hex");
}

function stripScriptAndStyle(html: string): string {
  return html
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, "$1$2")
    .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/gi, "$1$2");
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of raw.matchAll(attrPattern)) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHTML(value);
  }
  return attrs;
}

function resolveOutTarget(siteRelativePath: string): {
  exists: boolean;
  htmlPath?: string;
} {
  let clean = siteRelativePath.split("?", 1)[0].split("#", 1)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    return { exists: false };
  }
  if (!clean.startsWith("/")) return { exists: false };
  const rel = clean.replace(/^\/+/, "");
  if (rel.split("/").includes("..")) return { exists: false };
  const candidate = rel ? join(outDir, rel) : outDir;
  if (existsSync(candidate)) {
    const st = statSync(candidate);
    if (st.isFile()) {
      return {
        exists: true,
        htmlPath: candidate.endsWith(".html") ? candidate : undefined,
      };
    }
    if (st.isDirectory()) {
      const idx = join(candidate, "index.html");
      if (existsSync(idx) && statSync(idx).isFile()) {
        return { exists: true, htmlPath: idx };
      }
    }
  }
  const htmlCandidate = candidate + ".html";
  if (existsSync(htmlCandidate) && statSync(htmlCandidate).isFile()) {
    return { exists: true, htmlPath: htmlCandidate };
  }
  return { exists: false };
}

function checkPublicPath(
  source: string,
  rawUrl: string,
  requireSiteOrigin = false,
): { siteRelPath?: string; hash?: string } {
  const value = rawUrl.trim();
  if (
    !value ||
    value.startsWith("mailto:") ||
    value.startsWith("tel:") ||
    value.startsWith("javascript:") ||
    value.startsWith("data:")
  ) {
    if (requireSiteOrigin) {
      fail(`${source}: expected ${site}/... URL, got ${value}`);
    }
    return {};
  }
  if (value.startsWith("http://") || value.startsWith("https://")) {
    if (value.startsWith(siteOrigin + "/") || value === siteOrigin) {
      if (value.includes(doubleBasePath)) {
        fail(`${source}: double basePath in URL ${value}`);
        return {};
      }
      if (value !== site && !value.startsWith(site + "/")) {
        fail(`${source}: site-origin URL missing ${basePath} prefix: ${value}`);
        return {};
      }
      const after = value.slice(site.length) || "/";
      const [pathPart, hashPart] = after.split("#", 2);
      return { siteRelPath: pathPart || "/", hash: hashPart };
    }
    if (requireSiteOrigin) {
      fail(`${source}: unexpected origin (expected ${site}): ${value}`);
    }
    return {};
  }
  if (requireSiteOrigin) {
    fail(`${source}: expected absolute ${site}/... URL, got ${value}`);
    return {};
  }
  if (value.startsWith("//")) return {};
  if (value.startsWith("#")) {
    return { hash: value.slice(1) };
  }
  if (value.startsWith("/")) {
    if (value.startsWith(doubleBasePath)) {
      fail(`${source}: double basePath in path ${value}`);
      return {};
    }
    if (
      value !== basePath &&
      !value.startsWith(basePath + "/") &&
      !value.startsWith(basePath + "?") &&
      !value.startsWith(basePath + "#")
    ) {
      fail(`${source}: root-relative URL missing ${basePath} prefix: ${value}`);
      return {};
    }
    const stripped = value.slice(basePath.length) || "/";
    const [pathPart, hashPart] = stripped.split("#", 2);
    return { siteRelPath: pathPart || "/", hash: hashPart };
  }
  return {};
}

async function walkHtmlFiles(dir: string): Promise<string[]> {
  const result: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await walkHtmlFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      result.push(full);
    }
  }
  return result;
}

function collectNavUrls(nodes: PageTree.Node[], urls: string[]) {
  for (const node of nodes) {
    if (node.type === "page") {
      urls.push(node.url);
    } else if (node.type === "folder") {
      if (node.index) urls.push(node.index.url);
      collectNavUrls(node.children, urls);
    }
  }
}

if (!existsSync(outDir)) {
  throw new Error(`Missing output directory: ${outDir}`);
}

const nestedBaseDir = join(outDir, basePath.replace(/^\/+/, ""));
if (existsSync(nestedBaseDir)) {
  fail(`Unexpected nested basePath directory exists: ${nestedBaseDir}`);
}

// 1. Verify schema.json matches SING_BOX_SCHEMA / sing-box/docs/schema.json
const outSchemaPath = join(outDir, "schema.json");
if (!existsSync(schema)) {
  fail(`Missing source schema file: ${schema}`);
} else if (!existsSync(outSchemaPath)) {
  fail(`Missing built schema file: ${outSchemaPath}`);
} else {
  const [srcHash, outHash] = await Promise.all([
    sha256File(schema),
    sha256File(outSchemaPath),
  ]);
  if (srcHash !== outHash) {
    fail(
      `out/schema.json SHA-256 (${outHash}) does not match ${schema} (${srcHash})`,
    );
  }
}

// 2. Verify Grafana dashboard JSON asset
const srcGrafana = "assets/observability/sing-box-grafana-dashboard.json";
const outGrafana = join(outDir, srcGrafana);
if (!existsSync(srcGrafana)) {
  fail(`Missing source Grafana dashboard asset: ${srcGrafana}`);
} else if (!existsSync(outGrafana)) {
  fail(`Missing built Grafana dashboard asset: ${outGrafana}`);
} else {
  const [srcHash, outHash] = await Promise.all([
    sha256File(srcGrafana),
    sha256File(outGrafana),
  ]);
  if (srcHash !== outHash) {
    fail(
      `${outGrafana} SHA-256 (${outHash}) does not match ${srcGrafana} (${srcHash})`,
    );
  }
  try {
    JSON.parse(await readFile(outGrafana, "utf8"));
  } catch (err) {
    fail(`${outGrafana} is not valid JSON: ${String(err)}`);
  }
}

// 3. Verify sitemap.xml (strict site origin)
const sitemapPath = join(outDir, "sitemap.xml");
if (!existsSync(sitemapPath)) {
  fail(`Missing ${sitemapPath}`);
} else {
  const sitemap = await readFile(sitemapPath, "utf8");
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) =>
    decodeHTML(m[1].trim()),
  );
  if (locs.length === 0) {
    fail("sitemap.xml has no <loc> entries");
  }
  for (const loc of locs) {
    const parsed = checkPublicPath("sitemap.xml", loc, true);
    if (!parsed.siteRelPath) continue;
    const target = resolveOutTarget(parsed.siteRelPath);
    if (!target.exists) {
      fail(`sitemap.xml target missing in out/: ${loc}`);
    }
  }
}

// 4. Verify navigation.json & search.bin across all locales
for (const lang of i18n.languages) {
  const navPath = join(outDir, lang, "navigation.json");
  if (!existsSync(navPath)) {
    fail(`Missing ${navPath}`);
  } else {
    const localeData = JSON.parse(await readFile(navPath, "utf8")) as LocaleData;
    const navUrls: string[] = [];
    collectNavUrls(localeData.tree.children, navUrls);
    if (navUrls.length === 0) {
      fail(`${navPath} has no navigation URLs`);
    }
    for (const url of navUrls) {
      const parsed = checkPublicPath(navPath, url);
      if (parsed.siteRelPath && !resolveOutTarget(parsed.siteRelPath).exists) {
        fail(`${navPath}: target missing for ${url}`);
      }
    }
  }

  const searchPath = join(outDir, lang, "search.bin");
  if (!existsSync(searchPath)) {
    fail(`Missing ${searchPath}`);
  } else {
    const compressed = await readFile(searchPath);
    const jsonText = new TextDecoder().decode(Bun.gunzipSync(compressed));
    const searchPages = JSON.parse(jsonText) as SearchPage[];
    if (searchPages.length === 0) {
      fail(`${searchPath} has no indexed pages`);
    }
    const urlSet = new Set<string>();
    for (const page of searchPages) {
      urlSet.add(page.url);
      const parsed = checkPublicPath(searchPath, page.url);
      if (parsed.siteRelPath && !resolveOutTarget(parsed.siteRelPath).exists) {
        fail(`${searchPath}: target missing for ${page.url}`);
      }
    }
    if (lang === "en" || lang === "zh-Hans") {
      for (const slug of requiredNewSlugs) {
        const expected = `${basePath}/${lang}${docsRoute}/${slug}/`;
        if (!urlSet.has(expected)) {
          fail(`${searchPath}: missing required new page ${expected}`);
        }
      }
    }
  }
}

// 5. Walk all HTML files: collect IDs, redirects, canonical/og:url, JS redirects, and links/assets
const htmlFiles = await walkHtmlFiles(outDir);
const idsByHtmlFile = new Map<string, Set<string>>();
const redirectTargetByHtmlFile = new Map<string, string>();
interface PendingLinkCheck {
  sourceFile: string;
  targetHtmlPath?: string;
  targetSiteRelPath: string;
  hash?: string;
  rawUrl: string;
}
const pendingAnchorChecks: PendingLinkCheck[] = [];

for (const htmlFile of htmlFiles) {
  const rawHtml = await readFile(htmlFile, "utf8");
  const cleanHtml = stripScriptAndStyle(rawHtml);
  const relFromOut = relative(outDir, htmlFile).split("\\").join("/");
  const pageDirRel = "/" + posix.dirname(relFromOut);
  const normalizedPageDir = pageDirRel === "/." ? "/" : pageDirRel + "/";

  const ids = new Set<string>();
  for (const idMatch of cleanHtml.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const idVal = decodeHTML(idMatch[1] ?? idMatch[2] ?? "");
    if (idVal) ids.add(idVal);
  }
  idsByHtmlFile.set(htmlFile, ids);

  let canonicalUrl: string | undefined;
  let metaRefreshRaw: string | undefined;
  let metaRefreshSiteRel: string | undefined;

  const tagPattern = /<(a|link|script|img|source|meta)\b([^>]*)>/gi;
  for (const match of cleanHtml.matchAll(tagPattern)) {
    const tag = match[1].toLowerCase();
    const attrs = parseAttributes(match[2]);
    let rawUrl: string | undefined;
    let isMetaRefresh = false;
    let requireSiteOrigin = false;

    if (tag === "a") {
      rawUrl = attrs.href;
    } else if (tag === "link") {
      rawUrl = attrs.href;
      if (attrs.rel?.toLowerCase() === "canonical") {
        requireSiteOrigin = true;
        canonicalUrl = rawUrl?.trim();
      }
    } else if (tag === "script" || tag === "img" || tag === "source") {
      rawUrl = attrs.src;
    } else if (tag === "meta") {
      if (attrs["http-equiv"]?.toLowerCase() === "refresh" && attrs.content) {
        const urlMatch = attrs.content.match(/url\s*=\s*([^;\s]+)/i);
        if (urlMatch) {
          rawUrl = urlMatch[1];
          metaRefreshRaw = rawUrl.trim();
          isMetaRefresh = true;
        }
      } else if (attrs.property?.toLowerCase() === "og:url" && attrs.content) {
        rawUrl = attrs.content;
        requireSiteOrigin = true;
      }
    }

    if (!rawUrl) continue;
    const trimmed = rawUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith("mailto:") ||
      trimmed.startsWith("tel:") ||
      trimmed.startsWith("javascript:") ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("//")
    ) {
      if (requireSiteOrigin) {
        fail(`${relFromOut}: invalid ${tag} URL (expected ${site}/...): ${trimmed}`);
      }
      continue;
    }

    let siteRelPath: string | undefined;
    let hash: string | undefined;

    if (
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("/") ||
      trimmed.startsWith("#")
    ) {
      const parsed = checkPublicPath(relFromOut, trimmed, requireSiteOrigin);
      siteRelPath = parsed.siteRelPath;
      hash = parsed.hash;
      if (trimmed.startsWith("#")) {
        siteRelPath = normalizedPageDir;
      }
    } else {
      if (requireSiteOrigin) {
        fail(`${relFromOut}: relative ${tag} URL (expected ${site}/...): ${trimmed}`);
        continue;
      }
      const [relPathPart, hashPart] = trimmed.split("#", 2);
      const cleanRelPath = relPathPart.split("?", 1)[0];
      siteRelPath = posix.resolve(normalizedPageDir, cleanRelPath);
      hash = hashPart;
    }

    if (!siteRelPath) continue;

    const resolved = resolveOutTarget(siteRelPath);
    if (!resolved.exists) {
      fail(`${relFromOut}: broken ${tag} target ${trimmed} (resolved ${siteRelPath})`);
      continue;
    }

    if (isMetaRefresh && resolved.htmlPath) {
      redirectTargetByHtmlFile.set(htmlFile, resolved.htmlPath);
      metaRefreshSiteRel = siteRelPath;
    }

    if (hash && resolved.htmlPath) {
      pendingAnchorChecks.push({
        sourceFile: relFromOut,
        targetHtmlPath: resolved.htmlPath,
        targetSiteRelPath: siteRelPath,
        hash,
        rawUrl: trimmed,
      });
    }
  }

  // Verify canonical URL matches either the redirect destination or this page's own path
  if (canonicalUrl) {
    const expectedCanonical = metaRefreshSiteRel
      ? site + metaRefreshSiteRel
      : site + normalizedPageDir;
    if (canonicalUrl !== expectedCanonical) {
      fail(
        `${relFromOut}: canonical ${canonicalUrl} does not match expected ${expectedCanonical}`,
      );
    }
  }

  // Verify inline JS redirect matches meta-refresh destination
  if (metaRefreshRaw) {
    if (relFromOut === "index.html") {
      const expectedRootExpr = `location.replace(${JSON.stringify(basePath)} + "/" + lang + "${docsRoute}/"`;
      if (!rawHtml.includes(expectedRootExpr)) {
        fail(`${relFromOut}: root redirect script missing expected basePath expression`);
      }
    } else {
      const jsTargetMatch = rawHtml.match(/let\s+target\s*=\s*("(?:[^"\\]|\\.)*")\s*;/);
      if (!jsTargetMatch) {
        fail(`${relFromOut}: redirect page missing JS target assignment`);
      } else {
        const jsTarget = JSON.parse(jsTargetMatch[1]) as string;
        if (jsTarget !== metaRefreshRaw) {
          fail(
            `${relFromOut}: JS redirect target (${jsTarget}) diverges from meta refresh (${metaRefreshRaw})`,
          );
        }
      }
    }
  }

  // Verify 404 inline script knows basePath
  if (relFromOut === "404.html" || relFromOut === "404/index.html") {
    if (!rawHtml.includes(`const base = ${JSON.stringify(basePath)};`)) {
      fail(`${relFromOut}: 404 script missing expected basePath constant`);
    }
  }
}

// 6. Verify no redirect loops and every redirect lands on a content page
for (const [startFile, firstTarget] of redirectTargetByHtmlFile) {
  const visited = new Set<string>([startFile]);
  let current: string | undefined = firstTarget;
  let hops = 0;
  while (current && redirectTargetByHtmlFile.has(current)) {
    if (visited.has(current)) {
      fail(
        `Redirect loop detected starting at ${relative(outDir, startFile)} -> ${relative(outDir, current)}`,
      );
      break;
    }
    visited.add(current);
    current = redirectTargetByHtmlFile.get(current);
    hops++;
    if (hops > 5) {
      fail(`Redirect chain too deep (>5) starting at ${relative(outDir, startFile)}`);
      break;
    }
  }
}

// 7. Verify anchor fragments exist on target HTML pages
for (const check of pendingAnchorChecks) {
  let targetFile = check.targetHtmlPath;
  const visited = new Set<string>();
  while (targetFile && redirectTargetByHtmlFile.has(targetFile)) {
    if (visited.has(targetFile)) break;
    visited.add(targetFile);
    targetFile = redirectTargetByHtmlFile.get(targetFile);
  }
  if (!targetFile) continue;
  // Only root index.html uses #home / #license in redirect logic
  if (
    check.sourceFile === "index.html" &&
    (check.hash === "home" || check.hash === "license")
  ) {
    continue;
  }
  const targetIds = idsByHtmlFile.get(targetFile);
  if (!targetIds) continue;
  let decodedHash = check.hash ?? "";
  try {
    decodedHash = decodeURIComponent(decodedHash);
  } catch {
    // keep raw hash
  }
  if (!targetIds.has(decodedHash) && !targetIds.has(check.hash ?? "")) {
    fail(
      `${check.sourceFile}: missing anchor #${decodedHash} on ${relative(outDir, targetFile)} (href=${check.rawUrl})`,
    );
  }
}

// 8. Verify llms.txt & llms-full.txt (including direct non-redirect targets)
let llmLinksChecked = 0;
for (const llmFile of ["llms.txt", "llms-full.txt"]) {
  const llmPath = join(outDir, llmFile);
  if (!existsSync(llmPath)) {
    fail(`Missing ${llmPath}`);
    continue;
  }
  const text = await readFile(llmPath, "utf8");
  if (!text.trim()) {
    fail(`${llmFile} is empty`);
    continue;
  }
  if (text.includes(doubleBasePath)) {
    fail(`${llmFile} contains double basePath (${doubleBasePath})`);
  }
  const unprefixed = text.match(
    /\]\(\/(?:(?:configuration|installation|manual|clients|migration|deprecated|changelog|support|sponsors|assets)(?:\/[^)\s]*)?|schema\.json)\)/,
  );
  if (unprefixed) {
    fail(`${llmFile} contains unrewritten root-relative link: ${unprefixed[0]}`);
  }
  const siteUrlPattern = new RegExp(
    `${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/[^)\\s"'<>]*)`,
    "g",
  );
  for (const match of text.matchAll(siteUrlPattern)) {
    const rawRel = match[1];
    const [pathOnly, hashPart] = rawRel.split("#", 2);
    const cleanRel = pathOnly.split("?", 1)[0];
    const resolved = resolveOutTarget(cleanRel);
    llmLinksChecked++;
    if (!resolved.exists) {
      fail(`${llmFile}: broken internal URL ${site}${rawRel}`);
      continue;
    }
    if (resolved.htmlPath && redirectTargetByHtmlFile.has(resolved.htmlPath)) {
      fail(`${llmFile}: internal URL resolves to redirect stub instead of content page: ${site}${rawRel}`);
      continue;
    }
    if (hashPart && resolved.htmlPath) {
      const targetIds = idsByHtmlFile.get(resolved.htmlPath);
      let decodedHash = hashPart;
      try {
        decodedHash = decodeURIComponent(hashPart);
      } catch {
        // keep raw
      }
      if (targetIds && !targetIds.has(decodedHash) && !targetIds.has(hashPart)) {
        fail(`${llmFile}: missing anchor #${decodedHash} on ${site}${rawRel}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`Site check FAILED with ${errors.length} error(s):`);
  for (const err of errors.slice(0, 100)) {
    console.error(`  - ${err}`);
  }
  if (errors.length > 100) {
    console.error(`  ... and ${errors.length - 100} more error(s)`);
  }
  process.exit(1);
}

console.log(
  `Site check PASSED: ${htmlFiles.length} HTML files, ${i18n.languages.length} locales, ${redirectTargetByHtmlFile.size} redirects, ${pendingAnchorChecks.length} anchor links, ${llmLinksChecked} LLM URLs verified.`,
);
