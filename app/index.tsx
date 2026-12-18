import { useLayoutEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import {
  createBrowserRouter,
  type LoaderFunctionArgs,
  type Location,
  redirectDocument,
  ScrollRestoration,
  useLoaderData,
  useLocation,
  useNavigate,
} from "react-router";
import { RouterProvider } from "react-router/dom";
import { DocsLayout } from "fumadocs-ui/layouts/notebook";
import { RootProvider } from "fumadocs-ui/provider/react-router";
import type { SharedProps } from "fumadocs-ui/components/dialog/search";
import { Article } from "@/components/article";
import SearchDialog from "@/components/search";
import { direction, i18n } from "@/lib/i18n";
import { hasTranslation, locales, pageUrl } from "@/lib/navigation";
import { baseOptions, getSectionTabs } from "@/lib/layout.shared";
import {
  absoluteUrl,
  appName,
  basePath,
  docsRoute,
  stripBasePath,
} from "@/lib/shared";
import { excerpt } from "@/lib/articles";
import { loadPage } from "@/lib/source";

async function loader({ params, request }: LoaderFunctionArgs) {
  const slug = (params["*"] ?? "").replace(/\/$/, "");
  try {
    const page = await loadPage(params.lang!, request);
    return { ...page, slug };
  } catch (error) {
    if (
      request.signal.aborted ||
      new URL(request.url).pathname === location.pathname
    )
      throw error;
    throw redirectDocument(request.url);
  }
}

function scrollKey({ key, pathname, search, hash }: Location) {
  return key === "default" ? pathname + search + hash : key;
}

function Documentation() {
  const { locale, article, slug } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const { tree, lang, label, ui } = locale;
  const slugs = slug ? slug.split("/") : [];
  const base = baseOptions(lang);
  const tabs = useMemo(() => getSectionTabs(tree), [tree]);
  const Dialog = useMemo(
    () => (props: SharedProps) => <SearchDialog {...props} lang={lang} />,
    [lang],
  );

  useLayoutEffect(() => {
    const canonical = absoluteUrl(
      stripBasePath(location.pathname).replace(/\/?$/, "/"),
    );
    document.documentElement.lang = lang;
    document.documentElement.dir = direction(lang);
    document.title = `${article.title} · ${appName}`;
    document.querySelector<HTMLLinkElement>('link[rel="canonical"]')!.href =
      canonical;
    const ogUrl = document.querySelector<HTMLMetaElement>(
      'meta[property="og:url"]',
    );
    if (ogUrl) ogUrl.content = canonical;
    document.querySelector<HTMLMetaElement>(
      'meta[name="description"]',
    )!.content = excerpt(article);
    const state = routerLocation.state as { fromLocaleSwitch?: boolean } | null;
    if (state?.fromLocaleSwitch && routerLocation.hash) {
      let decoded = routerLocation.hash.slice(1);
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // keep raw fragment
      }
      if (!document.getElementById(decoded)) {
        void navigate(routerLocation.pathname + routerLocation.search, {
          replace: true,
        });
      }
    }
  }, [lang, article, navigate, routerLocation]);

  return (
    <RootProvider
      dir={direction(lang)}
      search={{ SearchDialog: Dialog }}
      i18n={{
        locale: lang,
        defaultLanguage: i18n.defaultLanguage,
        translations: ui,
        locales: locales.filter(({ locale }) => hasTranslation(slugs, locale)),
        onLocaleChange: (target) => {
          void navigate(
            pageUrl(slugs, target) + "/" + location.search + location.hash,
            { state: { fromLocaleSwitch: true } },
          );
        },
      }}
    >
      <DocsLayout
        {...base}
        nav={{ ...base.nav, mode: "top" }}
        tabMode="navbar"
        tabs={tabs}
        tree={tree}
      >
        <Article
          key={lang + "/" + slug}
          lang={lang}
          slug={slugs}
          article={article}
          label={label}
          editLabel={ui["Edit on GitHub(edit page)"] ?? "Edit on GitHub"}
        />
      </DocsLayout>
      <ScrollRestoration getKey={scrollKey} />
    </RootProvider>
  );
}

const router = createBrowserRouter(
  [
    {
      path: "/:lang" + docsRoute + "/*",
      loader,
      Component: Documentation,
    },
  ],
  {
    basename: basePath,
  },
);
// Keep the static document in place until the enhanced layout is ready.
const unsubscribe = router.subscribe(({ initialized, errors }) => {
  if (!initialized) return;
  unsubscribe();
  if (errors) {
    router.dispose();
    console.error(errors);
    return;
  }
  createRoot(document.body).render(<RouterProvider router={router} />);
});
