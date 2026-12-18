import type * as PageTree from "fumadocs-core/page-tree";
import type { ArticleData, LocaleData } from "./articles";
import type { Label } from "./labels";
import { assetUrl, publicPath, stripBasePath } from "./shared";

const locales = new Map<string, LocaleData>();

function normalizeNode(node: PageTree.Node): PageTree.Node {
  if (node.type === "page") {
    return { ...node, url: stripBasePath(node.url) };
  }
  if (node.type === "folder") {
    return {
      ...node,
      index: node.index
        ? { ...node.index, url: stripBasePath(node.index.url) }
        : undefined,
      children: node.children.map(normalizeNode),
    };
  }
  return node;
}

function normalizeTree(tree: PageTree.Root): PageTree.Root {
  return { ...tree, children: tree.children.map(normalizeNode) };
}

async function loadLocale(lang: string) {
  const cached = locales.get(lang);
  if (cached) return cached;
  const response = await fetch(assetUrl(`/${lang}/navigation.json`));
  if (!response.ok) throw new Error(`${response.url}: ${response.status}`);
  const raw: LocaleData = await response.json();
  const data: LocaleData = { ...raw, tree: normalizeTree(raw.tree) };
  locales.set(lang, data);
  return data;
}

function readArticle(doc: Document): ArticleData {
  const article = doc.querySelector("main > article")!;
  return {
    title:
      doc.querySelector("main > h1")?.textContent ?? doc.title.split(" · ")[0],
    description: doc.querySelector("main > p")?.textContent,
    full: article.hasAttribute("data-full"),
    sourcePath: article.getAttribute("data-source") ?? undefined,
    html: article.innerHTML,
  };
}

function normalizePublicPath(pathname: string) {
  return publicPath(stripBasePath(pathname)).replace(/\/?$/, "/");
}

async function fetchArticle(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return readArticle(
    new DOMParser().parseFromString(await response.text(), "text/html"),
  );
}

const initialPath = normalizePublicPath(location.pathname);
const initialArticle = readArticle(document);

export async function loadPage(lang: string, request: Request) {
  const path = normalizePublicPath(new URL(request.url).pathname);
  const [locale, article] = await Promise.all([
    loadLocale(lang),
    path === initialPath ? initialArticle : fetchArticle(path, request.signal),
  ]);
  return {
    locale: { ...locale, lang, label: (key: Label) => locale.labels[key] },
    article,
  };
}
