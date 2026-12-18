import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { browserLanguage } from "../lib/browser-language";
import { direction, i18n } from "../lib/i18n";
import {
  absoluteUrl,
  appName,
  basePath,
  docsRoute,
  publicPath,
} from "../lib/shared";
import locales from "../lib/locales.json";
import anchors from "./legacy-anchors.json";
import { translations } from "./translations";

export async function writeRedirects(out: string, pages: Set<string>) {
  const redirects = new Map<string, string>();
  const englishHome = publicPath(`/${i18n.defaultLanguage}${docsRoute}/`);
  await writeFile(
    join(out, "index.html"),
    `<!doctype html>
<meta charset="utf-8">
<title>${appName}</title>
<script>
${browserLanguage}
const lang = ["#home", "#license"].includes(location.hash) ? "en" : preferred;
location.replace(${JSON.stringify(basePath)} + "/" + lang + "${docsRoute}/" + location.search + location.hash);
</script>
<noscript><meta http-equiv="refresh" content="0;url=${englishHome}"></noscript>
<a href="${englishHome}">${appName}</a>
`,
  );

  function resolve(lang: string, slug: string) {
    const url = lang + docsRoute + "/" + slug;
    return pages.has("/" + url) ? url : "en" + docsRoute + "/" + slug;
  }

  const prefix = "/en" + docsRoute + "/";
  const englishSlugs: string[] = [];
  for (const page of pages) {
    if (!page.startsWith(prefix)) continue;
    const slug = page.slice(prefix.length);
    if (slug) {
      englishSlugs.push(slug);
      redirects.set(slug, resolve("en", slug));
    }
    redirects.set("zh/" + slug, resolve("zh-Hans", slug));
  }

  for (const [alias, client] of Object.entries({
    sfa: "android",
    sfi: "apple",
    sfm: "apple",
    sft: "apple",
    sfl: "desktop",
  })) {
    const slug = `clients/${client}/`;
    redirects.set(`installation/clients/${alias}/`, resolve("en", slug));
    redirects.set(
      `zh/installation/clients/${alias}/`,
      resolve("zh-Hans", slug),
    );
  }

  for (const lang of locales) {
    if (lang === i18n.defaultLanguage) continue;
    for (const slug of englishSlugs) {
      const path = lang + docsRoute + "/" + slug;
      const to = resolve(lang, slug);
      if (to !== path) redirects.set(path, to);
    }
  }

  for (const [from, to] of redirects) {
    const target = "/" + to;
    const publicTarget = publicPath(target);
    const aliases = anchors[("/" + from) as keyof typeof anchors];
    const publicAliases = aliases
      ? Object.fromEntries(
          Object.entries(aliases).map(([key, alias]) => [
            key,
            alias.startsWith("/") ? publicPath(alias) : alias,
          ]),
        )
      : undefined;
    for (const alias of Object.values(aliases ?? {})) {
      if (alias.startsWith("/") && !pages.has(alias)) {
        throw new Error(`Missing redirect destination ${alias}`);
      }
    }
    const rewrite = publicAliases
      ? `const aliases = ${JSON.stringify(publicAliases)};
try {
  const key = decodeURIComponent(hash.slice(1));
  if (Object.hasOwn(aliases, key)) {
    const alias = aliases[key];
    if (alias.startsWith("/")) {
      target = alias;
      hash = "";
    } else {
      hash = "#" + alias;
    }
  }
} catch {}`
      : "";
    if (!pages.has(target) || !existsSync(join(out, to, "index.html"))) {
      throw new Error(`Missing redirect destination ${target}`);
    }
    await mkdir(join(out, from), { recursive: true });
    await writeFile(
      join(out, from, "index.html"),
      `<!doctype html>
<meta charset="utf-8">
<title>${appName}</title>
<link rel="canonical" href="${absoluteUrl(target)}">
<script>
let target = ${JSON.stringify(publicTarget)};
let hash = location.hash;
${rewrite}
location.replace(target + location.search + hash);
</script>
<noscript><meta http-equiv="refresh" content="0;url=${publicTarget}"></noscript>
<a href="${publicTarget}">${appName}</a>
`,
    );
  }

  const title = "Page Not Found";
  const description =
    "The page you are looking for might have been removed, had its name changed, or is temporarily unavailable.";
  const home = "Back to Home";
  const messages = Object.fromEntries(
    locales.map((lang) => {
      const ui = translations.get(lang);
      return [
        lang,
        {
          dir: direction(lang),
          title: ui[`${title}(404 not found page)`] ?? title,
          description: ui[`${description}(404 not found page)`] ?? description,
          home: ui[`${home}(404 not found page)`] ?? home,
        },
      ];
    }),
  );
  const notFound = `<!doctype html>
<html lang="${i18n.defaultLanguage}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · ${appName}</title>
<style>
html { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
body { display: grid; place-items: center; min-height: 100vh; margin: 0; }
main { max-width: 30rem; text-align: center; padding: 1.5rem; }
</style>
<main>
  <h1>404</h1>
  <h2>${title}</h2>
  <p>${description}</p>
  <a href="${englishHome}">${home}</a>
</main>
<script>
${browserLanguage}
const base = ${JSON.stringify(basePath)};
const pathname = location.pathname === base ? "/" : location.pathname.startsWith(base + "/") ? location.pathname.slice(base.length) : location.pathname;
const prefix = pathname.split("/")[1];
const lang = supported.includes(prefix) ? prefix : prefix === "zh" ? "zh-Hans" : preferred;
const message = ${JSON.stringify(messages).replaceAll("<", "\\u003c")}[lang];
document.documentElement.lang = lang;
document.documentElement.dir = message.dir;
document.title = message.title + " · ${appName}";
document.querySelector("h2").textContent = message.title;
document.querySelector("p").textContent = message.description;
const link = document.querySelector("a");
link.textContent = message.home;
link.href = base + "/" + lang + "${docsRoute}/";
</script>
</html>
`;
  await mkdir(join(out, "404"), { recursive: true });
  await writeFile(join(out, "404.html"), notFound);
  await writeFile(join(out, "404/index.html"), notFound);
}
