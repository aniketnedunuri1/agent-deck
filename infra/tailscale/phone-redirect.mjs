// Support the earlier phone shortcut without forwarding requests or query data.
import { createServer } from "node:http";

const host = process.env.DECK_HOST;
if (!host || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(host)) {
  throw Error("Set DECK_HOST to the private Deck DNS name.");
}

createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" || req.method === "HEAD") {
    res.writeHead(302, { Location: `https://${host}/` }).end();
  } else {
    res.writeHead(410).end();
  }
}).listen(4387, "127.0.0.1");
