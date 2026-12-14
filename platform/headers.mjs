import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const hashes = new Set();
for (const path of ["public/index.html", "panel/index.html", "operator/index.html"]) {
  const html = readFileSync("out/" + path, "utf8");
  for (const [, script] of html.matchAll(
    /<script[^>]*>([\s\S]*?)<\/script>/g,
  )) {
    if (script)
      hashes.add(
        "'sha256-" + createHash("sha256").update(script).digest("base64") + "'",
      );
  }
}
writeFileSync(
  "out/_headers",
  `/*
  Content-Security-Policy: default-src 'self'; frame-src https://challenges.cloudflare.com; script-src 'self' https://challenges.cloudflare.com ${[...hashes].join(" ")}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
`,
);
