import { watch, watchFile } from "node:fs";
import { join, normalize } from "node:path";
import { parseArgs } from "node:util";
import { basePath } from "../lib/shared";
import { schema } from "./content";

const { values } = parseArgs({
  options: { port: { type: "string", short: "p" } },
});
const reloadPath = basePath + "/_reload";
const reload = `<script>
new WebSocket("ws://" + location.host + ${JSON.stringify(reloadPath)}).onmessage = () => location.reload();
</script>`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: values.port ?? process.env.PORT ?? 3000,
  websocket: {
    open(socket) {
      socket.subscribe("reload");
    },
  },
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === reloadPath && server.upgrade(request)) return;
    if (url.pathname === "/") {
      url.pathname = basePath + "/";
      return Response.redirect(url, 308);
    }
    if (url.pathname === basePath) {
      url.pathname = basePath + "/";
      return Response.redirect(url, 308);
    }
    if (pending) {
      server.timeout(request, 0);
      await pending;
    }
    if (!url.pathname.startsWith(basePath + "/")) {
      const notFound = Bun.file("out/404.html");
      return new Response((await notFound.text()) + reload, {
        status: 404,
        headers: { "Content-Type": notFound.type, "Cache-Control": "no-store" },
      });
    }
    const stripped = url.pathname.slice(basePath.length);
    const path = join("out", normalize(decodeURIComponent(stripped)));
    let file = Bun.file(
      stripped.endsWith("/") ? join(path, "index.html") : path,
    );
    let status = 200;
    if (!(await file.exists())) {
      if (await Bun.file(join(path, "index.html")).exists()) {
        url.pathname += "/";
        return Response.redirect(url, 308);
      }
      file = Bun.file("out/404.html");
      status = 404;
    }
    return new Response(
      file.type.startsWith("text/html") ? (await file.text()) + reload : file,
      {
        status,
        headers: { "Content-Type": file.type, "Cache-Control": "no-store" },
      },
    );
  },
});

let dirty = false;
let timer: Timer;
let pending: Promise<void> | undefined;

async function build() {
  do {
    dirty = false;
    const code = await Bun.spawn(["bun", "run", "build"], {
      stdout: "inherit",
      stderr: "inherit",
    }).exited;
    if (!code && !dirty) server.publish("reload", "reload");
  } while (dirty);
  pending = undefined;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    dirty = true;
    pending ??= build();
  }, 100);
}

for (const dir of [
  "app",
  "assets",
  "components",
  "content",
  "installation",
  "lib",
  "scripts",
]) {
  watch(dir, { recursive: true }, schedule);
}
for (const path of [
  "changelog.md",
  schema,
  "package.json",
  "tsconfig.json",
  "bun.lock",
]) {
  watchFile(path, { interval: 500 }, (now, prev) => {
    if (now.mtimeMs !== prev.mtimeMs) schedule();
  });
}
await (pending = build());
console.log(new URL(basePath + "/", server.url).href);
