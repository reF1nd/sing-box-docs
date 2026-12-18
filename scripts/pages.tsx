import { readPage, original } from "./content";
import { mkdir, writeFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import type * as PageTree from "fumadocs-core/page-tree";
import { llms } from "fumadocs-core/source";
import Mermaid from "../components/mermaid";
import { i18n } from "../lib/i18n";
import labels from "../lib/labels.json";
import { createLocaleLoader } from "./navigation";
import { hasTranslation, languagesWithHome } from "../lib/navigation";
import type { ArticleData, LocaleData } from "../lib/articles";
import { absoluteUrl, docsRoute, publicPath } from "../lib/shared";
import { renderMarkdown, resolveLinks } from "./markdown";
import { translations } from "./translations";
import pages from "../.source/locales/pages.json";
import { pageHTML } from "./html";
import { staticNavigation, writeDirectory } from "./static-navigation";
import { createChangelog } from "./changelog";
import { writeSearchIndex } from "./search";

function diagram(chart: string) {
  return renderToStaticMarkup(<Mermaid chart={chart} />);
}

function serializeTreeNode(node: PageTree.Node): PageTree.Node {
  if (node.type === "page") {
    return { ...node, url: publicPath(node.url) };
  }
  if (node.type === "folder") {
    return {
      ...node,
      index: node.index
        ? { ...node.index, url: publicPath(node.index.url) }
        : undefined,
      children: node.children.map(serializeTreeNode),
    };
  }
  return node;
}

function serializeTree(tree: PageTree.Root): PageTree.Root {
  return { ...tree, children: tree.children.map(serializeTreeNode) };
}

function rewriteLLMMarkdown(markdown: string) {
  const defaultPrefix = `/${i18n.defaultLanguage}${docsRoute}`;
  return markdown.replace(
    /(\]\()(\/(?:(?:configuration|installation|manual|clients|migration|deprecated|changelog|support|sponsors)(?:\/[^)\s]*)?|(?:assets\/[^)\s]*|schema\.json)))(\))/g,
    (_, open: string, path: string, close: string) => {
      if (path.startsWith("/assets/") || path === "/schema.json") {
        return open + absoluteUrl(path) + close;
      }
      const [base, suffix = ""] = path.split(/(?=[?#])/, 2);
      const normalized = base.endsWith("/") ? base : base + "/";
      return open + absoluteUrl(defaultPrefix + normalized + suffix) + close;
    },
  );
}

const renderChangelog = createChangelog(
  renderMarkdown(readPage("changelog.md").markdown, "", new Map(), diagram),
);

interface PageFileData {
  title: string;
  description?: string;
  full?: boolean;
  markdown: string;
  sourcePath?: string;
}

export async function renderLocale(
  out: string,
  lang: string,
  fallbackArticles?: Record<string, ArticleData>,
) {
  const strings = { ...labels.en, ...labels[lang as keyof typeof labels] };
  const files = pages.map(({ path, slugs, title }) => {
    const base = { type: "page" as const, path, locale: lang };
    if (!hasTranslation(slugs, lang)) {
      const data: PageFileData = {
        title: strings[title as keyof typeof strings] ?? title,
        markdown: "",
      };
      return { ...base, data };
    }
    const english =
      lang === i18n.defaultLanguage ||
      (!slugs.length && !languagesWithHome.has(lang));
    const file = english
      ? original(path)
      : "content/translations/" + path.replace(/\.(mdx?)$/, "." + lang + ".$1");
    const data: PageFileData = { ...readPage(file), sourcePath: file };
    return { ...base, data };
  });
  const source = createLocaleLoader(lang, files, strings);
  const aliases = new Map<string, string>();
  const articles = source
    .getPages(lang)
    .filter((page) => hasTranslation(page.slugs, lang))
    .map((page) => ({
      page,
      html: renderMarkdown(page.data.markdown, page.url, aliases, diagram),
    }));
  const locale: LocaleData = {
    tree: source.getPageTree(lang),
    labels: strings,
    ui: translations.get(lang),
  };
  const publicLocale: LocaleData = {
    ...locale,
    tree: serializeTree(locale.tree),
  };
  const directory = out + "/" + lang;
  await mkdir(directory, { recursive: true });
  const header = staticNavigation(lang, locale, false);
  const home = staticNavigation(lang, locale, true);
  const index: Record<string, ArticleData> = {};
  await Promise.all(
    articles.map(async ({ page, html }) => {
      const { url, data, slugs } = page;
      const article: ArticleData = {
        title: data.title,
        full: data.full,
        sourcePath: data.sourcePath,
        description: slugs.length
          ? data.description
          : strings["The universal proxy platform."],
        html: resolveLinks(html, lang, aliases),
      };
      index[slugs.join("/")] = article;
      const dir = out + url;
      const isHome = slugs.length === 0;
      const htmlPage = pageHTML(
        lang,
        url,
        slugs[0] === "changelog"
          ? { ...article, html: renderChangelog(article.html, strings) }
          : article,
        isHome ? home : header,
        isHome,
      );
      await mkdir(dir, { recursive: true });
      await writeFile(dir + "/index.html", htmlPage);
    }),
  );
  await Promise.all([
    writeFile(directory + "/navigation.json", JSON.stringify(publicLocale)),
    writeDirectory(out, lang, locale),
    writeSearchIndex(out, lang, index, fallbackArticles),
  ]);
  if (lang === i18n.defaultLanguage) {
    const docs = llms(source, {
      renderPage: (page) =>
        "# " +
        page.data.title +
        " (" +
        absoluteUrl(page.url + "/") +
        ")\n\n" +
        rewriteLLMMarkdown(page.data.markdown.trim()),
    });
    const llmsIndex = docs
      .index(lang)
      .replace(/\]\(\/([^)\s]+)\)/g, (_, path: string) => `](${absoluteUrl("/" + path)})`);
    await writeFile(out + "/llms.txt", llmsIndex);
    await writeFile(out + "/llms-full.txt", await docs.full(lang));
  }
  return {
    urls: articles.map(({ page }) => page.url + "/"),
    articles: index,
  };
}
