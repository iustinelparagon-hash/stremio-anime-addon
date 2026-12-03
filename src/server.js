import http from "node:http";
import { handleAddonRequest } from "./addon.js";

const PORT = Number(process.env.PORT || 7000);
const HOST = process.env.HOST || "0.0.0.0";

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    });
    res.end();
    return;
  }

  let url;
  let pathname;
  try {
    const hostHeader = req.headers.host || `${HOST}:${PORT}`;
    url = new URL(req.url || "/", `http://${hostHeader}`);
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ err: "Malformed URL" }));
    return;
  }

  try {
    const result = await handleAddonRequest(pathname, url.origin);
    res.writeHead(result.status, result.headers);
    res.end(result.body);
  } catch (err) {
    console.error(`[${new Date().toISOString()}] Error handling ${pathname}:`, err.message);
    res.writeHead(500, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ err: "Internal server error" }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Stremio Anime Addon running at http://${HOST}:${PORT}`);
  console.log(`Install URL: http://127.0.0.1:${PORT}/manifest.json`);
});
