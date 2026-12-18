import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import tailwind from "@tailwindcss/postcss";
import postcss from "postcss";
import { i18n } from "../lib/i18n";
import { absoluteUrl } from "../lib/shared";
import { renderLocale } from "./pages";
import { writeRedirects } from "./redirects";
import { schema } from "./content";

const out = "build";

async function styles() {
  const from = "app/global.css";
  const result = await postcss([tailwind({ optimize: true })]).process(
    await readFile(from, "utf8"),
    { from },
  );
  await writeFile(out + "/assets/app.css", result.css);
}

async function application() {
  await Bun.build({
    entrypoints: ["app/index.tsx"],
    outdir: out + "/assets",
    naming: { entry: "app.[ext]", chunk: "[name]-[hash].[ext]" },
    target: "browser",
    splitting: true,
    minify: true,
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "process.env.GITHUB_SHA": JSON.stringify(process.env.GITHUB_SHA ?? ""),
    },
  });
}

async function documents() {
  const urls: string[] = [];
  const english = await renderLocale(out, i18n.defaultLanguage);
  urls.push(...english.urls);
  for (const lang of i18n.languages) {
    if (lang === i18n.defaultLanguage) continue;
    const rendered = await renderLocale(out, lang, english.articles);
    urls.push(...rendered.urls);
  }
  const entries = urls.map(
    (url) => `<url><loc>${absoluteUrl(url)}</loc></url>`,
  );
  await writeFile(
    out + "/sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join("\n")}
</urlset>
`,
  );
  await writeRedirects(out, new Set(urls));
  console.log(
    `Built ${urls.length} pages in ${i18n.languages.length} languages`,
  );
}

if (!existsSync(schema)) {
  throw new Error(`Missing sing-box schema file: ${schema}`);
}
await rm(out, { recursive: true, force: true });
await mkdir(out + "/assets", { recursive: true });
const copies = [
  cp("assets/icon.svg", out + "/assets/icon.svg"),
  cp("assets/icon.svg", out + "/icon.svg"),
  cp(schema, out + "/schema.json"),
  cp("installation/tools", out + "/installation/tools", { recursive: true }),
];
if (existsSync("assets/observability")) {
  copies.push(
    cp("assets/observability", out + "/assets/observability", {
      recursive: true,
    }),
  );
}
await Promise.all([styles(), application(), documents(), ...copies]);
const previous = ".source/previous";
await rm(previous, { recursive: true, force: true });
if (existsSync("out")) await rename("out", previous);
await rename(out, "out");
await rm(previous, { recursive: true, force: true });
