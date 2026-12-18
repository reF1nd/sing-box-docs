export const appName = "sing-box reF1nd";
export const docsRoute = "/docs";
export const siteOrigin = "https://ref1nd.github.io";
export const basePath = "/sing-box-docs";
export const site = siteOrigin + basePath;
export const upstreamSite = "https://sing-box.sagernet.org";
export const coreGitConfig = {
  user: "reF1nd",
  repo: "sing-box",
  branch: "reF1nd-testing-next",
};
export const docsGitConfig = {
  user: "reF1nd",
  repo: "sing-box-docs",
  branch: "reF1nd-main",
};
export const gitConfig = coreGitConfig;

const revision = process.env.GITHUB_SHA?.slice(0, 12);

export function publicPath(path: string) {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  if (
    path === basePath ||
    path.startsWith(basePath + "/") ||
    path.startsWith(basePath + "?") ||
    path.startsWith(basePath + "#")
  ) {
    return path;
  }
  return basePath + path;
}

export function stripBasePath(path: string) {
  if (path === basePath) return "/";
  if (path.startsWith(basePath + "/")) return path.slice(basePath.length);
  if (path.startsWith(basePath + "?") || path.startsWith(basePath + "#")) {
    return "/" + path.slice(basePath.length);
  }
  return path;
}

export function absoluteUrl(path: string) {
  return siteOrigin + publicPath(path.startsWith("/") ? path : "/" + path);
}

export function assetUrl(path: string) {
  const resolved = publicPath(path);
  if (!revision) return resolved;
  const [base, hash = ""] = resolved.split(/(?=#)/, 2);
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}v=${revision}${hash}`;
}
